import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createRoot } from "react-dom/client";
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
  blocked_by: number[];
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
const MODELS = ["", "haiku", "sonnet", "opus"];
const EFFORTS = ["", "low", "medium", "high", "max"];
const DONE_LIMIT = 15;

const ERRORS: Record<string, string> = {
  invalid_password: "Sai mật khẩu.",
  login_rate_limited: "Thử sai quá nhiều lần, đợi 15 phút.",
  status_conflict:
    "Task vừa bị đổi trạng thái ở nơi khác. Tải lại rồi thử lại.",
  dependency_cycle: "Phụ thuộc tạo thành vòng lặp.",
  task_not_found: "Không tìm thấy task.",
  notion_not_configured: "Server chưa có NOTION_TOKEN.",
  notion_user_not_found: "Không tìm thấy người dùng Notion với email này.",
  notion_http_401: "NOTION_TOKEN không hợp lệ.",
  notion_http_404:
    "Không thấy database. Đã thêm integration vào Connections của database chưa?",
  invalid_notion_database: "Link hoặc ID database không hợp lệ.",
  invalid_name: "Tên task không được trống.",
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

function Card({
  task,
  byId,
  onOpen,
}: {
  task: Task;
  byId: Map<number, Task>;
  onOpen: () => void;
}) {
  const waitingOn = task.blocked_by.filter(
    (id) => byId.get(id)?.status !== "Done",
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
        {task.model && (
          <span className="tag muted">
            {task.model}
            {task.effort && `·${task.effort}`}
          </span>
        )}
      </div>
      <div className="card-name">{task.name}</div>
      {task.status === "Needs approval" && task.question && (
        <div className="card-question">❓ {task.question}</div>
      )}
      <div className="card-meta">
        {waitingOn.map((id) => (
          <span key={id} className="chip">
            chờ T-{id}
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
        {task.source_url && <span className="muted">Notion</span>}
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
  blocked_by: task.blocked_by.map((id) => `T-${id}`).join(", "),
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
            {task && <code>{task.key}</code>}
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
              {task.escalated && <span className="chip">đã báo Telegram</span>}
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
                      Giữ model ({task.model || "mặc định"})
                    </option>
                    {MODELS.filter(Boolean).map((m) => (
                      <option key={m}>{m}</option>
                    ))}
                  </select>
                  <select
                    value={upgrade.effort}
                    onChange={(e) =>
                      setUpgrade({ ...upgrade, effort: e.target.value })
                    }
                  >
                    <option value="">
                      Giữ effort ({task.effort || "mặc định"})
                    </option>
                    {EFFORTS.filter(Boolean).map((m) => (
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
              {MODELS.map((m) => (
                <option key={m} value={m}>
                  {m || "mặc định"}
                </option>
              ))}
            </select>
          </label>
          <label>
            Effort
            <select value={draft.effort} onChange={set("effort")}>
              {EFFORTS.map((m) => (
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
              placeholder="T-3, T-5"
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
                Mở trang Notion gốc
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

function ImportDialog({
  projects,
  defaultProject,
  onClose,
  onDone,
}: {
  projects: string[];
  defaultProject: string;
  onClose: () => void;
  onDone: (text: string) => void;
}) {
  const [form, setForm] = useState({
    database: "",
    project: defaultProject,
    people_prop: "",
    person_email: "",
    spec_prop: "",
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const field = (name: keyof typeof form) => ({
    value: form[name],
    onChange: (event: React.ChangeEvent<HTMLInputElement>) =>
      setForm({ ...form, [name]: event.target.value }),
  });
  return (
    <div className="overlay" onClick={onClose}>
      <form
        className="dialog"
        onClick={(e) => e.stopPropagation()}
        onSubmit={async (event) => {
          event.preventDefault();
          setBusy(true);
          setError("");
          const body = Object.fromEntries(
            Object.entries(form).filter(([, value]) => value.trim()),
          );
          try {
            const r = await api<{
              created: number;
              updated: number;
              skipped: number;
            }>("/import/notion", "POST", body);
            onDone(
              `Import xong: ${r.created} mới, ${r.updated} cập nhật, ${r.skipped} bỏ qua`,
            );
          } catch (e) {
            setError(message(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        <h2>Import từ Notion</h2>
        <p>
          Task vào cột Backlog. Import lại sẽ cập nhật task còn ở Backlog. Thêm
          integration của server vào Connections của database trước.
        </p>
        <label>
          Link hoặc ID database
          <input required autoFocus {...field("database")} />
        </label>
        <label>
          Dự án
          <input list="projects-import" {...field("project")} />
          <datalist id="projects-import">
            {projects.map((p) => (
              <option key={p} value={p} />
            ))}
          </datalist>
        </label>
        <div className="row">
          <label>
            Cột người phụ trách
            <input placeholder="Assignee" {...field("people_prop")} />
          </label>
          <label>
            Email của bạn
            <input type="email" {...field("person_email")} />
          </label>
        </div>
        <label>
          Cột chứa mô tả (tùy chọn)
          <input placeholder="Description" {...field("spec_prop")} />
        </label>
        {error && <div className="error">{error}</div>}
        <div className="row end">
          <button type="button" onClick={onClose}>
            Hủy
          </button>
          <button className="primary" disabled={busy}>
            {busy ? "Đang import…" : "Import"}
          </button>
        </div>
      </form>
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

function Board({ onLogout }: { onLogout: () => void }) {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [projects, setProjects] = useState<string[]>([]);
  const [project, setProject] = useState(
    () => localStorage.getItem("ahq-project") || "",
  );
  const [search, setSearch] = useState("");
  const [showClosed, setShowClosed] = useState(false);
  const [open, setOpen] = useState<Task | "new" | null>(null);
  const [importing, setImporting] = useState(false);
  const [toast, setToast] = useState("");

  const load = useCallback(async () => {
    try {
      const [list, names] = await Promise.all([
        api<Task[]>("/tasks"),
        api<string[]>("/projects"),
      ]);
      setTasks(list);
      setProjects(names);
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
  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return tasks.filter(
      (t) =>
        (!project || t.project === project) &&
        (!needle ||
          `${t.key} ${t.name} ${t.epic} ${t.area}`
            .toLowerCase()
            .includes(needle)),
    );
  }, [tasks, project, search]);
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
    <div className="app">
      <header className="top">
        <div className="brand">
          <h1>agent-hq</h1>
          {pending > 0 && <span className="badge">{pending} câu hỏi chờ</span>}
        </div>
        <div className="controls">
          <select value={project} onChange={(e) => setProject(e.target.value)}>
            <option value="">Mọi dự án</option>
            {projects.map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
          <input
            type="search"
            placeholder="Tìm T-12, tên, epic…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <label className="toggle">
            <input
              type="checkbox"
              checked={showClosed}
              onChange={(e) => setShowClosed(e.target.checked)}
            />
            Failed/Cancelled
          </label>
          <RefreshButton
            nextAt={nextAt}
            busy={refreshing}
            onClick={() => void refresh(true)}
          />
          <button onClick={() => setImporting(true)}>Import Notion</button>
          <button className="primary" onClick={() => setOpen("new")}>
            + Task
          </button>
          <button
            onClick={async () => {
              await api("/logout", "POST").catch(() => undefined);
              onLogout();
            }}
          >
            Thoát
          </button>
        </div>
      </header>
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
          defaultProject={project}
          onClose={() => setOpen(null)}
          onSaved={() => {
            setOpen(null);
            void refresh(true);
          }}
          notify={setToast}
        />
      )}
      {importing && (
        <ImportDialog
          projects={projects}
          defaultProject={project}
          onClose={() => setImporting(false)}
          onDone={(text) => {
            setImporting(false);
            setToast(text);
            void refresh(true);
          }}
        />
      )}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </div>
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
