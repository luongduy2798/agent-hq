import { AppError, type Env, all, exec, get, transaction } from "./types";
import { listGroups } from "./groups";

/**
 * Mã ngắn của task: tiền tố của planner + số đếm từ 1 (RED-1, TK-1). Các dự án chung một planner đếm chung.
 * Task có trước khi có mã ngắn giữ mã T-<id>.
 */
export interface Prefix {
  planner: string;
  prefix: string;
  /** false: board gợi ý, giữ chỗ khi planner có task đầu tiên. */
  saved: boolean;
}

const PREFIX = /^[A-Z][A-Z0-9]{1,3}$/;
const KEY = /^([A-Za-z][A-Za-z0-9]{1,3})-(\d{1,12})$/;
/** Trùng tên file mà agent-hq tự dùng trong state/ (epic-..., try-..., prs-...). */
const RESERVED = new Set(["EPIC", "TRY", "PRS"]);

export const taskKey = (row: { id: number; key?: string | null }) => row.key || `T-${row.id}`;

/** Nhận 42, "42", "T-42", "RED-7" (không phân biệt hoa thường). Mã không có thật thì báo task_not_found. */
export function parseId(env: Env, value: unknown) {
  const text = String(value ?? "").trim();
  const old = text.match(/^(?:t-)?(\d{1,12})$/i);
  if (old) return Number(old[1]);
  const key = text.match(KEY);
  if (!key) throw new AppError("invalid_task_id");
  const row = get<{ id: number }>(env, "SELECT id FROM tasks WHERE key=?", `${key[1].toUpperCase()}-${Number(key[2])}`);
  if (!row) throw new AppError("task_not_found", 404);
  return row.id;
}

/**
 * Tiền tố cho một planner: chữ đầu của từng từ (team-kanban: TK), tên một từ thì ba chữ đầu (shop: SHO). Đã có planner
 * dùng thì lấy thêm chữ của từ cuối (TKA, TKAN), hết chữ thì gắn số (TK2).
 */
export function suggestPrefix(name: string, taken: Set<string>) {
  const words = name
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .map((word) => word.replace(/^\d+/, ""))
    .filter(Boolean);
  const last = words.at(-1) ?? "";
  const base = words.length > 1 ? words.map((word) => word[0]).join("").slice(0, 4) : last.slice(0, 3) || "DA";
  const rest = words.length > 1 ? last.slice(1) : last.slice(3);
  const free = (prefix: string) => PREFIX.test(prefix) && !RESERVED.has(prefix) && !taken.has(prefix);
  for (let extra = 0; base.length + extra <= 4 && extra <= rest.length; extra++)
    if (free(base + rest.slice(0, extra))) return base + rest.slice(0, extra);
  for (let n = 2; n < 1000; n++) {
    const prefix = base.slice(0, 4 - String(n).length) + n;
    if (free(prefix)) return prefix;
  }
  throw new AppError("prefix_exhausted", 409);
}

const taken = (env: Env) => new Set(all<{ prefix: string }>(env, "SELECT prefix FROM prefixes").map((row) => row.prefix));
const current = (env: Env, owner: string) =>
  get<{ prefix: string; next: number }>(env, "SELECT prefix, next FROM prefixes WHERE owner=? AND current=1", owner);

/** Planner của một dự án: nhóm chứa nó, không có nhóm thì chính nó. */
const plannerOf = (env: Env, project: string) => listGroups(env).find((group) => group.projects.includes(project))?.name ?? project;

/** Mã cho task sắp tạo, gọi trong transaction tạo task. Task không thuộc dự án nào thì để trống (T-<id>). */
export function nextKey(env: Env, project: string) {
  if (!project) return null;
  const owner = plannerOf(env, project);
  let row = current(env, owner);
  if (!row) {
    const shown = listPrefixes(env).find((item) => item.planner === owner)?.prefix;
    row = { prefix: shown ?? suggestPrefix(owner, taken(env)), next: 1 };
    exec(env, "INSERT INTO prefixes (prefix, owner) VALUES (?,?)", row.prefix, owner);
  }
  exec(env, "UPDATE prefixes SET next=next+1 WHERE prefix=?", row.prefix);
  return `${row.prefix}-${row.next}`;
}

/** Tiền tố của các planner đang có trên board, và của planner sắp thêm (extra) để app điền sẵn. */
export function listPrefixes(env: Env, extra?: string | null): Prefix[] {
  const groups = listGroups(env);
  const grouped = new Set(groups.flatMap((group) => group.projects));
  const alone = all<{ name: string }>(env, "SELECT name FROM projects ORDER BY created_at, name")
    .map((row) => row.name)
    .filter((name) => !grouped.has(name));
  const used = taken(env);
  const planners = [...groups.map((group) => group.name), ...alone];
  if (extra && !planners.includes(extra)) planners.push(extra);
  return planners.map((planner) => {
    const row = current(env, planner);
    const prefix = row?.prefix ?? suggestPrefix(planner, used);
    used.add(prefix);
    return { planner, prefix, saved: !!row };
  });
}

/** Đổi tiền tố của một planner. Chỉ task mới dùng tiền tố mới. Dùng lại tiền tố cũ của chính planner đó thì đếm tiếp. */
export function setPrefix(env: Env, planner: string, value: unknown) {
  if (!/^[\w.-]{1,100}$/.test(planner)) throw new AppError("invalid_project");
  const prefix = typeof value === "string" ? value.trim().toUpperCase() : "";
  if (!PREFIX.test(prefix) || RESERVED.has(prefix)) throw new AppError("invalid_prefix");
  transaction(env, () => {
    const owner = get<{ owner: string }>(env, "SELECT owner FROM prefixes WHERE prefix=?", prefix)?.owner;
    if (owner !== undefined && owner !== planner) throw new AppError(`prefix_taken: ${owner}`, 409);
    // Tiền tố chưa có task nào thì bỏ hẳn, planner khác còn dùng được
    exec(env, "DELETE FROM prefixes WHERE owner=? AND next=1 AND prefix<>?", planner, prefix);
    exec(env, "UPDATE prefixes SET current=0 WHERE owner=?", planner);
    exec(
      env,
      "INSERT INTO prefixes (prefix, owner) VALUES (?,?) ON CONFLICT(prefix) DO UPDATE SET current=1",
      prefix,
      planner,
    );
  });
  return listPrefixes(env);
}
