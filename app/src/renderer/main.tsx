import { FitAddon } from "@xterm/addon-fit";
import { Terminal as XTerm } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  type Action,
  type AgentHQApi,
  type AppState,
  type BoardSummary,
  CONFIG_FIELDS,
  type Project,
  type PtyTarget,
  type SystemStatus,
  type WorkerLog,
} from "../shared/types";
import "./style.css";

declare global {
  interface Window {
    agentHQ: AgentHQApi;
  }
}
const api = window.agentHQ;
const message = (error: unknown) =>
  String((error as Error)?.message ?? error).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");

type Tab = "board" | "planner" | "workers" | "system" | "settings";
const TABS: { id: Tab; label: string; icon: string }[] = [
  { id: "board", label: "Board", icon: "▦" },
  { id: "planner", label: "Planner", icon: "✎" },
  { id: "workers", label: "Workers", icon: "⚙" },
  { id: "system", label: "Hệ thống", icon: "◉" },
  { id: "settings", label: "Cài đặt", icon: "☰" },
];

function useInterval(fn: () => void, ms: number) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    ref.current();
    const id = setInterval(() => ref.current(), ms);
    return () => clearInterval(id);
  }, [ms]);
}

// ---------- App ----------
function App() {
  const [tab, setTab] = useState<Tab>("board");
  const [state, setState] = useState<AppState | null>(null);
  const [summary, setSummary] = useState<BoardSummary | null>(null);

  useEffect(() => {
    api.getState().then(setState);
    api.boardSummary().then((s) => s && setSummary(s));
    const offSummary = api.onSummary(setSummary);
    const offNav = api.onNavigate((t) => setTab(t as Tab));
    return () => {
      offSummary();
      offNav();
    };
  }, []);

  useEffect(() => {
    if (state && (!state.hqValid || !state.config.AHQ_URL || !state.config.AHQ_TOKEN)) setTab("settings");
  }, [state?.hqValid]);

  useEffect(() => {
    if (tab !== "board") api.boardBounds(null);
  }, [tab]);

  if (!state) return <div className="loading">Đang tải…</div>;
  const badge = (id: Tab) =>
    id === "board" && summary?.needs.length ? (
      <span className="badge">{summary.needs.length}</span>
    ) : id === "workers" && summary?.running ? (
      <span className="badge soft">{summary.running}</span>
    ) : null;

  return (
    <div className="app">
      <nav className="sidebar">
        <div className="brand">Agent HQ</div>
        {TABS.map((t) => (
          <button key={t.id} className={tab === t.id ? "nav active" : "nav"} onClick={() => setTab(t.id)}>
            <span className="icon">{t.icon}</span>
            {t.label}
            {badge(t.id)}
          </button>
        ))}
        <div className="spacer" />
        <SummaryBox summary={summary} onOpen={() => setTab("board")} />
      </nav>
      <main className="content">
        {tab === "board" && <BoardTab state={state} />}
        {tab === "planner" && <PlannerTab onSystem={() => setTab("system")} />}
        {tab === "workers" && <WorkersTab />}
        {tab === "system" && <SystemTab />}
        {tab === "settings" && <SettingsTab state={state} setState={setState} />}
      </main>
    </div>
  );
}

function SummaryBox({ summary, onOpen }: { summary: BoardSummary | null; onOpen: () => void }) {
  if (!summary) return null;
  if (!summary.ok) return <div className="summary bad">Board: {summary.error}</div>;
  return (
    <div className="summary">
      <div>{summary.running} đang chạy</div>
      <div>{summary.review} chờ review</div>
      {summary.failed.length > 0 && <div className="warn">{summary.failed.length} lỗi</div>}
      {summary.needs.map((t) => (
        <button key={t.key} className="question" onClick={onOpen} title={t.question}>
          <b>{t.key}</b> {t.name}
        </button>
      ))}
    </div>
  );
}

