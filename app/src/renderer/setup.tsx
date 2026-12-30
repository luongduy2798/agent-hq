import { type ComponentType, useCallback, useEffect, useState } from "react";
import type { AgentHQApi, AppState, BoardChoice, PtyTarget, SetupTask, ToolStatus, UpdateState } from "../shared/types";
import { loginLeft } from "../shared/types";
import { errorText, ProjectsPanel } from "./projects";
import logo from "./logo-mark.svg";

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
  systemd: "systemd (tác vụ nền)",
};
const isLogin = (name: string) => name.startsWith("login-");
const TASK_HINT: Record<SetupTask, string> = {
  install: "Đang cài. Máy hỏi mật khẩu thì gõ vào khung dưới, chữ gõ không hiện ra là bình thường.",
  "login-claude": "Đăng nhập trên trang vừa mở trong trình duyệt. Lỡ đóng trang thì bấm Mở lại trang đăng nhập.",
  "login-github": "Copy mã trong khung dưới, bấm Enter, rồi dán mã trên trang GitHub vừa mở. Lỡ đóng trang thì bấm Mở lại trang đăng nhập.",
};

/** Công cụ và tài khoản: kiểm tra, bấm nút thì chạy ngay trong terminal của app. */
export function ToolsPanel({
  api,
  Terminal,
  onReady,
  onChecked,
  recheck,
}: Props & {
  onReady?: (ready: boolean) => void;
  onChecked?: (tools: ToolStatus[]) => void;
  /** Đổi giá trị là kiểm tra lại ngay. */
  recheck?: unknown;
}) {
  const [tools, setTools] = useState<ToolStatus[] | null>(null);
  const [task, setTask] = useState<SetupTask | null>(null);
  const [turn, setTurn] = useState(0); // mỗi lần chạy là một terminal mới, terminal cũ bị đóng cùng lệnh của nó
  const [ended, setEnded] = useState(false);
  const check = useCallback(() => {
    void api.tools().then(setTools, () => setTools([]));
  }, [api]);
  // Kiểm tra lại mỗi 30 phút: app mở cả tuần vẫn biết đăng nhập sắp hết hạn
  useEffect(() => {
    check();
    const timer = window.setInterval(check, 30 * 60000);
    return () => window.clearInterval(timer);
  }, [check, recheck]);
  useEffect(() => {
    if (tools) onChecked?.(tools);
  }, [tools]);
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
    setTurn((n) => n + 1);
  };
  const close = () => {
    setTask(null);
    setEnded(false);
    check();
  };
  // Đăng nhập lại mà bỏ dở thì hạn vẫn là hạn cũ: chưa tính là xong
  const done = task === "install" ? !missing.length : !!task && !!login(task)?.ok && !loginLeft(login(task)?.expiresAt);
  const row = (name: SetupTask, label: string, need: boolean) => {
    const status = login(name);
    const left = status?.ok ? loginLeft(status.expiresAt) : undefined;
    return (
      <div className="check-row">
        <span className={left ? "tick soon" : status?.ok ? "tick ok" : "tick"}>{left ? "!" : status?.ok ? "✓" : "○"}</span>
        <b>{label}</b>
        <span className="muted">{status?.detail || (need ? "chưa đăng nhập" : "cài công cụ trước")}</span>
        {left && <span className="warn">đăng nhập {left}</span>}
        {(!status?.ok || left) && (
          <button disabled={!need || (!!task && !ended)} onClick={() => open(name)}>
            {left ? "Đăng nhập lại" : "Đăng nhập"}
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
          <p className="muted">{TASK_HINT[task]}</p>
          <Terminal
            key={turn}
            target={{ session: "setup", window: task }}
            onEnd={() => {
              setEnded(true);
              check();
            }}
          />
          <div className="inline">
            {!(ended && done) && (ended || isLogin(task)) && (
              <button className="primary" onClick={() => open(task)}>
                {isLogin(task) ? "Mở lại trang đăng nhập" : "Cài lại"}
              </button>
            )}
            <button onClick={close}>{ended ? "Đóng" : "Hủy"}</button>
          </div>
        </div>
      )}
    </>
  );
}

/** Hai lựa chọn board: chạy ngay trên máy này, hoặc nối tới server. Đang dùng server thì hỏi lại trước khi đổi; mã của server đã
 *  nối luôn được giữ, bấm Dùng lại là về. */
