import { nextKey, parseId, taskKey } from "./keys";
import { AppError, type Env, all, exec, get, now, transaction } from "./types";

export const STATUSES = [
  "Backlog",
  "Waiting",
  "Ready",
  "In progress",
  "Needs approval",
  "Resume",
  "Review",
  "Done",
  "Failed",
  "Cancelled",
] as const;
export type Status = (typeof STATUSES)[number];
const CLOSED = new Set<string>(["Done", "Cancelled"]);
/** Nhãn cũ của việc planner tự làm. Không nhận thẻ mới: mọi thẻ là việc của một worker. Thẻ cũ vẫn đọc và đóng được. */
const PLANNER = "planner";
/** Trạng thái mà dispatcher sẽ giao (hoặc sắp giao) cho worker. */
const FOR_WORKER = new Set<string>(["Waiting", "Ready", "Resume"]);
const MODELS = ["", "haiku", "sonnet", "opus", "codex", PLANNER];
const EFFORTS = ["", "low", "medium", "high", "xhigh", "max", "ultra"];
const AUTONOMY = ["Auto", "Ask first"];

export interface TaskRow {
  id: number;
  /** Mã ngắn (RED-1); trống ở task có trước khi có mã ngắn. */
  key: string | null;
  project: string;
  name: string;
  status: Status;
  epic: string;
  area: string;
  spec: string;
  model: string;
  effort: string;
  autonomy: string;
  question: string;
  question_at: string | null;
  answer: string;
  session_id: string;
  branch: string;
  pr: string;
  attempts: number;
  turns: number;
  cost_usd: number;
  escalated: number;
  source_url: string | null;
  /** Model thật lần chạy gần nhất (vd claude-sonnet-5-5, gpt-6.2-sol), worker ghi qua /run. */
  run_model: string;
  created_at: string;
  updated_at: string;
}
export interface Task extends Omit<TaskRow, "escalated"> {
  key: string;
  escalated: boolean;
  blocked_by: number[];
  blocked_by_keys: string[];
  deps_done: boolean;
}
export interface TaskEvent {
  id: number;
  task_id: number;
  at: string;
  actor: string;
  kind: string;
  detail: string;
}

// Text fields a client may set, with their maximum length.
const TEXT: Record<string, number> = {
  project: 100,
  name: 300,
  epic: 200,
  area: 2000,
  spec: 100000,
  question: 20000,
  answer: 20000,
  session_id: 100,
  branch: 200,
  pr: 500,
};
function text(value: unknown, field: string) {
  if (typeof value !== "string" || value.length > TEXT[field])
    throw new AppError(`invalid_${field}`);
  return field === "spec" || field === "question" || field === "answer"
    ? value.trim()
    : value.replace(/\s+/g, " ").trim();
}
function oneOf(value: unknown, field: string, options: readonly string[]) {
  if (typeof value !== "string" || !options.includes(value))
    throw new AppError(`invalid_${field}`);
  return value;
}

/** Model của Claude, "planner", "codex" (model mặc định của Codex trên máy) hoặc "codex/<model>". */
const RUN_MODEL = /^[A-Za-z0-9][A-Za-z0-9._:\/-]{0,79}$/;
export const CODEX_SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
function modelValue(value: unknown) {
  if (typeof value === "string" && value.startsWith("codex/") && CODEX_SLUG.test(value.slice(6)))
    return value;
  return oneOf(value, "model", MODELS);
}