// ---------- Board ----------
function BoardTab({ state }: { state: AppState }) {
  const area = useRef<HTMLDivElement>(null);
  const ready = !!(state.config.AHQ_URL && state.config.AHQ_TOKEN);
  useLayoutEffect(() => {
    const el = area.current;
    if (!el || !state.config.AHQ_URL) return;
    const send = () => {
      const r = el.getBoundingClientRect();
      api.boardBounds({ x: r.left, y: r.top, width: r.width, height: r.height });
    };
    send();
    const observer = new ResizeObserver(send);
    observer.observe(el);
    window.addEventListener("resize", send);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", send);
      api.boardBounds(null);
    };
  }, [state.config.AHQ_URL]);

  return (
    <div className="board">
      <header className="toolbar drag">
        <h1>Board</h1>
        <span className="muted">{state.config.AHQ_URL}</span>
        <div className="grow" />
        <button onClick={() => api.boardReload()}>Tải lại</button>
        <button onClick={() => api.boardOpenExternal()}>Mở trong trình duyệt</button>
      </header>
      {state.config.AHQ_URL ? (
        <div className="board-area" ref={area} />
      ) : (
        <div className="empty">Chưa đặt Board URL. Vào Cài đặt để nhập AHQ_URL và AHQ_TOKEN.</div>
      )}
      {!ready && state.config.AHQ_URL && <div className="hint">Thiếu AHQ_TOKEN: thông báo và tray sẽ không chạy.</div>}
    </div>
  );
}

// ---------- Terminal ----------
function Terminal({ target }: { target: PtyTarget }) {
  const box = useRef<HTMLDivElement>(null);
  const [error, setError] = useState("");
  const [ended, setEnded] = useState(false);
  const [generation, setGeneration] = useState(0);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    setError("");
    setEnded(false);
    const term = new XTerm({
      fontFamily: "Menlo, 'SF Mono', monospace",
      fontSize: 12.5,
      cursorBlink: true,
      allowProposedApi: false,
      scrollback: 5000,
      theme: { background: "#0b0c0e", foreground: "#d8dadf", cursor: "#7aa2ff", selectionBackground: "#2c3a5c" },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    fit.fit();
    let id: string | null = null;
    let disposed = false;
    const offData = api.onPtyData((pid, data) => pid === id && term.write(data));
    const offExit = api.onPtyExit((pid) => {
      if (pid === id) setEnded(true);
    });
    api
      .ptyOpen(target, term.cols, term.rows)
      .then((pid) => {
        if (disposed) return api.ptyKill(pid);
        id = pid;
        term.focus();
      })
      .catch((e) => setError(message(e)));
    const input = term.onData((data) => id && api.ptyWrite(id, data));
    const observer = new ResizeObserver(() => {
      try {
        fit.fit();
        if (id) api.ptyResize(id, term.cols, term.rows);
      } catch {
        /* hidden */
      }
    });
    observer.observe(el);
    return () => {
      disposed = true;
      observer.disconnect();
      input.dispose();
      offData();
      offExit();
      if (id) api.ptyKill(id);
      term.dispose();
    };
  }, [target.session, target.window, generation]);

  return (
    <div className="terminal-wrap">
      <div className="terminal" ref={box} />
      {(error || ended) && (
        <div className="terminal-overlay">
          <p>{error || "Phiên terminal đã đóng."}</p>
          <button onClick={() => setGeneration((g) => g + 1)}>Kết nối lại</button>
        </div>
      )}
    </div>
  );
}

// ---------- Planner ----------
function PlannerTab({ onSystem }: { onSystem: () => void }) {
  const [windows, setWindows] = useState<string[] | null>(null);
  const [current, setCurrent] = useState("");
  useEffect(() => {
    api.status().then((s) => {
      setWindows(s.plannerWindows);
      setCurrent((c) => (c && s.plannerWindows.includes(c) ? c : s.plannerWindows[0] ?? ""));
    });
  }, []);
  return (
    <div className="page full">
      <header className="toolbar drag">
        <h1>Planner</h1>
        <div className="tabs">
          {(windows ?? []).map((w) => (
            <button key={w} className={w === current ? "tab active" : "tab"} onClick={() => setCurrent(w)}>
              {w}
            </button>
          ))}
        </div>
      </header>
      {windows === null ? (
        <div className="empty">Đang tải…</div>
      ) : windows.length === 0 ? (
        <div className="empty">
          Planner chưa chạy. <button onClick={onSystem}>Mở Hệ thống để Start</button>
        </div>
      ) : (
        <Terminal key={current} target={{ session: "planner", window: current }} />
      )}
    </div>
  );
}

