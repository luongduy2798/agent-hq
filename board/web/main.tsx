import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createRoot } from "react-dom/client";
import "@fontsource/ibm-plex-sans/400.css";
import "@fontsource/ibm-plex-sans/500.css";
import "@fontsource/ibm-plex-sans/600.css";
import "@fontsource/ibm-plex-sans/700.css";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/500.css";
import "./style.css";

type Task = {
  id: number;
  key: string;
  project: string;
  name: string;
  status: string;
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
  escalated: boolean;
  source_url: string | null;
  /** Model thật lần chạy gần nhất (claude-sonnet-5-5, gpt-6.2-sol...). */
  run_model: string;
  blocked_by: number[];
  blocked_by_keys: string[];
  deps_done: boolean;
  created_at: string;
  updated_at: string;
};
type TaskEvent = {
  id: number;
  at: string;
  actor: string;
  kind: string;
  detail: string;
};

const BOARD = [
  "Backlog",
  "Waiting",
  "Ready",
  "In progress",
  "Needs approval",
  "Resume",
  "Review",
  "Done",
];
const CLOSED = ["Failed", "Cancelled"];
const ALL_STATUSES = [...BOARD, ...CLOSED];
/** Nhãn cũ (thẻ đã đóng trước 26/12/2026): không còn tạo thẻ planner. */
const PLANNER = "planner";
const MODELS = ["", "haiku", "sonnet", "opus", "codex"];
const CLAUDE_EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const DONE_LIMIT = 15;

/** Model Codex có trên máy Mac. Task chọn "codex/<slug>" thì worker Codex chạy model đó. */
interface CodexModel {
  slug: string;
  name: string;
  desc?: string;
  efforts: string[];
}
/** Model trên máy Mac (dispatcher gửi lên qua `ahq models --sync`). */
/** Nhóm dự án (groups.conf trên máy Mac): lọc theo nhóm thì thấy task của mọi dự án trong nhóm. */
interface ProjectGroup {
  name: string;
  projects: string[];
}
const GROUP_PREFIX = "group:";

interface MachineModels {
  codex: CodexModel[];
  /** Model Codex dùng khi task chọn "codex" (config Codex trên máy). */
  codex_default: string;
  /** Alias Claude -> model thật lần chạy gần nhất (sonnet -> claude-sonnet-5-5). */
  claude: Record<string, string>;
}
const NO_MODELS: MachineModels = { codex: [], codex_default: "", claude: {} };
const Models = createContext<MachineModels>(NO_MODELS);

const isCodex = (model: string) => model === "codex" || model.startsWith("codex/");
const codexSlug = (model: string, m: MachineModels) =>
  model === "codex" ? m.codex_default : model.startsWith("codex/") ? model.slice(6) : "";

/** Tên dễ đọc: claude-sonnet-5-5 -> Sonnet 5.5; slug Codex -> tên trong danh sách. */
function prettyModel(id: string, m: MachineModels) {
  const codex = m.codex.find((c) => c.slug === id);
  if (codex) return codex.name;
  const claude = /^claude-([a-z]+)-(\d+(?:-\d{1,2})*)(?:-\d{8})?$/.exec(id);
  if (claude) return `${claude[1][0].toUpperCase()}${claude[1].slice(1)} ${claude[2].replace(/-/g, ".")}`;
  return id;
}

/** Model thật của task: lần chạy gần nhất, hoặc model mà alias/codex đang trỏ tới trên máy. */
function actualModel(model: string, m: MachineModels, runModel = "") {
  if (runModel) return runModel;
  if (isCodex(model)) return codexSlug(model, m);
  return m.claude[model] ?? "";
}

/** Nhãn ngắn trên thẻ: "Sonnet 5.5"; Codex ghi tên model (gpt-6-luna), màu nhãn cho biết là Codex. */
function modelLabel(model: string, m: MachineModels, runModel = "") {
  if (!model) return "mặc định";
  if (model === PLANNER) return "Planner";
  const actual = actualModel(model, m, runModel);
  if (isCodex(model)) return actual || "codex";
  return actual ? prettyModel(actual, m) : model;
}