/** Validates a create/update body into column values. */
function columns(body: Record<string, any>) {
  const out: Record<string, string | number> = {};
  for (const field of Object.keys(TEXT))
    if (body[field] !== undefined) out[field] = text(body[field], field);
  if (body.status !== undefined)
    out.status = oneOf(body.status, "status", STATUSES);
  if (body.model !== undefined) out.model = modelValue(body.model);
  if (body.effort !== undefined)
    out.effort = oneOf(body.effort, "effort", EFFORTS);
  if (body.autonomy !== undefined)
    out.autonomy = oneOf(body.autonomy, "autonomy", AUTONOMY);
  if (body.escalated !== undefined) {
    if (typeof body.escalated !== "boolean")
      throw new AppError("invalid_escalated");
    out.escalated = +body.escalated;
  }
  if (out.name === "") throw new AppError("invalid_name");
  return out;
}
/** Không tạo hay đổi task sang model planner. Thẻ planner cũ không được vào hàng chờ của worker khi chưa đổi model. */
function checkPlanner(values: Record<string, string | number>, current?: TaskRow) {
  if (values.model === PLANNER && current?.model !== PLANNER)
    throw new AppError("planner_model_removed");
  if ((values.model ?? current?.model) !== PLANNER) return;
  if (FOR_WORKER.has(String(values.status ?? current?.status)))
    throw new AppError("planner_task");
  values.effort = "";
}
function blockedBy(env: Env, value: unknown) {
  if (value === undefined) return undefined;
  const list =
    typeof value === "string"
      ? value.split(",").filter((item) => item.trim())
      : value;
  if (!Array.isArray(list) || list.length > 50)
    throw new AppError("invalid_blocked_by");
  return [...new Set(list.map((item) => parseId(env, item)))];
}

function decorate(env: Env, list: TaskRow[]): Task[] {
  if (!list.length) return [];
  const deps = all<{ task_id: number; blocked_by_id: number; id: number; key: string | null; status: string }>(
    env,
    `SELECT d.task_id, d.blocked_by_id, t.id, t.key, t.status FROM task_deps d JOIN tasks t ON t.id=d.blocked_by_id
     WHERE d.task_id IN (${list.map(() => "?").join(",")}) ORDER BY d.blocked_by_id`,
    ...list.map((task) => task.id),
  );
  return list.map((row) => {
    const mine = deps.filter((dep) => dep.task_id === row.id);
    return {
      ...row,
      key: taskKey(row),
      escalated: !!row.escalated,
      blocked_by: mine.map((dep) => dep.blocked_by_id),
      blocked_by_keys: mine.map(taskKey),
      deps_done: mine.every((dep) => dep.status === "Done"),
    };
  });
}

export function listTasks(
  env: Env,
  filter: { status?: string | null; project?: string | null; open?: boolean },
) {
  const where: string[] = [],
    args: unknown[] = [];
  if (filter.status) {
    where.push("status=?");
    args.push(oneOf(filter.status, "status", STATUSES));
  }
  if (filter.project) {
    where.push("project=?");
    args.push(filter.project);
  }
  if (filter.open) where.push("status NOT IN ('Done','Cancelled')");
  return decorate(
    env,
    all<TaskRow>(
      env,
      `SELECT * FROM tasks ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY id LIMIT 2000`,
      ...args,
    ),
  );
}

function row(env: Env, id: number) {
  const found = get<TaskRow>(env, "SELECT * FROM tasks WHERE id=?", id);
  if (!found) throw new AppError("task_not_found", 404);
  return found;
}
export function getTask(env: Env, id: number) {
  return decorate(env, [row(env, id)])[0];
}

function event(env: Env, id: number, actor: string, kind: string, detail = "") {
  exec(
    env,
    "INSERT INTO task_events (task_id,at,actor,kind,detail) VALUES (?,?,?,?,?)",
    id,
    now(),
    actor,
    kind,
    detail.slice(0, 2000),
  );
}

/** Replaces a task's dependencies, rejecting unknown tasks and cycles. */
function setDeps(env: Env, id: number, deps: number[]) {
  for (const dep of deps) {
    if (dep === id) throw new AppError("dependency_cycle");
    row(env, dep);
  }
  const edges = all<{ task_id: number; blocked_by_id: number }>(
    env,
    "SELECT task_id, blocked_by_id FROM task_deps WHERE task_id<>?",
    id,
  );
  const seen = new Set<number>();
  const stack = [...deps];
  while (stack.length) {
    const current = stack.pop()!;
    if (current === id) throw new AppError("dependency_cycle");
    if (seen.has(current)) continue;
    seen.add(current);
    for (const edge of edges)
      if (edge.task_id === current) stack.push(edge.blocked_by_id);
  }
  exec(env, "DELETE FROM task_deps WHERE task_id=?", id);
  for (const dep of deps)
    exec(env, "INSERT INTO task_deps VALUES (?,?)", id, dep);
}