// ---------- Workers ----------
function WorkersTab() {
  const [logs, setLogs] = useState<WorkerLog[]>([]);
  const [selected, setSelected] = useState("");
  const [mode, setMode] = useState<"log" | "terminal">("log");
  const [text, setText] = useState("");
  const pre = useRef<HTMLPreElement>(null);

  useInterval(() => {
    api.workerLogs().then((l) => {
      setLogs(l);
      setSelected((s) => s || l[0]?.key || "");
    });
  }, 5000);

  const current = logs.find((l) => l.key === selected);
  useInterval(() => {
    if (!selected || mode !== "log") return;
    api.readLog(selected).then((t) => {
      const el = pre.current;
      const atBottom = !el || el.scrollHeight - el.scrollTop - el.clientHeight < 40;
      setText(t);
      if (atBottom) requestAnimationFrame(() => el && (el.scrollTop = el.scrollHeight));
    });
  }, 3000);
  useEffect(() => {
    if (selected && mode === "log") api.readLog(selected).then(setText);
    if (mode === "terminal" && !current?.running) setMode("log");
  }, [selected]);

  return (
    <div className="page split">
      <aside className="list">
        <header className="toolbar drag">
          <h1>Workers</h1>
        </header>
        {logs.length === 0 && <div className="empty small">Chưa có worker nào chạy.</div>}
        {logs.map((l) => (
          <button key={l.key} className={l.key === selected ? "row active" : "row"} onClick={() => setSelected(l.key)}>
            <span className={l.running ? "dot on" : "dot"} />
            <b>{l.key}</b>
            <span className="muted">{new Date(l.modified).toLocaleString("vi-VN")}</span>
          </button>
        ))}
      </aside>
      <section className="detail">
        {selected ? (
          <>
            <header className="toolbar drag">
              <h2>{selected}</h2>
              <span className="muted">{current?.running ? "đang chạy" : "đã dừng"}</span>
              <div className="grow" />
              <div className="tabs">
                <button className={mode === "log" ? "tab active" : "tab"} onClick={() => setMode("log")}>
                  Log
                </button>
                <button
                  className={mode === "terminal" ? "tab active" : "tab"}
                  disabled={!current?.running}
                  onClick={() => setMode("terminal")}
                >
                  Terminal
                </button>
              </div>
            </header>
            {mode === "terminal" && current?.running ? (
              <Terminal key={selected} target={{ session: "workers", window: selected }} />
            ) : (
              <pre className="log" ref={pre}>
                {text || "(log trống)"}
              </pre>
            )}
          </>
        ) : (
          <div className="empty">Chọn một worker.</div>
        )}
      </section>
    </div>
  );
}

// ---------- System ----------
const ACTIONS: { id: Action; label: string; note: string }[] = [
  { id: "start", label: "Start", note: "Mở tmux planner/workers" },
  { id: "dispatch", label: "Chạy dispatcher", note: "Giao task Ready ngay" },
  { id: "install", label: "Cài lại (install.sh)", note: "Kiểm tra công cụ, launchd, skills" },
  { id: "stop", label: "Stop", note: "Dừng launchd và tmux" },
];

function SystemTab() {
  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [busy, setBusy] = useState<Action | null>(null);
  const [output, setOutput] = useState("");
  const refresh = useCallback(() => api.status().then(setStatus), []);
  useInterval(refresh, 5000);

  const runAction = async (action: Action) => {
    if (action === "stop" && !confirm("Dừng dispatcher và đóng các phiên tmux (worker đang chạy sẽ dừng)?")) return;
    setBusy(action);
    setOutput(`$ ${action}…`);
    try {
      const result = await api.run(action);
      setOutput(`${result.output || "(không có output)"}\n\n[exit ${result.code}]`);
    } catch (e) {
      setOutput(message(e));
    } finally {
      setBusy(null);
      refresh();
    }
  };

  return (
    <div className="page scroll">
      <header className="toolbar drag">
        <h1>Hệ thống</h1>
      </header>
      <div className="cards">
        {(status?.services ?? []).map((s) => (
          <div key={s.name} className={s.ok ? "card ok" : "card bad"}>
            <div className="card-title">
              <span className={s.ok ? "dot on" : "dot off"} />
              {s.name}
            </div>
            <div className="muted">{s.detail}</div>
          </div>
        ))}
      </div>
      <div className="actions">
        {ACTIONS.map((a) => (
          <button key={a.id} disabled={!!busy} onClick={() => runAction(a.id)} title={a.note} className={a.id === "stop" ? "danger" : ""}>
            {busy === a.id ? "Đang chạy…" : a.label}
          </button>
        ))}
      </div>
      {output && <pre className="output">{output}</pre>}
      <h2>agent-hq.log</h2>
      <pre className="output tall">{status?.log || "(trống)"}</pre>
    </div>
  );
}

