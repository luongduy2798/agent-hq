import { type ComponentType, useCallback, useEffect, useState } from "react";
import type { AgentHQApi, AppState, BoardChoice, PtyTarget, RepoInfo, SetupTask, ToolStatus, UpdateState } from "../shared/types";
import logo from "./logo-mark.svg";

const errorText = (e: unknown) =>
  (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "");
const RELEASE = "https://github.com/luongduy2798/agent-hq/releases/latest/download";

type TerminalView = ComponentType<{ target: PtyTarget; onEnd?: () => void }>;
interface Props {
  api: AgentHQApi;
  Terminal: TerminalView;
}

const TOOL_LABEL: Record<string, string> = {
  git: "Git",
  python3: "Python 3",
  curl: "curl",
  tmux: "tmux",
  jq: "jq",
  gh: "GitHub CLI",
  claude: "Claude Code",
};
const isLogin = (name: string) => name.startsWith("login-");

/** Công cụ và tài khoản: kiểm tra, bấm nút thì chạy ngay trong terminal của app. */
export function ToolsPanel({ api, Terminal, onReady }: Props & { onReady?: (ready: boolean) => void }) {
  const [tools, setTools] = useState<ToolStatus[] | null>(null);
  const [task, setTask] = useState<SetupTask | null>(null);
  const [ended, setEnded] = useState(false);
  const check = useCallback(() => {
    void api.tools().then(setTools, () => setTools([]));
  }, [api]);
  useEffect(check, [check]);
  const ready = !!tools?.length && tools.every((t) => t.ok);
  useEffect(() => onReady?.(ready), [ready]);
  if (!tools) return <p className="muted">Đang kiểm tra máy…</p>;
  if (!tools.length)
    return (
      <p className="warn">
        Không kiểm tra được máy. <button onClick={check}>Thử lại</button>
      </p>
    );
  const apps = tools.filter((t) => !isLogin(t.name));
  const missing = apps.filter((t) => !t.ok);
  const login = (name: string) => tools.find((t) => t.name === name);
  const open = (next: SetupTask) => {
    setEnded(false);
    setTask(next);
  };
  const row = (name: SetupTask, label: string, need: boolean) => {
    const status = login(name);
    return (
      <div className="check-row">
        <span className={status?.ok ? "tick ok" : "tick"}>{status?.ok ? "✓" : "○"}</span>
        <b>{label}</b>
        <span className="muted">{status?.detail || (need ? "chưa đăng nhập" : "cài công cụ trước")}</span>
        {!status?.ok && (
          <button disabled={!need || (!!task && !ended)} onClick={() => open(name)}>
            Đăng nhập
          </button>
        )}
      </div>
    );
  };
  return (
    <>
      <div className="check-row">
        <span className={missing.length ? "tick" : "tick ok"}>{missing.length ? "○" : "✓"}</span>
        <b>Công cụ</b>
        <span className="muted">
          {missing.length ? `Còn thiếu ${missing.map((t) => TOOL_LABEL[t.name] ?? t.name).join(", ")}` : "đã đủ"}
        </span>
        {missing.length > 0 && (
          <button className="primary" disabled={!!task && !ended} onClick={() => open("install")}>
            Cài
          </button>
        )}
      </div>
      {row("login-claude", "Tài khoản Claude", !missing.some((t) => t.name === "claude"))}
      {row("login-github", "Tài khoản GitHub", !missing.some((t) => t.name === "gh" || t.name === "git"))}
      {task && (
        <div className="setup-terminal">
          <Terminal
            key={task}
            target={{ session: "setup", window: task }}
            onEnd={() => {
              setEnded(true);
              check();
            }}
          />
          {ended && (
            <div className="inline">
              <button onClick={() => setTask(null)}>Đóng</button>
              {tools.some((t) => !t.ok) && <button onClick={check}>Kiểm tra lại</button>}
            </div>
          )}
        </div>
      )}
    </>
  );
}