/** Các lựa chọn model: Claude (kèm model thật), codex (model mặc định trên máy), rồi từng model Codex. */
function modelOptions(m: MachineModels, current: string, withDefault: boolean) {
  const options: { value: string; label: string; title?: string }[] = MODELS.filter((v) => withDefault || v).map((v) => {
    if (!v) return { value: v, label: "mặc định" };
    if (v === "codex") {
      const def = m.codex_default ? prettyModel(m.codex_default, m) : "";
      return { value: v, label: `codex · mặc định trên máy${def ? ` (${def})` : ""}` };
    }
    return { value: v, label: m.claude[v] ? `${v} · ${prettyModel(m.claude[v], m)}` : v };
  });
  for (const c of m.codex)
    options.push({ value: `codex/${c.slug}`, label: `codex · ${c.name}`, title: c.desc });
  if (current && !options.some((o) => o.value === current))
    options.push({ value: current, label: modelLabel(current, m) });
  return options;
}

/** Mức suy luận model hỗ trợ: Claude low..max; Codex theo danh sách của model (có model tới ultra). */
function effortOptions(model: string, m: MachineModels, current = "") {
  let list = CLAUDE_EFFORTS;
  if (isCodex(model)) {
    const codex = m.codex.find((c) => c.slug === codexSlug(model, m));
    list = codex?.efforts.length ? codex.efforts : ["low", "medium", "high", "xhigh"];
  }
  return current && !list.includes(current) ? [...list, current] : list;
}

const ERRORS: Record<string, string> = {
  invalid_password: "Sai mật khẩu.",
  login_rate_limited: "Thử sai quá nhiều lần, đợi 15 phút.",
  status_conflict:
    "Task vừa bị đổi trạng thái ở nơi khác. Tải lại rồi thử lại.",
  dependency_cycle: "Phụ thuộc tạo thành vòng lặp.",
  task_not_found: "Không tìm thấy task.",
  invalid_name: "Tên task không được trống.",
  planner_task:
    "Thẻ cũ của planner, không giao cho worker được. Muốn giao thì mở task, chọn model khác trước.",
  planner_model_removed: "Không còn thẻ planner: chọn model của worker sẽ làm.",
};
const message = (error: unknown) => {
  const code = error instanceof Error ? error.message : String(error);
  return ERRORS[code] || code;
};

let csrf = "";
async function api<T = any>(
  path: string,
  method = "GET",
  body?: unknown,
): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method,
    headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const data: any = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401 && path !== "/login")
      window.dispatchEvent(new Event("session-expired"));
    throw new Error(data.error || `http_${response.status}`);
  }
  return data;
}

const ago = (iso: string | null) => {
  if (!iso) return "";
  const minutes = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (minutes < 1) return "vừa xong";
  if (minutes < 60) return `${minutes} phút trước`;
  if (minutes < 1440) return `${Math.round(minutes / 60)} giờ trước`;
  return `${Math.round(minutes / 1440)} ngày trước`;
};
const statusClass = (status: string) =>
  `status-${status.toLowerCase().replace(/\s+/g, "-")}`;