export function createTask(
  env: Env,
  body: Record<string, any>,
  actor: string,
  sourceUrl?: string,
) {
  const values = columns(body);
  if (!values.name) throw new AppError("invalid_name");
  const deps = blockedBy(env, body.blocked_by) || [];
  if (!values.status)
    values.status = deps.length ? "Waiting" : "Backlog";
  checkPlanner(values);
  const at = now();
  if (values.question) values.question_at = at;
  return transaction(env, () => {
    // Blockers must exist before the insert, or a not-yet-used id would match the new task.
    for (const dep of deps) row(env, dep);
    const names = Object.keys(values);
    if (values.project) ensureProject(env, String(values.project));
    const key = nextKey(env, String(values.project ?? ""));
    const { lastId } = exec(
      env,
      `INSERT INTO tasks (${names.join(",")},key,source_url,created_at,updated_at) VALUES (${names.map(() => "?").join(",")},?,?,?,?)`,
      ...names.map((name) => values[name]),
      key,
      sourceUrl ?? null,
      at,
      at,
    );
    if (deps.length) setDeps(env, lastId, deps);
    event(env, lastId, actor, "created", String(values.status));
    return getTask(env, lastId);
  });
}

export function updateTask(
  env: Env,
  id: number,
  body: Record<string, any>,
  actor: string,
) {
  const values = columns(body);
  const deps = blockedBy(env, body.blocked_by);
  const expect =
    body.expect_status === undefined
      ? undefined
      : oneOf(body.expect_status, "expect_status", STATUSES);
  return transaction(env, () => {
    const current = row(env, id);
    if (expect && current.status !== expect)
      throw new AppError("status_conflict", 409);
    checkPlanner(values, current);
    if (values.question !== undefined && values.question !== current.question) {
      values.question_at = now();
      if (values.escalated === undefined) values.escalated = 0;
    }
    const changed = Object.keys(values).filter(
      (name) => values[name] !== (current as any)[name],
    );
    if (changed.length) {
      exec(
        env,
        `UPDATE tasks SET ${changed.map((name) => `${name}=?`).join(",")},updated_at=? WHERE id=?`,
        ...changed.map((name) => values[name]),
        now(),
        id,
      );
      if (values.project) ensureProject(env, String(values.project));
    }
    if (deps) setDeps(env, id, deps);
    if (changed.includes("status"))
      event(env, id, actor, "status", `${current.status} → ${values.status}`);
    if (changed.includes("question") && values.question)
      event(env, id, actor, "question", String(values.question));
    if (changed.includes("answer") && values.answer)
      event(env, id, actor, "answer", String(values.answer));
    if (changed.includes("pr") && values.pr)
      event(env, id, actor, "pr", String(values.pr));
    const other = changed.filter(
      (name) =>
        !["status", "question", "answer", "pr", "question_at"].includes(name),
    );
    if (other.length || deps)
      event(
        env,
        id,
        actor,
        "edit",
        [...other, ...(deps ? ["blocked_by"] : [])].join(", "),
      );
    return getTask(env, id);
  });
}

export function deleteTask(env: Env, id: number) {
  row(env, id);
  exec(env, "DELETE FROM tasks WHERE id=?", id);
}