// ---------- Settings ----------
function SettingsTab({ state, setState }: { state: AppState; setState: (s: AppState) => void }) {
  const [config, setConfig] = useState(state.config);
  const [projects, setProjects] = useState<Project[]>(state.projects);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setConfig(state.config);
    setProjects(state.projects);
  }, [state]);

  const act = async (fn: () => Promise<AppState | void>, done: string) => {
    setBusy(true);
    setNotice(null);
    try {
      const next = await fn();
      if (next) setState(next);
      setNotice({ ok: true, text: done });
    } catch (e) {
      setNotice({ ok: false, text: message(e) });
    } finally {
      setBusy(false);
    }
  };
  const editProject = (i: number, patch: Partial<Project>) =>
    setProjects((ps) => ps.map((p, j) => (j === i ? { ...p, ...patch } : p)));

  return (
    <div className="page scroll">
      <header className="toolbar drag">
        <h1>Cài đặt</h1>
      </header>
      {notice && <div className={notice.ok ? "notice ok" : "notice bad"}>{notice.text}</div>}

      <section className="panel">
        <h2>Thư mục agent-hq</h2>
        <div className="inline">
          <code>{state.hqDir}</code>
          {!state.hqValid && <span className="warn">không tìm thấy bin/ahq</span>}
          <button disabled={busy} onClick={() => act(() => api.chooseHqDir(), "Đã đổi thư mục")}>
            Chọn…
          </button>
        </div>
      </section>

      {state.hqValid && (
        <>
          <section className="panel">
            <h2>config.env</h2>
            {!state.configExists && <p className="muted">Chưa có config.env; lưu sẽ tạo từ config.example.env.</p>}
            <div className="form">
              {CONFIG_FIELDS.map((f) => (
                <label key={f.key}>
                  <span>
                    {f.label} <code>{f.key}</code>
                  </span>
                  <input
                    type={f.secret ? "password" : "text"}
                    value={config[f.key] ?? ""}
                    placeholder={f.secret ? "dán giá trị mới để đổi" : ""}
                    onFocus={(e) => f.secret && config[f.key] === "•••" && e.target.select()}
                    onChange={(e) => setConfig({ ...config, [f.key]: e.target.value })}
                    spellCheck={false}
                  />
                </label>
              ))}
            </div>
            <button className="primary" disabled={busy} onClick={() => act(() => api.saveConfig(config), "Đã lưu config.env")}>
              Lưu cấu hình
            </button>
          </section>

          <section className="panel">
            <h2>Dự án (projects.conf)</h2>
            <table className="projects">
              <thead>
                <tr>
                  <th>Tên</th>
                  <th>Repo</th>
                  <th>Nhánh chính</th>
                  <th>Lệnh test</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {projects.map((p, i) => (
                  <tr key={i}>
                    <td>
                      <input value={p.name} onChange={(e) => editProject(i, { name: e.target.value })} />
                    </td>
                    <td className="repo">
                      <input value={p.path} onChange={(e) => editProject(i, { path: e.target.value })} />
                      <button
                        onClick={async () => {
                          const dir = await api.pickRepo();
                          if (dir)
                            editProject(i, {
                              path: dir,
                              name: p.name || dir.split("/").pop() || "",
                            });
                        }}
                      >
                        …
                      </button>
                    </td>
                    <td>
                      <input value={p.branch} onChange={(e) => editProject(i, { branch: e.target.value })} />
                    </td>
                    <td>
                      <input value={p.test} placeholder="npm test" onChange={(e) => editProject(i, { test: e.target.value })} />
                    </td>
                    <td>
                      <button className="danger" onClick={() => setProjects(projects.filter((_, j) => j !== i))}>
                        Xóa
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="inline">
              <button onClick={() => setProjects([...projects, { name: "", path: "", branch: "main", test: "" }])}>
                + Thêm dự án
              </button>
              <button
                className="primary"
                disabled={busy}
                onClick={() => act(() => api.saveProjects(projects), "Đã lưu projects.conf và đồng bộ lên board")}
              >
                Lưu dự án
              </button>
            </div>
            <p className="muted">Sau khi thêm dự án, vào Hệ thống bấm Start để mở cửa sổ planner cho dự án đó.</p>
          </section>
        </>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