/** Hai lựa chọn board: chạy ngay trên máy này, hoặc nối tới server. */
export function BoardChooser({ api, state, onDone }: { api: AgentHQApi; state: AppState; onDone: (s: AppState) => void }) {
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState("");
  const [manual, setManual] = useState(false);
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const command = `curl -fsSL ${RELEASE}/install-board.sh | sh`;
  const choose = async (choice: BoardChoice) => {
    setBusy(true);
    setError("");
    try {
      const next = await api.chooseBoard(choice);
      setCode("");
      setToken("");
      setOpen(false);
      onDone(next);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className="choices">
        <button className={state.board === "local" ? "choice on" : "choice"} disabled={busy} onClick={() => choose({ kind: "local" })}>
          <b>Trên máy này</b>
          <span>Bấm là chạy, không cần server. Chỉ mở được board trên máy này.</span>
          {state.board === "local" && <em>Đang dùng</em>}
        </button>
        <button className={state.board === "server" ? "choice on" : "choice"} disabled={busy} onClick={() => setOpen(!open)}>
          <b>Trên server</b>
          <span>Mở board được từ điện thoại và máy khác. Cần một server Linux và một tên miền.</span>
          {state.board === "server" && <em>Đang dùng: {state.config.AHQ_URL}</em>}
        </button>
      </div>
      {busy && <p className="muted">Đang nối board…</p>}
      {error && <div className="notice bad">{error}</div>}
      {open && (
        <ol className="steps">
          <li>Chuẩn bị server Linux có Docker, và trỏ một tên miền (ví dụ board.example.com) về địa chỉ IP của server.</li>
          <li>
            Mở cửa sổ lệnh trên server, dán lệnh này. Lệnh hỏi tên miền, mật khẩu và tự cài HTTPS:
            <div className="command">
              <code>{command}</code>
              <button
                onClick={() => {
                  void navigator.clipboard.writeText(command);
                  setCopied(true);
                }}
              >
                {copied ? "Đã copy" : "Copy"}
              </button>
            </div>
          </li>
          <li>
            Lệnh chạy xong in ra mã kết nối. Dán mã đó vào đây:
            {!manual && (
              <div className="inline">
                <input type="password" value={code} placeholder="ahq1.…" spellCheck={false} onChange={(e) => setCode(e.target.value)} />
                <button className="primary" disabled={busy || !code.trim()} onClick={() => choose({ kind: "code", code })}>
                  Nối board
                </button>
              </div>
            )}
            {manual && (
              <div className="inline">
                <input value={url} placeholder="https://board.example.com" spellCheck={false} onChange={(e) => setUrl(e.target.value)} />
                <input type="password" value={token} placeholder="API_TOKEN của board" onChange={(e) => setToken(e.target.value)} />
                <button className="primary" disabled={busy || !url.trim() || !token.trim()} onClick={() => choose({ kind: "manual", url, token })}>
                  Nối board
                </button>
              </div>
            )}
            <button className="link" onClick={() => setManual(!manual)}>
              {manual ? "Dùng mã kết nối" : "Nhập địa chỉ và mã API riêng"}
            </button>
          </li>
        </ol>
      )}
      {state.board !== "none" && open && (
        <p className="muted">Đổi board không chuyển task sang board mới. Dữ liệu board cũ vẫn được giữ.</p>
      )}
    </>
  );
}

function ProjectStep({ api, state, setState }: { api: AgentHQApi; state: AppState; setState: (s: AppState) => void }) {
  const [repo, setRepo] = useState<RepoInfo | null>(null);
  const [test, setTest] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pick = async () => {
    const path = await api.pickRepo();
    if (!path) return;
    setError("");
    setRepo(await api.repoInfo(path));
  };
  const save = async () => {
    if (!repo) return;
    setBusy(true);
    setError("");
    try {
      setState(await api.saveProjects([...state.projects, { name: repo.name, path: repo.path, branch: repo.branch, test }]));
      setRepo(null);
      setTest("");
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <p className="muted">Mỗi dự án là một repo git đã có trên GitHub, đã tải về máy. Mỗi dự án có một planner riêng.</p>
      {state.projects.map((p) => (
        <div className="check-row" key={p.name}>
          <span className="tick ok">✓</span>
          <b>{p.name}</b>
          <span className="muted">{p.path}</span>
        </div>
      ))}
      {repo?.problem && (
        <div className="notice bad">
          {repo.path}: {repo.problem}
        </div>
      )}
      {repo && !repo.problem && (
        <div className="form">
          <label>
            <span>Tên dự án</span>
            <input value={repo.name} onChange={(e) => setRepo({ ...repo, name: e.target.value })} />
          </label>
          <label>
            <span>Nhánh chính</span>
            <input value={repo.branch} onChange={(e) => setRepo({ ...repo, branch: e.target.value })} />
          </label>
          <label>
            <span>Lệnh kiểm tra code (bỏ trống được)</span>
            <input value={test} placeholder="npm test" onChange={(e) => setTest(e.target.value)} />
          </label>
        </div>
      )}
      {error && <div className="notice bad">{error}</div>}
      <div className="inline">
        <button onClick={pick}>{repo ? "Chọn thư mục khác" : "Chọn thư mục dự án…"}</button>
        {repo && !repo.problem && (
          <button className="primary" disabled={busy || !repo.name || !repo.branch} onClick={save}>
            {busy ? "Đang lưu…" : `Thêm ${repo.name || "dự án"}`}
          </button>
        )}
      </div>
    </>
  );
}

/** Màn cài lần đầu: ba bước rồi bật hệ thống. Bước nào xong thì bước sau tự mở. */
export function Welcome({ api, Terminal, state, setState }: Props & { state: AppState; setState: (s: AppState) => void }) {
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");
  const [step, setStep] = useState<number | null>(null);
  const board = state.board !== "none";
  const project = state.projects.length > 0;
  const next = !ready ? 1 : !board ? 2 : 3;
  const current = step ?? next;
  useEffect(() => setStep(null), [next]);
  const start = async () => {
    setBusy(true);
    setFailed("");
    const result = await api.run("install").catch((e) => ({ code: 1, output: errorText(e) }));
    setBusy(false);
    if (result.code === 0) setState(await api.finishSetup());
    else setFailed(result.output);
  };
  const section = (n: number, title: string, done: boolean, body: React.ReactNode) => (
    <section className={`panel setup-step${current === n ? " open" : ""}`}>
      <button className="setup-head" aria-expanded={current === n} onClick={() => setStep(n)}>
        <span className={done ? "tick ok" : "tick"}>{done ? "✓" : n}</span>
        <b>{title}</b>
      </button>
      {/* Bước đang chạy terminal vẫn phải nằm trong cây khi thu gọn */}
      <div hidden={current !== n}>{body}</div>
    </section>
  );
  return (
    <div className="welcome scroll">
      <div className="drag welcome-bar" />
      <header>
        <img src={logo} alt="" />
        <div>
          <h1>Cài Agent HQ</h1>
          <p className="muted">Ba bước, khoảng 10 phút nếu máy chưa có gì. Tài khoản Claude và GitHub là của bạn.</p>
        </div>
      </header>
      {section(1, "Công cụ và tài khoản", ready, <ToolsPanel api={api} Terminal={Terminal} onReady={setReady} />)}
      {section(2, "Board", board, <BoardChooser api={api} state={state} onDone={setState} />)}
      {section(3, "Dự án", project, <ProjectStep api={api} state={state} setState={setState} />)}
      {failed && <pre className="output">{failed}</pre>}
      <div className="inline welcome-end">
        <button className="primary big" disabled={busy || !ready || !board || !project} onClick={start}>
          {busy ? "Đang bật…" : "Bật Agent HQ"}
        </button>
        <button disabled={busy} onClick={async () => setState(await api.finishSetup())}>
          Để sau
        </button>
        <span className="muted">Bật xong, vào tab Planner và nhắn việc cần làm. Claude hỏi tin tưởng thư mục thì chọn Yes.</span>
      </div>
    </div>
  );
}

/** Thanh báo có bản mới. */
export function UpdateBar({ api }: { api: AgentHQApi }) {
  const [state, setState] = useState<UpdateState | null>(null);
  useEffect(() => {
    void api.update().then(setState, () => {});
    return api.onUpdate(setState);
  }, [api]);
  if (!state?.latest) return null;
  return (
    <div className="update">
      {state.error ? <span className="warn">{state.error}</span> : <span>Có bản {state.latest}</span>}
      <button className="primary" disabled={state.phase === "installing"} onClick={() => api.installUpdate().then(setState)}>
        {state.phase === "installing" ? "Đang tải…" : state.error ? "Thử lại" : "Cập nhật"}
      </button>
    </div>
  );
}