/** Adds one worker run's cost and turns, atomically. */
export function recordRun(
  env: Env,
  id: number,
  body: Record<string, any>,
  actor: string,
) {
  const cost = Number(body.cost ?? 0),
    turns = Number(body.turns ?? 0);
  if (!Number.isFinite(cost) || cost < 0 || cost > 10000)
    throw new AppError("invalid_cost");
  if (!Number.isInteger(turns) || turns < 0 || turns > 100000)
    throw new AppError("invalid_turns");
  const model = body.model ?? "";
  if (typeof model !== "string" || (model && !RUN_MODEL.test(model)))
    throw new AppError("invalid_model");
  return transaction(env, () => {
    row(env, id);
    exec(
      env,
      "UPDATE tasks SET cost_usd=round(cost_usd+?,4), turns=turns+?, attempts=attempts+1, run_model=CASE WHEN ?<>'' THEN ? ELSE run_model END, updated_at=? WHERE id=?",
      cost,
      turns,
      model,
      model,
      now(),
      id,
    );
    event(env, id, actor, "run", `cost=$${cost} turns=${turns}${model ? ` model=${model}` : ""}`);
    return getTask(env, id);
  });
}

export function taskEvents(env: Env, id: number) {
  row(env, id);
  return all<TaskEvent>(
    env,
    "SELECT * FROM task_events WHERE task_id=? ORDER BY id DESC LIMIT 200",
    id,
  );
}

function ensureProject(env: Env, name: string) {
  exec(
    env,
    "INSERT INTO projects VALUES (?,?) ON CONFLICT(name) DO NOTHING",
    name,
    now(),
  );
}
export function listProjects(env: Env) {
  return all<{ name: string }>(
    env,
    "SELECT name FROM projects UNION SELECT DISTINCT project FROM tasks WHERE project<>'' ORDER BY name",
  ).map((item) => item.name);
}
export function addProjects(env: Env, names: unknown) {
  if (!Array.isArray(names) || names.length > 200)
    throw new AppError("invalid_projects");
  const clean = names.map((name) => {
    if (typeof name !== "string" || !/^[\w.-]{1,100}$/.test(name))
      throw new AppError("invalid_projects");
    return name;
  });
  transaction(env, () => clean.forEach((name) => ensureProject(env, name)));
  return listProjects(env);
}
/**
 * Removes a project from the board. tasks="delete" deletes its tasks (with their events and
 * dependencies); tasks="cancel" keeps them for reference and cancels the ones still open, so
 * nothing picks them up again. Refused while a worker is busy on one of its tasks.
 */
export function deleteProject(env: Env, name: string, tasks: unknown) {
  if (!/^[\w.-]{1,100}$/.test(name)) throw new AppError("invalid_project");
  const mode = oneOf(tasks, "tasks", ["delete", "cancel"] as const);
  return transaction(env, () => {
    const busy = all<{ id: number; key: string | null }>(
      env,
      "SELECT id, key FROM tasks WHERE project=? AND status IN ('In progress','Review') ORDER BY id",
      name,
    ).map(taskKey);
    if (busy.length) throw new AppError(`project_busy: ${busy.join(", ")}`, 409);
    let deleted = 0;
    let cancelled = 0;
    if (mode === "delete") {
      deleted = all<{ n: number }>(env, "SELECT COUNT(*) AS n FROM tasks WHERE project=?", name)[0].n;
      exec(env, "DELETE FROM tasks WHERE project=?", name);
    } else {
      const open = all<{ id: number }>(
        env,
        "SELECT id FROM tasks WHERE project=? AND status NOT IN ('Done','Cancelled')",
        name,
      );
      for (const t of open) {
        exec(env, "UPDATE tasks SET status='Cancelled', updated_at=? WHERE id=?", now(), t.id);
        event(env, t.id, "app", "status", "Cancelled (xóa dự án)");
      }
      cancelled = open.length;
    }
    exec(env, "DELETE FROM projects WHERE name=?", name);
    exec(env, "DELETE FROM prefixes WHERE owner=? AND next=1", name);
    return { project: name, deleted, cancelled, projects: listProjects(env) };
  });
}
export const isClosed = (status: string) => CLOSED.has(status);