function Login({ onDone }: { onDone: () => void }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <main className="login">
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          setBusy(true);
          setError("");
          try {
            csrf = (await api<{ csrf: string }>("/login", "POST", { password }))
              .csrf;
            onDone();
          } catch (e) {
            setError(message(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        <h1>agent-hq</h1>
        <p>Bảng task của planner và worker.</p>
        <label>
          Mật khẩu
          <input
            type="password"
            autoFocus
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        {error && <div className="error">{error}</div>}
        <button className="primary" disabled={busy || !password}>
          Đăng nhập
        </button>
      </form>
    </main>
  );
}

/** Model và mức suy luận worker dùng. Trống = chưa chạy, worker sẽ dùng mặc định của agent-hq. */
function ModelBadge({ task }: { task: Task }) {
  const models = useContext(Models);
  const actual = actualModel(task.model, models, task.run_model);
  const label = modelLabel(task.model, models, task.run_model);
  return (
    <span
      className="model-badge"
      title={
        task.model === PLANNER
          ? "Planner tự làm, không giao cho worker"
          : task.model
          ? `Model ${task.model}${actual && actual !== task.model ? ` → ${actual}` : ""}${
              task.run_model ? " (lần chạy gần nhất)" : ""
            }, mức suy luận ${task.effort || "mặc định"}`
          : "Chưa chọn: worker dùng model và mức suy luận mặc định của agent-hq"
      }
    >
      <span className={`model m-${isCodex(task.model) ? "codex" : task.model || "default"}`}>{label}</span>
      {task.effort && <span className={`effort e-${task.effort}`}>{task.effort}</span>}
    </span>
  );
}

function Card({
  task,
  byId,
  onOpen,
}: {
  task: Task;
  byId: Map<number, Task>;
  onOpen: () => void;
}) {
  const waitingOn = task.blocked_by_keys.filter(
    (_, i) => byId.get(task.blocked_by[i])?.status !== "Done",
  );
  return (
    <article
      className={`card ${statusClass(task.status)}`}
      draggable
      onDragStart={(event) => {
        event.dataTransfer.setData("text/plain", String(task.id));
        event.dataTransfer.effectAllowed = "move";
      }}
      onClick={onOpen}
      onKeyDown={(event) => event.key === "Enter" && onOpen()}
      tabIndex={0}
    >
      <div className="card-top">
        <code>{task.key}</code>
        {task.project && <span className="tag">{task.project}</span>}
        <ModelBadge task={task} />
      </div>
      <div className="card-name">{task.name}</div>
      {task.status === "Needs approval" && task.question && (
        <div className="card-question">❓ {task.question}</div>
      )}
      <div className="card-meta">
        {waitingOn.map((key) => (
          <span key={key} className="chip">
            chờ {key}
          </span>
        ))}
        {task.epic && <span className="chip epic">{task.epic}</span>}
        {task.pr && (
          <a
            href={task.pr}
            target="_blank"
            rel="noreferrer"
            onClick={(e) => e.stopPropagation()}
          >
            PR
          </a>
        )}
        {task.cost_usd > 0 && (
          <span className="muted">${task.cost_usd.toFixed(2)}</span>
        )}
      </div>
    </article>
  );
}

function Column({
  status,
  tasks,
  byId,
  onOpen,
  onDrop,
}: {
  status: string;
  tasks: Task[];
  byId: Map<number, Task>;
  onOpen: (task: Task) => void;
  onDrop: (id: number, status: string) => void;
}) {
  const [over, setOver] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const limited =
    status === "Done" && !expanded ? tasks.slice(-DONE_LIMIT).reverse() : tasks;
  return (
    <section
      className={`column ${over ? "over" : ""} ${statusClass(status)}`}
      onDragOver={(event) => {
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(event) => {
        event.preventDefault();
        setOver(false);
        const id = Number(event.dataTransfer.getData("text/plain"));
        if (id) onDrop(id, status);
      }}
    >
      <h2>
        <span className="dot" />
        {status}
        <small>{tasks.length}</small>
      </h2>
      <div className="cards">
        {limited.map((task) => (
          <Card
            key={task.id}
            task={task}
            byId={byId}
            onOpen={() => onOpen(task)}
          />
        ))}
        {status === "Done" && tasks.length > DONE_LIMIT && (
          <button className="link" onClick={() => setExpanded(!expanded)}>
            {expanded ? "Thu gọn" : `Xem cả ${tasks.length} task`}
          </button>
        )}
      </div>
    </section>
  );
}

type Draft = Pick<
  Task,
  | "name"
  | "project"
  | "status"
  | "epic"
  | "area"
  | "spec"
  | "model"
  | "effort"
  | "autonomy"
  | "pr"
> & { blocked_by: string };
const EMPTY: Draft = {
  name: "",
  project: "",
  status: "Backlog",
  epic: "",
  area: "",
  spec: "",
  model: "",
  effort: "",
  autonomy: "Auto",
  pr: "",
  blocked_by: "",
};
const toDraft = (task: Task): Draft => ({
  name: task.name,
  project: task.project,
  status: task.status,
  epic: task.epic,
  area: task.area,
  spec: task.spec,
  model: task.model,
  effort: task.effort,
  autonomy: task.autonomy,
  pr: task.pr,
  blocked_by: task.blocked_by_keys.join(", "),
});

function Drawer({
  task,
  projects,
  defaultProject,
  onClose,
  onSaved,
  notify,
}: {
  task: Task | null;
  projects: string[];
  defaultProject: string;
  onClose: () => void;
  onSaved: () => void;
  notify: (text: string) => void;
}) {
  const models = useContext(Models);
  const [draft, setDraft] = useState<Draft>(
    task ? toDraft(task) : { ...EMPTY, project: defaultProject },
  );
  const [answer, setAnswer] = useState("");
  const [upgrade, setUpgrade] = useState({ model: "", effort: "" });
  const [events, setEvents] = useState<TaskEvent[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (task)
      api<TaskEvent[]>(`/tasks/${task.id}/events`)
        .then(setEvents)
        .catch(() => setEvents([]));
  }, [task]);
  useEffect(() => {
    const close = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [onClose]);

  const set =
    (field: keyof Draft) =>
    (
      event: React.ChangeEvent<
        HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
      >,
    ) =>
      setDraft({ ...draft, [field]: event.target.value });

  async function run(action: () => Promise<unknown>, done: string) {
    setBusy(true);
    setError("");
    try {
      await action();
      notify(done);
      onSaved();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  function save() {
    const body: Record<string, unknown> = {};
    const original = task ? toDraft(task) : null;
    for (const key of Object.keys(draft) as (keyof Draft)[])
      if (!original || draft[key] !== original[key])
        body[key] =
          key === "blocked_by"
            ? draft.blocked_by.split(/[\s,]+/).filter(Boolean)
            : draft[key];
    if (task && !Object.keys(body).length) return onClose();
    void run(
      () =>
        task
          ? api(`/tasks/${task.id}`, "PATCH", body)
          : api("/tasks", "POST", body),
      task ? `Đã lưu ${task.key}` : "Đã tạo task",
    );
  }

  return (
    <div className="overlay" onClick={onClose}>
      <aside className="drawer" onClick={(e) => e.stopPropagation()}>
        <header className="drawer-head">
          <div>
            {task && (
              <div className="drawer-meta">
                <code>{task.key}</code>
                <ModelBadge task={task} />
              </div>
            )}
            <h2>{task ? task.name : "Task mới"}</h2>
          </div>
          <button onClick={onClose} aria-label="Đóng">
            ✕
          </button>
        </header>

        {task?.question && (
          <section
            className={`question ${task.status === "Needs approval" ? "open" : ""}`}
          >
            <h3>
              Câu hỏi của worker <small>{ago(task.question_at)}</small>
              {task.escalated && <span className="chip">đang chờ bạn</span>}
            </h3>
            <p className="pre">{task.question}</p>
            {task.answer && (
              <>
                <h3>Trả lời gần nhất</h3>
                <p className="pre">{task.answer}</p>
              </>
            )}
            {task.status === "Needs approval" && (
              <>
                <textarea
                  rows={4}
                  placeholder="Câu trả lời cho worker…"
                  value={answer}
                  onChange={(e) => setAnswer(e.target.value)}
                />
                <div className="row">
                  <select
                    value={upgrade.model}
                    onChange={(e) =>
                      setUpgrade({ ...upgrade, model: e.target.value })
                    }
                  >
                    <option value="">
                      Giữ model ({modelLabel(task.model, models, task.run_model)})
                    </option>
                    {modelOptions(models, "", false).map((o) => (
                      <option key={o.value} value={o.value} title={o.title}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                  <select
                    value={upgrade.effort}
                    onChange={(e) =>
                      setUpgrade({ ...upgrade, effort: e.target.value })
                    }
                  >
                    <option value="">
                      Giữ mức suy luận ({task.effort || "mặc định"})
                    </option>
                    {effortOptions(upgrade.model || task.model, models).map((m) => (
                      <option key={m}>{m}</option>
                    ))}
                  </select>
                  <button
                    className="primary"
                    disabled={busy || !answer.trim()}
                    onClick={() =>
                      run(
                        () =>
                          api(`/tasks/${task.id}`, "PATCH", {
                            answer,
                            status: "Resume",
                            ...(upgrade.model ? { model: upgrade.model } : {}),
                            ...(upgrade.effort
                              ? { effort: upgrade.effort }
                              : {}),
                          }),
                        `${task.key} → Resume`,
                      )
                    }
                  >
                    Trả lời & chạy tiếp
                  </button>
                </div>
              </>
            )}
          </section>
        )}

        <div className="form">
          <label className="wide">
            Tên
            <input
              value={draft.name}
              onChange={set("name")}
              autoFocus={!task}
            />
          </label>
          <label>
            Dự án
            <input
              list="projects"
              value={draft.project}
              onChange={set("project")}
            />
            <datalist id="projects">
              {projects.map((p) => (
                <option key={p} value={p} />
              ))}
            </datalist>
          </label>
          <label>
            Trạng thái
            <select value={draft.status} onChange={set("status")}>
              {ALL_STATUSES.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </label>
          <label>
            Model
            <select value={draft.model} onChange={set("model")}>
              {modelOptions(models, draft.model, true).map((o) => (
                <option key={o.value} value={o.value} title={o.title}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Mức suy luận
            <select value={draft.effort} onChange={set("effort")} disabled={draft.model === PLANNER}>
              {["", ...effortOptions(draft.model, models, draft.effort)].map((m) => (
                <option key={m} value={m}>
                  {m || "mặc định"}
                </option>
              ))}
            </select>
          </label>
          <label>
            Mức tự chủ
            <select value={draft.autonomy} onChange={set("autonomy")}>
              <option>Auto</option>
              <option>Ask first</option>
            </select>
          </label>
          <label>
            Epic
            <input
              placeholder="epic/ten-ngan"
              value={draft.epic}
              onChange={set("epic")}
            />
          </label>
          <label>
            Chờ task (Blocked by)
            <input
              placeholder="TK-3, TK-5"
              value={draft.blocked_by}
              onChange={set("blocked_by")}
            />
          </label>
          <label>
            PR
            <input value={draft.pr} onChange={set("pr")} />
          </label>
          <label className="wide">
            Vùng code
            <input value={draft.area} onChange={set("area")} />
          </label>
          <label className="wide">
            Spec
            <textarea rows={12} value={draft.spec} onChange={set("spec")} />
          </label>
        </div>
        {error && <div className="error">{error}</div>}
        <div className="row end">
          {task && (
            <button
              className="danger"
              disabled={busy}
              onClick={() =>
                window.confirm(`Xóa hẳn ${task.key}? Không hoàn tác được.`) &&
                run(
                  () => api(`/tasks/${task.id}`, "DELETE"),
                  `Đã xóa ${task.key}`,
                )
              }
            >
              Xóa
            </button>
          )}
          <span className="grow" />
          <button onClick={onClose}>Hủy</button>
          <button className="primary" disabled={busy} onClick={save}>
            {task ? "Lưu" : "Tạo task"}
          </button>
        </div>

        {task && (
          <section className="details">
            <dl>
              {(
                [
                  ["Branch", task.branch],
                  ["Session", task.session_id],
                  ["Lần chạy", task.attempts],
                  ["Lượt", task.turns],
                  ["Chi phí", `$${task.cost_usd.toFixed(4)}`],
                  ["Tạo", new Date(task.created_at).toLocaleString()],
                ] as [string, string | number][]
              )
                .filter(([, value]) => value !== "")
                .map(([label, value]) => (
                  <React.Fragment key={label}>
                    <dt>{label}</dt>
                    <dd>{value}</dd>
                  </React.Fragment>
                ))}
            </dl>
            {task.source_url && (
              <a href={task.source_url} target="_blank" rel="noreferrer">
                Mở trang gốc
              </a>
            )}
            <h3>Lịch sử</h3>
            <ol className="events">
              {events.map((e) => (
                <li key={e.id}>
                  <small>
                    {new Date(e.at).toLocaleString()} · {e.actor}
                  </small>
                  <span>
                    <b>{e.kind}</b> {e.detail}
                  </span>
                </li>
              ))}
            </ol>
          </section>
        )}
      </aside>
    </div>
  );
}

const REFRESH_MS = 15000;

/** Refresh now; shows seconds until the next automatic refresh. */
function RefreshButton({
  nextAt,
  busy,
  onClick,
}: {
  nextAt: number;
  busy: boolean;
  onClick: () => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, []);
  const left = Math.max(0, nextAt - now);
  const seconds = Math.ceil(left / 1000);
  return (
    <button
      className="refresh"
      onClick={onClick}
      disabled={busy}
      title="Tải lại ngay. Board tự tải lại mỗi 15 giây."
      aria-label={
        busy ? "Đang tải lại" : `Tải lại ngay, tự tải sau ${seconds} giây`
      }
      style={
        { "--progress": busy ? 1 : left / REFRESH_MS } as React.CSSProperties
      }
    >
      <span className={busy ? "refresh-icon spin" : "refresh-icon"} aria-hidden>
        ↻
      </span>
      <span className="refresh-count">{busy ? "…" : `${seconds}s`}</span>
    </button>
  );
}

/** Cầu nối do app Agent HQ trên Mac gắn vào khi board chạy bên trong app. */
interface AgentHQAppBridge {
  embedded: true;
  ready(): void;
  dispatch(): Promise<{ code: number; output: string }>;
  openExternal(): void;
}
declare global {
  interface Window {
    agentHQApp?: AgentHQAppBridge;
  }
}
const appBridge = typeof window !== "undefined" ? window.agentHQApp : undefined;

interface DispatcherState {
  interval: number | null;
  last_run_at: string | null;
  last_trigger: string | null;
  paused: boolean;
  /** Board bản cũ chưa có. */
  alerts?: string[];
  last_scheduled_at: string | null;
  next_at: string | null;
  recent: { at: string; trigger: string }[];
}

const TRIGGER_LABEL: Record<string, string> = {
  schedule: "theo lịch",
  kick: "tự chạy khi task đổi trạng thái",
  app: "bấm trong app",
  manual: "chạy tay",
};

const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString("vi-VN", { hour12: false });

/**
 * Lượt tự động tiếp theo của dispatcher (chạy trên máy Mac). Task kéo sang Ready trên web
 * sẽ được nhận ở lượt đó; trong app Mac có nút chạy ngay.
 */
function DispatcherStatus({
  state,
  onRan,
  onError,
}: {
  state: DispatcherState | null;
  onRan?: () => void;
  onError?: (text: string) => void;
}) {
  const [running, setRunning] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  if (!state?.next_at || !state.interval) return null;
  const left = Date.parse(state.next_at) - now;
  const sinceLast = state.last_run_at ? now - Date.parse(state.last_run_at) : Infinity;
  // launchd có thể lệch vài giây; quá một chu kỳ mà chưa thấy lượt mới thì máy Mac đang tắt/ngủ
  const late = -left > state.interval * 1000 + 60000;
  let text: string;
  if (state.paused && !late) text = "đã dừng";
  else if (sinceLast < 10000) text = "vừa chạy";
  else if (late) text = `trễ ${Math.round(-left / 60000)} phút`;
  else if (left <= 0) text = "sắp chạy";
  else {
    const sec = Math.ceil(left / 1000);
    text = `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
  }
  const title = [
    `Cứ ${state.interval % 60 ? `${state.interval} giây` : `${state.interval / 60} phút`}, máy chạy Agent HQ mở worker cho task chưa có ai làm (Ready, Resume).`,
    state.paused
      ? "Đang tạm dừng: không chạy task mới cho tới khi bấm Start trong app."
      : "Số đếm là lượt tới. Không muốn chờ thì mở app Agent HQ, bấm nút tam giác cạnh số đếm.",
    ...(late
      ? ["Đã quá giờ mà chưa thấy lượt mới: máy chạy Agent HQ có thể đang tắt, đang ngủ, hoặc hệ thống đã dừng."]
      : []),
    "",
    "Các lượt gần đây:",
    ...state.recent.map((r) => `${clock(r.at)}  ${TRIGGER_LABEL[r.trigger] ?? r.trigger}`),
  ].join("\n");
  const runNow = async () => {
    if (!appBridge) return;
    setRunning(true);
    try {
      const result = await appBridge.dispatch();
      if (result.code !== 0) onError?.(result.output.split("\n").slice(-2).join(" ") || `exit ${result.code}`);
      else onRan?.();
    } catch (e) {
      onError?.(message(e));
    } finally {
      setRunning(false);
    }
  };
  const pill = (
    <span
      className={`dispatcher ${late || state.paused ? "late" : ""}`}
      title={title}
      style={
        {
          "--progress": late || state.paused || left <= 0 ? 0 : Math.min(1, left / (state.interval * 1000)),
        } as React.CSSProperties
      }
    >
      <span className="dispatcher-label">Chạy task</span>
      <span className="dispatcher-count">{running ? "đang chạy…" : text}</span>
    </span>
  );
  if (!appBridge) return pill;
  return (
    <span className="dispatcher-group">
      {pill}
      <button
        className="icon-btn"
        disabled={running || state.paused}
        onClick={() => void runNow()}
        title="Chạy task ngay, không chờ lượt tới"
        aria-label="Chạy task ngay"
      >
        <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M5 3l8 5-8 5z" fill="currentColor" />
        </svg>
      </button>
    </span>
  );
}

function Board({ onLogout }: { onLogout: () => void }) {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [projects, setProjects] = useState<string[]>([]);
  const [groups, setGroups] = useState<ProjectGroup[]>([]);
  // "" = mọi dự án, "group:<tên>" = mọi dự án trong nhóm, còn lại là tên dự án
  const [project, setProject] = useState(
    () => localStorage.getItem("ahq-project") || "",
  );
  const [search, setSearch] = useState("");
  const [showClosed, setShowClosed] = useState(false);
  const [open, setOpen] = useState<Task | "new" | null>(null);
  const [toast, setToast] = useState("");
  const [dispatcher, setDispatcher] = useState<DispatcherState | null>(null);
  const [machineModels, setMachineModels] = useState<MachineModels>(NO_MODELS);
  // Báo app Mac rằng board hỗ trợ chạy bên trong app, để app ẩn thanh công cụ trùng của nó
  useEffect(() => appBridge?.ready(), []);

  const load = useCallback(async () => {
    try {
      const [list, names, state, codex, groupList] = await Promise.all([
        api<Task[]>("/tasks"),
        api<string[]>("/projects"),
        api<DispatcherState>("/dispatcher").catch(() => null),
        api<MachineModels>("/models").catch(() => null),
        api<ProjectGroup[]>("/groups").catch(() => null),
      ]);
      setTasks(list);
      setProjects(names);
      if (groupList) setGroups(groupList);
      setDispatcher(state);
      if (codex) setMachineModels(codex);
    } catch (e) {
      setToast(message(e));
    }
  }, []);

  // Auto refresh: every REFRESH_MS while the page is on screen, at once when
  // it comes back on screen, and on demand. Each refresh restarts the countdown.
  const [nextAt, setNextAt] = useState(() => Date.now() + REFRESH_MS);
  const [refreshing, setRefreshing] = useState(false);
  const inFlight = useRef(false);
  const lastAt = useRef(0);
  const refresh = useCallback(
    async (manual = false) => {
      if (inFlight.current) return;
      // visibilitychange and focus often fire together on return.
      if (!manual && Date.now() - lastAt.current < 1500) return;
      inFlight.current = true;
      setRefreshing(true);
      try {
        await load();
      } finally {
        inFlight.current = false;
        lastAt.current = Date.now();
        setRefreshing(false);
        setNextAt(Date.now() + REFRESH_MS);
      }
    },
    [load],
  );
  useEffect(() => {
    void refresh(true);
  }, [refresh]);
  useEffect(() => {
    const timer = window.setTimeout(
      () => {
        if (document.visibilityState === "visible") void refresh(true);
      },
      Math.max(0, nextAt - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [nextAt, refresh]);
  // Ngay sau lượt dispatcher theo lịch thì tải lại để thấy task vừa được nhận
  useEffect(() => {
    if (!dispatcher?.next_at) return;
    const wait = Date.parse(dispatcher.next_at) + 8000 - Date.now();
    if (wait <= 0 || wait > 30 * 60000) return;
    const timer = window.setTimeout(() => {
      if (document.visibilityState === "visible") void refresh(true);
    }, wait);
    return () => window.clearTimeout(timer);
  }, [dispatcher?.next_at, refresh]);
  useEffect(() => {
    const onReturn = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", onReturn);
    window.addEventListener("focus", onReturn);
    return () => {
      document.removeEventListener("visibilitychange", onReturn);
      window.removeEventListener("focus", onReturn);
    };
  }, [refresh]);
  useEffect(() => {
    localStorage.setItem("ahq-project", project);
  }, [project]);
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(""), 4000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const byId = useMemo(() => new Map(tasks.map((t) => [t.id, t])), [tasks]);
  // Nhóm đã chọn mà không còn trên board thì coi như "Mọi dự án"
  const members = project.startsWith(GROUP_PREFIX)
    ? groups.find((g) => GROUP_PREFIX + g.name === project)?.projects
    : undefined;
  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase();
    const inScope = (t: Task) =>
      !project ||
      (project.startsWith(GROUP_PREFIX) ? !members || members.includes(t.project) : t.project === project);
    return tasks.filter(
      (t) =>
        inScope(t) &&
        (!needle ||
          `${t.key} ${t.name} ${t.epic} ${t.area}`
            .toLowerCase()
            .includes(needle)),
    );
  }, [tasks, project, members, search]);
  const pending = visible.filter((t) => t.status === "Needs approval").length;

  async function move(id: number, status: string) {
    const task = byId.get(id);
    if (!task || task.status === status) return;
    setTasks((list) => list.map((t) => (t.id === id ? { ...t, status } : t)));
    try {
      await api(`/tasks/${id}`, "PATCH", {
        status,
        expect_status: task.status,
      });
      setToast(`${task.key} → ${status}`);
    } catch (e) {
      setToast(message(e));
    }
    void refresh(true);
  }

  return (
    <Models.Provider value={machineModels}>
    <div className="app">
      <header className={appBridge ? "top embedded" : "top"}>
        <div className="top-left">
          <h1 className="top-title">{appBridge ? "Board" : "agent-hq"}</h1>
          {pending > 0 && <span className="badge">{pending} câu hỏi chờ</span>}
          <select
            className="project-select"
            value={project}
            onChange={(e) => setProject(e.target.value)}
            aria-label="Lọc theo dự án"
          >
            <option value="">Mọi dự án</option>
            {groups.length > 0 ? (
              <>
                <optgroup label="Nhóm dự án">
                  {groups.map((g) => (
                    <option key={g.name} value={GROUP_PREFIX + g.name} title={g.projects.join(", ")}>
                      {g.name} (nhóm {g.projects.length} dự án)
                    </option>
                  ))}
                </optgroup>
                <optgroup label="Dự án">
                  {projects.map((p) => (
                    <option key={p}>{p}</option>
                  ))}
                </optgroup>
              </>
            ) : (
              projects.map((p) => <option key={p}>{p}</option>)
            )}
          </select>
          <span className="search">
            <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
              <circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
              <path d="M10.5 10.5L14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
            <input
              type="search"
              placeholder="Tìm TK-12, tên, epic…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label="Tìm task"
            />
          </span>
          <label className={showClosed ? "toggle on" : "toggle"}>
            <input
              type="checkbox"
              checked={showClosed}
              onChange={(e) => setShowClosed(e.target.checked)}
            />
            Failed/Cancelled
          </label>
        </div>
        <div className="top-right">
          <DispatcherStatus
            state={dispatcher}
            onRan={() => void refresh(true)}
            onError={setToast}
          />
          <RefreshButton
            nextAt={nextAt}
            busy={refreshing}
            onClick={() => void refresh(true)}
          />
          {appBridge && (
            <button
              className="icon-btn"
              onClick={() => appBridge.openExternal()}
              title="Mở board trong trình duyệt"
              aria-label="Mở board trong trình duyệt"
            >
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M9 2.5h4.5V7M13.5 2.5L7.5 8.5M12 9.5v4H2.5V4h4" />
              </svg>
            </button>
          )}
          <button className="primary" onClick={() => setOpen("new")}>
            + Task
          </button>
          <button
            className="ghost"
            onClick={async () => {
              await api("/logout", "POST").catch(() => undefined);
              onLogout();
            }}
          >
            Thoát
          </button>
        </div>
      </header>
      {!!dispatcher?.alerts?.length && (
        <div className="alerts" role="alert">
          {dispatcher.alerts.map((text) => (
            <p key={text}>{text}</p>
          ))}
        </div>
      )}
      <main className="board">
        {[...BOARD, ...(showClosed ? CLOSED : [])].map((status) => (
          <Column
            key={status}
            status={status}
            tasks={visible.filter((t) => t.status === status)}
            byId={byId}
            onOpen={setOpen}
            onDrop={move}
          />
        ))}
      </main>
      {open && (
        <Drawer
          key={open === "new" ? "new" : open.id}
          task={open === "new" ? null : (byId.get(open.id) ?? open)}
          projects={projects}
          defaultProject={project.startsWith(GROUP_PREFIX) ? "" : project}
          onClose={() => setOpen(null)}
          onSaved={() => {
            setOpen(null);
            void refresh(true);
          }}
          notify={setToast}
        />
      )}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </div>
    </Models.Provider>
  );
}

function App() {
  const [state, setState] = useState<"loading" | "login" | "board">("loading");
  useEffect(() => {
    const expired = () => {
      csrf = "";
      setState("login");
    };
    window.addEventListener("session-expired", expired);
    api<{ csrf: string }>("/session")
      .then((current) => {
        csrf = current.csrf;
        setState("board");
      })
      .catch(() => setState("login"));
    return () => window.removeEventListener("session-expired", expired);
  }, []);
  if (state === "loading") return null;
  if (state === "login") return <Login onDone={() => setState("board")} />;
  return <Board onLogout={() => setState("login")} />;
}

createRoot(document.getElementById("root")!).render(<App />);