export function BoardChooser({ api, state, onDone }: { api: AgentHQApi; state: AppState; onDone: (s: AppState) => void }) {
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState("");
  const [manual, setManual] = useState(false);
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  /** Đang hỏi lại: "local" là sang board trên máy, còn lại là địa chỉ board sắp bị xóa mã. */
  const [asking, setAsking] = useState("");
  const onServer = state.board === "server";
  const current = state.config.AHQ_URL.replace(/\/+$/, "");
  const others = state.savedBoards.filter((url) => !onServer || url !== current);
  const command = `curl -fsSL ${RELEASE}/install-board.sh | sh`;
  const act = async (job: () => Promise<AppState>) => {
    setBusy(true);
    setError("");
    setAsking("");
    try {
      const next = await job();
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
  const choose = (choice: BoardChoice) => act(() => api.chooseBoard(choice));
  return (
    <>
      <div className="choices">
        <button
          className={state.board === "local" ? "choice on" : "choice"}
          disabled={busy}
          onClick={() => {
            if (onServer) setAsking("local");
            else if (state.board === "none") void choose({ kind: "local" });
          }}
        >
          <b>Trên máy này</b>
          <span>Bấm là chạy, không cần server. Chỉ mở được board trên máy này.</span>
          {state.board === "local" && <em>Đang dùng</em>}
        </button>
        <button className={onServer ? "choice on" : "choice"} disabled={busy} onClick={() => !onServer && setOpen(!open)}>
          <b>Trên server</b>
          <span>Mở board được từ điện thoại và máy khác. Cần một server Linux và một subdomain.</span>
          {onServer && <em>Đang dùng: {current}</em>}
        </button>
      </div>
      {asking === "local" && (
        <div className="notice ask">
          <p>
            Chuyển sang board trên máy? Đây là board riêng, task ở {current} không chuyển theo. Kết nối tới server được giữ, muốn quay lại
            chỉ cần bấm Dùng lại.
          </p>
          <div className="inline">
            <button onClick={() => choose({ kind: "local" })}>Chuyển sang board trên máy</button>
            <button className="primary" onClick={() => setAsking("")}>
              Giữ board server
            </button>
          </div>
        </div>
      )}
      {onServer && (
        <div className="check-row">
          <b>Server đang dùng</b>
          <span className="muted">{current}</span>
          <button disabled={busy} onClick={() => setOpen(!open)}>
            {open ? "Thôi" : "Đổi server"}
          </button>
        </div>
      )}
      {others.map((url) => (
        <div className="check-row" key={url}>
          <b>{asking === url ? "Xóa mã đã lưu?" : "Server đã lưu"}</b>
          <span className="muted">{asking === url ? `Muốn dùng lại ${url} phải nhập mã` : url}</span>
          {asking === url ? (
            <>
              <button disabled={busy} onClick={() => act(() => api.forgetBoard(url))}>
                Xóa mã
              </button>
              <button onClick={() => setAsking("")}>Giữ lại</button>
            </>
          ) : (
            <>
              <button className="primary" disabled={busy} onClick={() => choose({ kind: "saved", url })}>
                Dùng lại
              </button>
              <button disabled={busy} onClick={() => setAsking(url)}>
                Xóa
              </button>
            </>
          )}
        </div>
      ))}
      {busy && <p className="muted">Đang nối board…</p>}
      {error && <div className="notice bad">{error}</div>}
      {open && <p className="muted">Đã có board chạy trên server thì làm luôn bước 3.</p>}
      {open && (
        <ol className="steps">
          <li>Chọn một subdomain cho board, ví dụ board.tenmien.com, và trỏ về server như các web khác của bạn. Server cần có Docker.</li>
          <li>
            Mở cửa sổ lệnh trên server, dán lệnh này. Server đã có Nginx hay proxy khác thì board chạy sau proxy đó, chưa có thì lệnh tự cài
            HTTPS:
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
            {manual
              ? "Nhập địa chỉ mở board, và mã API là dòng API_TOKEN trong file .env của board trên server:"
              : "Dán mã kết nối mà lệnh ở bước 2 in ra (đã gồm địa chỉ và mã API của board):"}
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
                <input value={url} placeholder="https://board.tenmien.com" spellCheck={false} onChange={(e) => setUrl(e.target.value)} />
                <input type="password" value={token} placeholder="API_TOKEN của board" onChange={(e) => setToken(e.target.value)} />
                <button className="primary" disabled={busy || !url.trim() || !token.trim()} onClick={() => choose({ kind: "manual", url, token })}>
                  Nối board
                </button>
              </div>
            )}
            <button className="link" onClick={() => setManual(!manual)}>
              {manual ? "Có mã kết nối? Dán mã kết nối" : "Board không có mã kết nối? Nhập địa chỉ và mã API riêng"}
            </button>
          </li>
        </ol>
      )}
      {state.board !== "none" && open && (
        <p className="muted">Đổi board không chuyển task sang board mới. Board đang dùng chỉ được thay khi board mới nối được, và mã của nó vẫn được giữ.</p>
      )}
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
      {section(3, "Dự án", project, <ProjectsPanel api={api} state={state} setState={setState} />)}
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
