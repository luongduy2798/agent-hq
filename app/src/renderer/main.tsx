import { FitAddon } from "@xterm/addon-fit";
import { Terminal as XTerm } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { Component, Fragment, type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  type Action,
  type AgentHQApi,
  type AppState,
  type BoardSummary,
  type ClaudeUsage,
  CONFIG_FIELDS,
  type DispatcherInfo,
  type EpicDiff,
  type EpicInfo,
  type Group,
  type Project,
  type PtyTarget,
  activeGroups,
  groupErrors,
  plannerNames,
  type SystemStatus,
  type WorkerLog,
} from "../shared/types";
import {
  actualModel,
  isCodex,
  type MachineModels,
  modelLabel,
  modelOptions,
  NO_MODELS,
} from "../shared/models";
import "@fontsource/ibm-plex-sans/400.css";
import "@fontsource/ibm-plex-sans/500.css";
import "@fontsource/ibm-plex-sans/600.css";
import "@fontsource/ibm-plex-sans/700.css";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/500.css";
import "./style.css";
import logo from "./logo-mark.svg";
import { DiscordPanel } from "./discord";
import { BoardChooser, ToolsPanel, UpdateBar, Welcome } from "./setup";

declare global {
  interface Window {
    agentHQ: AgentHQApi;
  }
}
const api = window.agentHQ;
const message = (error: unknown) =>
  String((error as Error)?.message ?? error).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");

type Tab = "board" | "epics" | "planner" | "workers" | "system" | "settings";
const ICON_PATHS: Record<string, string> = {
  board: '<rect x="2" y="2" width="5" height="12" rx="1.2"/><rect x="9" y="2" width="5" height="7" rx="1.2"/>',
  epics: '<circle cx="4" cy="3.5" r="1.6"/><circle cx="4" cy="12.5" r="1.6"/><circle cx="12" cy="6" r="1.6"/><path d="M4 5.1v5.8M12 7.6c0 3-8 1.4-8 3.4"/>',
  planner: '<path d="M3 13l1-3.5 7-7 2.5 2.5-7 7z"/>',
  workers: '<rect x="4" y="4" width="8" height="8" rx="1.5"/><path d="M6 1.5V4M10 1.5V4M6 12v2.5M10 12v2.5M1.5 6H4M1.5 10H4M12 6h2.5M12 10h2.5"/>',
  system: '<path d="M1.5 8h3l2-5 3 10 2-5h3"/>',
  settings: '<circle cx="8" cy="8" r="2.2"/><path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4"/>',
  cloud: '<path d="M4.5 12.5a3 3 0 0 1-.3-6A4 4 0 0 1 12 6.5a3 3 0 0 1-.5 6z"/>',
  clock: '<circle cx="8" cy="8" r="6"/><path d="M8 4.5V8l2.5 1.5"/>',
  lock: '<rect x="3.5" y="7" width="9" height="6.5" rx="1.5"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/>',
  bell: '<path d="M4 11V7a4 4 0 0 1 8 0v4l1 1.5H3zM6.5 14h3"/>',
};
function Icon({ name, size = 17 }: { name: string; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: ICON_PATHS[name] ?? ICON_PATHS.system }}
    />
  );
}
/** Icon theo tên dịch vụ ở tab Hệ thống. */
function serviceIcon(name: string): string {
  const n = name.toLowerCase();
  if (n.includes("board")) return "cloud";
  if (n.includes("dispatch") || n.includes("launchd")) return "clock";
  if (n.includes("planner")) return "planner";
  if (n.includes("worker")) return "workers";
  if (n.includes("telegram")) return "bell";
  if (n.includes("quyền") || n.includes("tcc")) return "lock";
  return "system";
}

const TABS: { id: Tab; label: string; icon: string }[] = [
  { id: "board", label: "Board", icon: "▦" },
  { id: "epics", label: "Epic", icon: "⑂" },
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
  // Danh sách epic cho ô tóm tắt (epic chưa merge); dùng chung bản lưu với tab Epic
  const [epics, setEpics] = useState<EpicInfo[] | null>(epicsCache);
  useInterval(() => {
    api
      .epics()
      .then((list) => {
        epicsCache = list;
        setEpics(list);
      })
      .catch(() => {});
  }, 60000);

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
    if (state?.setupDone && state.board === "none") setTab("settings");
  }, [state?.setupDone]);

  useEffect(() => {
    if (tab !== "board") api.boardBounds(null);
  }, [tab]);

  if (!state) return <div className="loading">Đang tải…</div>;
  if (!state.setupDone) return <Welcome api={api} Terminal={Terminal} state={state} setState={setState} />;
  const badge = (id: Tab) =>
    id === "board" && summary?.needs.length ? (
      <span className="badge">{summary.needs.length}</span>
    ) : id === "workers" && summary?.running ? (
      <span className="badge soft">{summary.running}</span>
    ) : null;

  return (
    <div className="app">
      <nav className="sidebar">
        <div className="brand" title="Agent HQ">
          <img src={logo} alt="" />
          <span>
            Agent
            <br />
            <em>Headquarters</em>
          </span>
        </div>
        {TABS.map((t) => (
          <button key={t.id} className={tab === t.id ? "nav active" : "nav"} onClick={() => setTab(t.id)}>
            <span className="icon"><Icon name={t.id} /></span>
            {t.label}
            {badge(t.id)}
          </button>
        ))}
        <div className="spacer" />
        <UpdateBar api={api} />
        <SummaryBox
          summary={summary}
          epics={epics}
          groups={activeGroups(state.groups, state.projects.map((p) => p.name))}
          onOpen={() => setTab("board")} onEpics={() => setTab("epics")} />
      </nav>
      <main className="content">
        {tab === "board" && <BoardTab state={state} />}
        {tab === "epics" && <EpicsTab state={state} />}
        {tab === "planner" && <PlannerTab state={state} />}
        {tab === "workers" && <WorkersTab state={state} />}
        {tab === "system" && <SystemTab />}
        {/* Luôn giữ Cài đặt trong cây, chỉ ẩn: chuyển tab không làm mất phần đang nhập chưa lưu */}
        <div className="keep-tab" hidden={tab !== "settings"}>
          <SettingsTab state={state} setState={setState} />
        </div>
      </main>
    </div>
  );
}

const TRIGGER_LABEL: Record<string, string> = {
  schedule: "theo lịch",
  kick: "task đổi trạng thái",
  app: "bấm trong app",
  manual: "chạy tay",
};

/** Đếm ngược tới lượt dispatcher theo lịch, kèm nút chạy ngay (task kéo trên web chạy luôn). */
function DispatcherControl({ onRan }: { onRan?: () => void }) {
  const [info, setInfo] = useState<DispatcherInfo | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const load = useCallback(() => {
    api.dispatcher().then(setInfo).catch(() => undefined);
  }, []);
  useInterval(load, 3000);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const runNow = async () => {
    setBusy(true);
    setError("");
    try {
      const result = await api.run("dispatch");
      if (result.code !== 0) setError(result.output.split("\n").slice(-2).join(" ") || `exit ${result.code}`);
      else {
        api.boardReload(); // để thấy ngay task vừa được nhận
        onRan?.();
      }
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
      load();
    }
  };

  let text = "chưa có dữ liệu";
  let tone = "";
  if (info?.paused) {
    text = "đã tạm dừng";
    tone = "warn";
  } else if (busy || info?.running) {
    text = "đang chạy…";
    tone = "run";
  } else if (info?.lastScheduled) {
    const left = (info.lastScheduled + info.interval) * 1000 - now;
    if (-left > info.interval * 1000 + 60000) {
      text = `trễ ${Math.round(-left / 60000)} phút`;
      tone = "warn";
    } else if (left <= 0) text = "sắp chạy";
    else {
      const sec = Math.ceil(left / 1000);
      text = `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
    }
  }
  const last = info?.at
    ? `Lượt gần nhất ${new Date(info.at * 1000).toLocaleTimeString("vi-VN", { hour12: false })} (${TRIGGER_LABEL[info.trigger] ?? info.trigger}).`
    : "";
  const title = info?.paused
    ? "Hệ thống đang tạm dừng: bấm Start ở tab Hệ thống để chạy lại."
    : `Dispatcher nhận task Ready/Resume theo lịch mỗi ${info?.interval ?? 120} giây. ${last}`;
  const frac = info?.lastScheduled && !info.paused ? Math.max(0, Math.min(1, ((info.lastScheduled + info.interval) * 1000 - now) / (info.interval * 1000))) : 0;
  return (
    <div className="dispatcher-control" title={title}>
      <svg className="dispatcher-ring" width="64" height="64" viewBox="0 0 64 64" aria-hidden="true">
        <circle cx="32" cy="32" r="27" fill="none" stroke="var(--line)" strokeWidth="5" />
        <circle
          cx="32"
          cy="32"
          r="27"
          fill="none"
          stroke="#d97757"
          strokeWidth="5"
          strokeLinecap="round"
          strokeDasharray={170}
          strokeDashoffset={170 * (1 - frac)}
          transform="rotate(-90 32 32)"
        />
      </svg>
      <span className="muted">Dispatcher</span>
      <span className={`dispatcher-count ${tone}`}>{text}</span>
      <button disabled={busy || !!info?.running || !!info?.paused} onClick={runNow}>
        Chạy dispatcher ngay
      </button>
      {error && <span className="warn small">{error}</span>}
    </div>
  );
}

const hhmm = (sec: number) => new Date(sec * 1000).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" });
const sameDay = (sec: number) => new Date(sec * 1000).toDateString() === new Date().toDateString();
const dayMonthHhmm = (sec: number) => {
  const d = new Date(sec * 1000);
  return `${hhmm(sec)} ${d.getDate()}/${d.getMonth() + 1}`;
};
/** Giờ merge PR của epic: "hôm nay 10:23" hoặc "10:23 14/12". */
const mergedAtText = (e: EpicInfo) => {
  const t = e.epic_pr?.state === "MERGED" && e.epic_pr.mergedAt ? Date.parse(e.epic_pr.mergedAt) / 1000 : NaN;
  if (!Number.isFinite(t)) return "";
  return sameDay(t) ? `hôm nay ${hhmm(t)}` : dayMonthHhmm(t);
};
const dayHhmm = (sec: number) => {
  const d = new Date(sec * 1000);
  const day = d.getDay() === 0 ? "CN" : `T${d.getDay() + 1}`;
  return `${day} ${hhmm(sec)}`;
};

function UsageRow({ label, win, long }: { label: string; win?: { pct: number; resetsAt: number }; long?: boolean }) {
  if (!win) return null;
  const reset = win.resetsAt > 0 && win.resetsAt * 1000 <= Date.now();
  const pct = reset ? 0 : win.pct;
  const tone = pct >= 90 ? "bad" : pct >= 70 ? "warn" : "ok";
  return (
    <div className="usage-row">
      <span className="usage-label">{label}</span>
      <span className="usage-bar">
        <span className={tone} style={{ width: `${Math.min(100, pct)}%` }} />
      </span>
      <span className={`usage-pct ${tone === "ok" ? "" : tone}`}>{reset ? "đã reset" : `${pct}%`}</span>
      {!reset && win.resetsAt > 0 && (
        <span className="usage-reset">reset {long ? dayHhmm(win.resetsAt) : hhmm(win.resetsAt)}</span>
      )}
    </div>
  );
}

function UsageBox({ usage }: { usage?: ClaudeUsage }) {
  if (!usage) return null;
  return (
    <div className="usage" title="Quota Claude của cả tài khoản, đọc từ log worker trên máy (không tốn token)">
      {usage.limitedUntil && <div className="warn">Hết giới hạn, worker Claude tạm dừng tới {hhmm(usage.limitedUntil)}</div>}
      <UsageRow label="5 giờ" win={usage.fiveHour} />
      <UsageRow label="7 ngày" win={usage.sevenDay} long />
      {usage.at > 0 && <div className="usage-at">Quota Claude · cập nhật {sameDay(usage.at) ? hhmm(usage.at) : dayMonthHhmm(usage.at)}</div>}
    </div>
  );
}

/**
 * Epic chưa vào nhánh chính, chia theo nhóm dự án (hoặc dự án lẻ) và theo việc đang chờ
 * (đang làm, PR lỗi, chờ merge, chưa có PR). Bấm một dòng để mở tab Epic đã lọc đúng nhóm, dự án đó.
 */
function UnmergedEpics({ epics, groups, onOpen }: { epics: EpicInfo[] | null; groups: Group[]; onOpen: () => void }) {
  const list = (epics || []).filter((e) => !e.cleaned && !epicMerged(e));
  if (!list.length) return null;
  const buckets = new Map<string, { name: string; items: EpicInfo[] }>();
  for (const e of list) {
    const g = groups.find((x) => x.projects.includes(e.project));
    const filter = g ? GROUP_PREFIX + g.name : e.project;
    const b = buckets.get(filter) || { name: g ? g.name : e.project, items: [] };
    b.items.push(e);
    buckets.set(filter, b);
  }
  const open = (filter: string) => {
    localStorage.setItem("ahq-epic-project", filter);
    window.dispatchEvent(new Event("ahq-epic-filter"));
    onOpen();
  };
  return (
    <div className="summary-epics">
      <div>{list.length} epic chưa merge</div>
      {[...buckets].map(([filter, b]) => {
        const count = (phases: EpicPhase[]) => b.items.filter((e) => phases.includes(epicPhase(e))).length;
        const parts: [number, string, string][] = [
          [count(["working", "fixing", "creating"]), "đang làm", ""],
          [count(["disk"]), "ổ đĩa đầy", "bad"],
          [count(["push", "conflict", "checks"]), "PR lỗi", "bad"],
          [count(["ready", "pending"]), "chờ merge", "ok"],
          [count(["nopr"]), "chưa có PR", "warn"],
        ];
        return (
          <button
            key={filter}
            className="summary-epics-row"
            onClick={() => open(filter)}
            title={b.items.map((e) => `${e.project} · ${e.epic.replace(/^epic\//, "")}: ${epicStatus(e).label}`).join("\n")}
          >
            <span className="summary-epics-name">{b.name}</span>
            <span className="summary-epics-sub">
              {parts
                .filter(([n]) => n > 0)
                .map(([n, label, cls]) => (
                  <span key={label} className={cls}>
                    {n} {label}
                  </span>
                ))}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function SummaryBox({
  summary,
  epics,
  groups,
  onOpen,
  onEpics,
}: {
  summary: BoardSummary | null;
  epics: EpicInfo[] | null;
  groups: Group[];
  onOpen: () => void;
  onEpics: () => void;
}) {
  if (!summary) return null;
  if (!summary.ok)
    return (
      <div className="summary bad">
        Board: {summary.error}
        <DiskLine disk={summary.disk} />
        <UsageBox usage={summary.usage} />
      </div>
    );
  return (
    <div className="summary">
      <div className="summary-head">
        <span className="live-dot" />
        Hệ thống đang chạy
      </div>
      <div>{summary.running} đang chạy</div>
      <div>{summary.review} chờ review</div>
      <UnmergedEpics epics={epics} groups={groups} onOpen={onEpics} />
      {summary.failed.length > 0 && <div className="warn">{summary.failed.length} lỗi</div>}
      <DiskLine disk={summary.disk} />
      {summary.needs.map((t) => (
        <button key={t.key} className="question" onClick={onOpen} title={t.question}>
          <b>{t.key}</b> {t.name}
        </button>
      ))}
      <UsageBox usage={summary.usage} />
    </div>
  );
}

// ---------- Board ----------
// Board bản mới tự hiện nút chạy dispatcher, tải lại, mở trình duyệt khi nằm trong app: lúc đó
// app ẩn thanh công cụ của nó để không trùng. Giữ ngoài component vì tab Board unmount khi đổi tab.
let boardEmbedded = false;
const boardEmbeddedListeners = new Set<(on: boolean) => void>();
api.onBoardEmbedded((on) => {
  boardEmbedded = on;
  boardEmbeddedListeners.forEach((f) => f(on));
});

function BoardTab({ state }: { state: AppState }) {
  const [embedded, setEmbedded] = useState(boardEmbedded);
  useEffect(() => {
    boardEmbeddedListeners.add(setEmbedded);
    return () => {
      boardEmbeddedListeners.delete(setEmbedded);
    };
  }, []);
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
      {embedded && state.config.AHQ_URL ? null : (
      <header className="toolbar drag">
        <h1>Board</h1>
        <span className="muted">{state.config.AHQ_URL}</span>
        <div className="grow" />
        <DispatcherControl />
        <button onClick={() => api.boardReload()}>Tải lại</button>
        <button onClick={() => api.boardOpenExternal()}>Mở trong trình duyệt</button>
      </header>
      )}
      {state.config.AHQ_URL ? (
        <div className="board-area" ref={area} />
      ) : (
        <div className="empty">Chưa chọn board. Vào Cài đặt, mục Board.</div>
      )}
      {!ready && state.config.AHQ_URL && <div className="hint">Thiếu AHQ_TOKEN: thông báo và tray sẽ không chạy.</div>}
    </div>
  );
}

// ---------- Epics ----------
const STATUS_CLASS: Record<string, string> = {
  Done: "ok",
  "In progress": "run",
  Review: "run",
  Resume: "run",
  "Needs approval": "warn",
  Failed: "bad",
};

// Model trên máy (ahq models): chung cho mọi nhãn model, lấy lại sau 5 phút
let modelsCache: { at: number; value: MachineModels } | null = null;
let modelsLoading: Promise<MachineModels> | null = null;
function loadModels(force = false) {
  if (!force && modelsCache && Date.now() - modelsCache.at < 300000) return Promise.resolve(modelsCache.value);
  modelsLoading ??= api
    .models()
    .catch(() => modelsCache?.value ?? NO_MODELS)
    .then((value) => {
      modelsCache = { at: Date.now(), value };
      modelsLoading = null;
      return value;
    });
  return modelsLoading;
}
function useModels() {
  const [models, setModels] = useState<MachineModels>(modelsCache?.value ?? NO_MODELS);
  useEffect(() => {
    let alive = true;
    void loadModels().then((m) => alive && setModels(m));
    return () => {
      alive = false;
    };
  }, []);
  return models;
}

/** Model và mức suy luận của worker: tên model thật (Sonnet 5.5, codex · GPT-6.2-Sol). Trống = mặc định trong config.env. */
function ModelBadge({ model, effort, runModel }: { model?: string; effort?: string; runModel?: string }) {
  const models = useModels();
  const actual = model ? actualModel(model, models, runModel) : "";
  return (
    <span
      className="model-badge"
      title={
        model
          ? `Model ${model}${actual && actual !== model ? ` → ${actual}` : ""}${runModel ? " (lần chạy gần nhất)" : ""}, mức suy luận ${effort || "mặc định"}`
          : "Chưa chạy: sẽ dùng model và mức suy luận mặc định"
      }
    >
      <span className={`model m-${model ? (isCodex(model) ? "codex" : model) : "default"}`}>
        {model ? modelLabel(model, models, runModel) : "mặc định"}
      </span>
      {effort && <span className={`effort e-${effort}`}>{effort}</span>}
    </span>
  );
}

function DiffView({ text }: { text: string }) {
  const lines = text.split("\n");
  return (
    <pre className="diff">
      {lines.map((line, i) => {
        const kind = line.startsWith("diff --git")
          ? "file"
          : line.startsWith("@@")
            ? "hunk"
            : line.startsWith("+") && !line.startsWith("+++")
              ? "add"
              : line.startsWith("-") && !line.startsWith("---")
                ? "del"
                : line.startsWith("+++") || line.startsWith("---") || line.startsWith("index ")
                  ? "meta"
                  : "";
        return (
          <span key={i} className={kind}>
            {line}
            {"\n"}
          </span>
        );
      })}
    </pre>
  );
}

const PR_STATE: Record<string, string> = { OPEN: "đang mở", MERGED: "đã merge", CLOSED: "đã đóng" };

const gbText = (mb: number) => `${(Math.floor(mb / 102.4) / 10).toLocaleString("vi-VN")} GB`;

/** Cảnh báo ổ đĩa trong ô Hệ thống: dưới 2 GB thì worker, test, build, tạo PR đều lỗi ENOSPC. */
function DiskLine({ disk }: { disk?: BoardSummary["disk"] }) {
  if (!disk?.warn) return null;
  return disk.low ? (
    <div
      className="summary-disk bad"
      title="Worker, test, build và tạo PR cần trên 2 GB trống. Dọn đĩa rồi bấm Thử lại ở tab Epic."
    >
      Ổ đĩa đầy: còn {gbText(disk.freeMb)}, dọn đĩa để hệ thống chạy tiếp
    </div>
  ) : (
    <div className="summary-disk warn" title="Dưới 2 GB thì worker, test, build và tạo PR sẽ lỗi.">
      Ổ đĩa sắp đầy: còn {gbText(disk.freeMb)}
    </div>
  );
}

/**
 * Bước hiện tại của epic trong luồng duy nhất: đang làm → (dev xong) PR → kiểm tra → sửa → merge.
 * conflict, checks, push là các lý do PR chưa merge được; nút Sửa tạo task sửa ngay trong epic.
 */
type EpicPhase =
  | "working"
  | "fixing"
  | "creating"
  | "merged"
  | "disk"
  | "push"
  | "conflict"
  | "checks"
  | "pending"
  | "ready"
  | "nopr";
function epicPhase(e: EpicInfo): EpicPhase {
  if (e.open > 0) return e.fix_task ? "fixing" : "working";
  if (e.pr_running) return "creating";
  if (e.files === 0) return "merged";
  // Ổ đĩa đầy chặn cả push lẫn task sửa: báo riêng để biết phải dọn đĩa, không phải sửa code
  if (e.disk_full) return "disk";
  if (e.pr_error) return "push";
  if (e.epic_pr?.state !== "OPEN") return "nopr";
  // Kết quả Kiểm tra chỉ dùng khi là của đúng PR đang mở
  const chk = e.check?.pr?.number === e.epic_pr.number ? e.check : null;
  if (chk?.cause === "conflict" || e.epic_pr.mergeable === "CONFLICTING") return "conflict";
  if (chk?.cause === "checks") return "checks";
  if (chk?.checks_pending) return "pending";
  return "ready";
}
function epicStatus(e: EpicInfo): { label: string; cls: string } {
  switch (epicPhase(e)) {
    case "working":
      return { label: "đang làm", cls: "run" };
    case "fixing":
      return { label: `đang sửa ${e.fix_task}`, cls: "run" };
    case "creating":
      return { label: e.epic_pr?.state === "OPEN" ? `đang đẩy lên PR #${e.epic_pr.number}` : "đang tạo PR", cls: "run" };
    case "merged":
      return { label: "đã merge", cls: "merged" };
    case "disk":
      return { label: "ổ đĩa đầy", cls: "bad" };
    case "push":
      return { label: "lỗi tạo PR", cls: "bad" };
    case "conflict":
      return { label: `PR #${e.epic_pr?.number} conflict`, cls: "bad" };
    case "checks":
      return { label: `PR #${e.epic_pr?.number} check lỗi`, cls: "bad" };
    case "pending":
      return { label: "đang chạy check", cls: "warn" };
    case "ready":
      return { label: `chờ merge PR #${e.epic_pr?.number}`, cls: "ok" };
    default:
      return { label: "chưa có PR", cls: "warn" };
  }
}
const epicMerged = (e: EpicInfo) => epicPhase(e) === "merged";

/** Ô PR của epic: trạng thái, nguyên nhân chưa merge được và mọi nút liên quan PR (Mở PR, Kiểm tra, Sửa, Tạo PR). */
function PrPanel({
  e,
  busy,
  onAction,
}: {
  e: EpicInfo;
  busy: boolean;
  onAction: (a: "pr" | "check" | "fix") => void;
}) {
  const phase = epicPhase(e);
  const pr = e.epic_pr;
  const chk = e.check && (!pr || e.check.pr?.number === pr.number || !e.check.pr) ? e.check : null;
  const openPr = pr?.state === "OPEN" ? pr : null;
  const canFix = phase === "push" || phase === "conflict" || phase === "checks";
  const info: Record<EpicPhase, { tone: string; title: string; text: string }> = {
    working: { tone: "", title: "Đang làm", text: `Còn ${e.open} task. PR được tạo hoặc cập nhật tự động khi task xong.` },
    fixing: { tone: "", title: `${e.fix_task} đang sửa`, text: "Xong thì PR tự cập nhật. Kiểm tra lại sau." },
    creating: {
      tone: "",
      title: openPr ? `Đang đẩy lên PR #${openPr.number}…` : "Đang tạo PR…",
      text: "Đang push nhánh epic: hook của repo chạy test, build trước khi push (thường 1–3 phút), xong thì tạo hoặc cập nhật PR.",
    },
    merged: {
      tone: "good",
      title: mergedAtText(e) ? `Đã merge ${mergedAtText(e)}` : "Đã merge",
      text: `Mọi thay đổi của epic đã nằm trong ${e.base}.`,
    },
    disk: {
      tone: "bad",
      title: openPr ? `Ổ đĩa đầy: chưa cập nhật được PR #${openPr.number}` : "Ổ đĩa đầy: chưa tạo được PR",
      text:
        (e.disk_free_mb ?? 0) >= 2048
          ? `Lần push trước lỗi vì ổ đĩa đầy (ENOSPC). Ổ đĩa giờ còn ${gbText(e.disk_free_mb!)} trống: bấm Thử lại.`
          : `Ổ đĩa chỉ còn ${gbText(e.disk_free_mb ?? 0)} trống. Test, build trước khi push (và worker sửa) cần trên 2 GB. Dọn đĩa rồi bấm Thử lại.`,
    },
    push: { tone: "bad", title: "Chưa tạo được PR", text: "Hook trước khi push (test, build) chặn lại. Bấm Sửa để tạo task sửa trong epic." },
    conflict: {
      tone: "bad",
      title: `PR #${pr?.number} conflict với ${e.base}`,
      text: "Bấm Sửa để tạo task ghép main mới và giải conflict ngay trong epic.",
    },
    checks: { tone: "bad", title: `PR #${pr?.number} có check CI lỗi`, text: "Bấm Sửa để tạo task sửa trong epic." },
    pending: { tone: "warn", title: `PR #${pr?.number}: check CI đang chạy`, text: "Kiểm tra lại khi check chạy xong." },
    ready: {
      tone: "good",
      title: `PR #${pr?.number} sẵn sàng`,
      text: chk ? "Mở PR trên GitHub để merge." : "Mở PR để merge. Bấm Kiểm tra nếu GitHub báo không merge được.",
    },
    nopr: {
      tone: "warn",
      title: "Chưa có PR",
      text: pr?.state === "CLOSED" ? `PR #${pr.number} đã bị đóng mà chưa merge. Bấm Tạo PR để tạo lại.` : "Bấm Tạo PR.",
    },
  };
  const box = info[phase];
  return (
    <div className={`pr-panel ${box.tone}`}>
      <div className="pr-panel-head">
        <div>
          <b>{box.title}</b>
          <p>{chk?.cause && canFix ? chk.summary : box.text}</p>
          {chk?.cause && canFix && <p className="muted">{box.text}</p>}
        </div>
        <div className="pr-panel-actions">
          {openPr && (
            <button className={phase === "ready" ? "primary" : ""} onClick={() => window.open(openPr.url, "_blank")}>
              Mở PR #{openPr.number}
            </button>
          )}
          {phase !== "working" && phase !== "merged" && phase !== "creating" && (
            <button disabled={busy} onClick={() => onAction("check")} title="Hỏi GitHub và git xem vì sao PR chưa merge được">
              Kiểm tra
            </button>
          )}
          {canFix && (
            <button className="primary" disabled={busy} onClick={() => onAction("fix")} title="Tạo một task sửa ngay trong epic">
              Sửa
            </button>
          )}
          {(phase === "nopr" || phase === "push" || phase === "disk") && (
            <button className={phase === "push" ? "" : "primary"} disabled={busy} onClick={() => onAction("pr")}>
              {phase === "nopr" ? "Tạo PR" : "Thử lại"}
            </button>
          )}
          {openPr && phase !== "working" && phase !== "fixing" && phase !== "creating" && (e.unpushed ?? 0) > 0 && (
            <button disabled={busy} onClick={() => onAction("pr")} title="Epic trên máy có commit chưa có trên PR">
              Đẩy {e.unpushed} commit lên PR
            </button>
          )}
        </div>
      </div>
      {canFix && chk && chk.conflicts.length > 0 && (
        <div className="pr-panel-list">
          File conflict:
          {chk.conflicts.map((f) => (
            <code key={f}>{f}</code>
          ))}
        </div>
      )}
      {canFix && chk && chk.failing_checks.length > 0 && (
        <div className="pr-panel-list">
          Check lỗi:
          {chk.failing_checks.map((c) => (
            <a key={c.name + c.url} href={c.url} target="_blank" rel="noreferrer">
              {c.name}
            </a>
          ))}
        </div>
      )}
      {(phase === "push" || phase === "disk") && e.pr_error && (
        <details>
          <summary>Log lúc push</summary>
          <pre className="output">{e.pr_error}</pre>
        </details>
      )}
      <div className="pr-panel-foot muted small">
        {pr && (
          <a href={pr.url} target="_blank" rel="noreferrer">
            PR #{pr.number} · {PR_STATE[pr.state] ?? pr.state}
          </a>
        )}
        {chk && <span>Kiểm tra lúc {new Date(chk.at * 1000).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" })}</span>}
      </div>
    </div>
  );
}

/** Thanh bước tiến của epic: task xong → ghép vào epic → PR → merge, kèm ô số liệu. */
function EpicProgress({ e }: { e: EpicInfo }) {
  const tasksDone = e.total > 0 && e.open === 0;
  const merged = epicMerged(e);
  const prOpen = e.epic_pr?.state === "OPEN";
  const steps: { label: string; sub: string; st: "done" | "now" | "todo" }[] = [
    { label: "Task xong", sub: `${e.done}/${e.total} task`, st: tasksDone ? "done" : "now" },
    { label: "Ghép vào epic", sub: tasksDone ? "đã squash" : "đang ghép", st: tasksDone ? "done" : "todo" },
    {
      label: e.epic_pr ? `PR #${e.epic_pr.number}` : "Tạo PR",
      sub: merged ? "đã xong" : prOpen ? "đang mở, chờ review" : e.epic_pr ? PR_STATE[e.epic_pr.state] ?? "" : "chưa tạo",
      st: merged ? "done" : tasksDone ? "now" : "todo",
    },
    { label: "Merge", sub: `vào ${e.base}`, st: merged ? "done" : "todo" },
  ];
  return (
    <>
      <div className="stepper">
        {steps.map((s, i) => (
          <Fragment key={s.label}>
            {i > 0 && <div className={steps[i - 1].st === "done" ? "step-line on" : "step-line"} />}
            <div className={`step ${s.st}`}>
              <i>{s.st === "done" ? "✓" : ""}</i>
              {s.label}
              <small>{s.sub}</small>
            </div>
          </Fragment>
        ))}
      </div>
      <div className="stats">
        <div className="stat">
          <b>{e.files}</b>
          <span>file khác {e.compare}</span>
        </div>
        <div className="stat">
          <b>
            {e.done}/{e.total}
          </b>
          <span>task đã ghép</span>
        </div>
        <div className="stat">
          <b>{e.open}</b>
          <span>task còn mở</span>
        </div>
      </div>
    </>
  );
}

// Giữ kết quả lần trước khi rời tab, để quay lại tab Epic hiện ngay rồi mới làm mới ở nền
let epicsCache: EpicInfo[] | null = null;
const diffCache = new Map<string, EpicDiff>();

// Thứ tự trong nhóm: đang làm, chờ merge PR, dev xong, đã merge
const EPIC_RANK: Record<string, number> = { run: 0, bad: 1, warn: 2, ok: 3, closed: 4, merged: 5 };
const loadSet = (key: string) => new Set<string>(JSON.parse(localStorage.getItem(key) || "[]"));
const saveSet = (key: string, set: Set<string>) => localStorage.setItem(key, JSON.stringify([...set]));

const MORE_STEP = 10;

/**
 * Một dự án trong danh sách bên trái (Epic, Workers): đầu nhóm dính trên cùng khi cuộn, bấm để thu gọn nhóm.
 * Chỉ hiện `limit` mục đầu (cộng các mục `keep`); "Xem thêm" mở thêm từng đợt MORE_STEP mục, và khi đã mở thêm
 * thì đầu nhóm có nút "Thu gọn" luôn trong tầm tay, không phải cuộn xuống cuối danh sách.
 * `section`: tên phần của mục (vd "Đã merge"); khi đổi phần thì chèn một dòng tiêu đề kèm số mục của phần đó.
 */
function ProjectGroup<T>({
  project,
  items,
  limit,
  store,
  keep,
  section,
  subtitle,
  render,
}: {
  project: string;
  items: T[];
  limit: number;
  store: string;
  /** Mục luôn hiện dù nằm ngoài `limit` (mục đang chọn, epic chưa merge) */
  keep: (item: T) => boolean;
  section?: (item: T) => string;
  subtitle: React.ReactNode;
  render: (item: T) => React.ReactNode;
}) {
  const colKey = `ahq-${store}-collapsed`;
  const [collapsed, setCollapsed] = useState(() => loadSet(colKey).has(project));
  const [extra, setExtra] = useState(0);
  const ref = useRef<HTMLElement>(null);
  const toggleGroup = () => {
    const all = loadSet(colKey);
    if (collapsed) all.delete(project);
    else all.add(project);
    saveSet(colKey, all);
    setCollapsed(!collapsed);
  };
  const less = () => {
    setExtra(0);
    // Về lại đầu nhóm sau khi danh sách ngắn lại
    requestAnimationFrame(() => ref.current?.scrollIntoView({ block: "nearest" }));
  };
  const base = new Set(items.filter((it, i) => i < limit || keep(it)));
  const rest = items.filter((it) => !base.has(it));
  const more = new Set(rest.slice(0, extra));
  const shown = items.filter((it) => base.has(it) || more.has(it));
  const hidden = rest.length - more.size;
  const sectionCount = (name: string) => items.filter((it) => section?.(it) === name).length;
  const hue = { "--hue": projectHue(project) } as React.CSSProperties;
  return (
    <section ref={ref} className={collapsed ? "epic-group collapsed" : "epic-group"} style={hue}>
      <div className="epic-group-bar">
        <button className="epic-group-head" aria-expanded={!collapsed} onClick={toggleGroup} title={collapsed ? "Mở nhóm" : "Thu gọn nhóm"}>
          <svg className="chev" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
            <path d="M4 2.5 7.5 6 4 9.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span className="epic-group-title">
            <span className="epic-group-name" title={project}>
              {project || "Không rõ dự án"}
            </span>
            <span className="epic-group-count">{subtitle}</span>
          </span>
        </button>
        {!collapsed && more.size > 0 && (
          <button className="epic-group-less" onClick={less} title={`Ẩn ${more.size} mục vừa mở thêm`}>
            Thu gọn
          </button>
        )}
      </div>
      {!collapsed && (
        <div className="epic-group-body">
          {shown.map((it, i) => {
            const sec = section?.(it) || "";
            const head = sec && sec !== (i > 0 ? section?.(shown[i - 1]) || "" : "");
            return (
              <Fragment key={i}>
                {head && (
                  <div className="epic-section">
                    {sec} <span>{sectionCount(sec)}</span>
                  </div>
                )}
                {render(it)}
              </Fragment>
            );
          })}
          {(hidden > 0 || more.size > 0) && (
            <div className="epic-more-bar">
              {hidden > 0 && (
                <button className="epic-more" onClick={() => setExtra(extra + MORE_STEP)}>
                  Xem thêm {Math.min(MORE_STEP, hidden)}
                  <span className="epic-more-left"> · còn {hidden}</span>
                </button>
              )}
              {more.size > 0 && (
                <button className="epic-more less" onClick={less}>
                  Thu gọn
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function EpicGroup({
  project,
  items,
  selected,
  onSelect,
}: {
  project: string;
  items: EpicInfo[];
  selected: string;
  onSelect: (id: string) => void;
}) {
  // Cùng trạng thái thì epic mới nhất (task số lớn nhất) lên trước
  const newest = (e: EpicInfo) => Math.max(0, ...e.tasks.map((t) => Number(t.key.replace(/\D/g, "")) || 0));
  // Epic đã merge: merge gần nhất lên trước (không có giờ merge thì xếp sau, theo task mới nhất)
  const mergedMs = (e: EpicInfo) => (e.epic_pr?.state === "MERGED" && e.epic_pr.mergedAt ? Date.parse(e.epic_pr.mergedAt) || 0 : 0);
  const sorted = [...items].sort(
    (a, b) =>
      EPIC_RANK[epicStatus(a).cls] - EPIC_RANK[epicStatus(b).cls] || mergedMs(b) - mergedMs(a) || newest(b) - newest(a),
  );
  const active = items.filter((e) => e.open > 0).length;
  return (
    <ProjectGroup
      project={project}
      items={sorted}
      limit={3}
      store="epic"
      // Thu gọn vẫn hiện hết epic chưa merge; epic đã merge chỉ lấp cho đủ 3 mục, phần còn lại vào "Xem thêm"
      keep={(e) => `${e.project}/${e.epic}` === selected || epicStatus(e).cls !== "merged"}
      section={(e) => (epicMerged(e) ? "Đã merge" : "")}
      subtitle={
        <>
          {items.length} epic
          {active > 0 && <span className="epic-group-active"> · {active} đang làm</span>}
        </>
      }
      render={(e) => {
        const id = `${e.project}/${e.epic}`;
        const status = epicStatus(e);
        // Epic đã merge: một dòng gọn (tên, PR), đỡ phải cuộn khi mở thêm nhiều
        if (epicMerged(e) && id !== selected)
          return (
            <button
              key={id}
              className="row epic compact"
              onClick={() => onSelect(id)}
              title={e.epic_pr?.mergedAt ? `Merge lúc ${new Date(e.epic_pr.mergedAt).toLocaleString("vi-VN")}` : status.label}
            >
              <b>{e.epic.replace(/^epic\//, "")}</b>
              <span className="muted small epic-compact-meta">
                {e.epic_pr ? `PR #${e.epic_pr.number}` : `${e.done}/${e.total} task`}
                {mergedAtText(e) && <span className="epic-merged-at"> · {mergedAtText(e)}</span>}
              </span>
            </button>
          );
        return (
          <button key={id} className={id === selected ? "row epic active" : "row epic"} onClick={() => onSelect(id)}>
            <div className="epic-line">
              <b>{e.epic.replace(/^epic\//, "")}</b>
              <span className={`pill ${status.cls}`}>{status.label}</span>
            </div>
            <div className="progress">
              <span style={{ width: `${e.total ? (e.done / e.total) * 100 : 0}%` }} />
            </div>
            <div className="muted small">
              {e.done}/{e.total} task
              {e.epic_pr ? ` · PR #${e.epic_pr.number} ${PR_STATE[e.epic_pr.state] ?? ""}` : ""}
              {e.cleaned ? " · đã dọn" : ""}
              {e.trying && <span className="trying-tag"> · đang thử ở repo chính</span>}
            </div>
          </button>
        );
      }}
    />
  );
}

function EpicsTab({ state }: { state: AppState }) {
  const [epics, setEpicsState] = useState<EpicInfo[] | null>(epicsCache);
  const setEpics = (list: EpicInfo[]) => {
    epicsCache = list;
    setEpicsState(list);
  };
  const [filter, setFilter] = useState(() => localStorage.getItem("ahq-epic-project") || "");
  // Ô tóm tắt chọn nhóm, dự án khi tab Epic đang mở sẵn
  useEffect(() => {
    const sync = () => setFilter(localStorage.getItem("ahq-epic-project") || "");
    window.addEventListener("ahq-epic-filter", sync);
    return () => window.removeEventListener("ahq-epic-filter", sync);
  }, []);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState(() =>
    epicsCache?.[0] ? `${epicsCache[0].project}/${epicsCache[0].epic}` : "",
  );
  const [diff, setDiff] = useState<EpicDiff | null>(null);
  const [diffError, setDiffError] = useState("");
  const [busy, setBusy] = useState(false);
  const [output, setOutput] = useState("");

  useInterval(() => {
    api
      .epics()
      .then((list) => {
        setEpics(list);
        setError("");
        setSelected((s) => (s && list.some((e) => `${e.project}/${e.epic}` === s) ? s : list[0] ? `${list[0].project}/${list[0].epic}` : ""));
      })
      .catch((e) => setError(message(e)));
  }, 15000);

  const groups = activeGroups(state.groups, state.projects.map((p) => p.name));
  const shownEpics = epics?.filter((e) => inFilter(filter, e.project, groups));
  // Epic đang chọn bị lọc mất thì chọn epic đầu tiên còn hiện
  useEffect(() => {
    if (shownEpics && !shownEpics.some((e) => `${e.project}/${e.epic}` === selected))
      setSelected(shownEpics[0] ? `${shownEpics[0].project}/${shownEpics[0].epic}` : "");
  }, [filter, epics]);
  const current = shownEpics?.find((e) => `${e.project}/${e.epic}` === selected);
  // Epic theo luồng cũ: chỉ có nhánh trên origin, chưa có nhánh và worktree trên máy
  const originOnly = !!current && !current.local && !current.worktree && !current.cleaned;
  const noFolder = current && !current.worktree ? (originOnly ? "Chưa có thư mục trên máy: bấm Lấy về máy" : "Chưa có thư mục kiểm tra") : undefined;
  const loadDiff = useCallback(() => {
    if (!current || current.cleaned) return;
    const key = `${current.project}/${current.epic}`;
    api
      .epicDiff(current.project, current.epic)
      .then((d) => {
        diffCache.set(key, d);
        setDiff(d);
        setDiffError("");
      })
      .catch((e) => {
        setDiff(null);
        setDiffError(message(e));
      });
  }, [current?.project, current?.epic, current?.cleaned]);
  useEffect(() => {
    // Hiện diff đã tải lần trước (nếu có) trong lúc tải lại
    setDiff(diffCache.get(selected) ?? null);
    setOutput("");
    loadDiff();
  }, [selected]);
  useEffect(() => {
    // Có task mới ghép vào thì tải lại diff
    loadDiff();
  }, [current?.done, current?.files]);

  const cleanup = async () => {
    if (!current) return;
    setBusy(true);
    setOutput("Đang kiểm tra epic đã merge chưa…");
    try {
      const preview = await api.epicAction(current.project, current.epic, "cleanupPreview");
      const text = preview.output.trim();
      if (preview.code !== 0 || !text.includes("sẽ dọn")) {
        setOutput(text || `[exit ${preview.code}]`);
        return;
      }
      setOutput("");
      if (
        !confirm(
          `${text}\n\nGiữ lại: task trên board, commit trong ${current.base}, PR, log .log và file kế hoạch (thêm dòng tổng kết). Dọn ${current.epic}?`,
        )
      )
        return;
      setOutput("Đang dọn…");
      const result = await api.epicAction(current.project, current.epic, "cleanup");
      setOutput(`${result.output}\n[exit ${result.code}]`);
      setEpics(await api.epics());
    } catch (e) {
      setOutput(message(e));
    } finally {
      setBusy(false);
    }
  };

  const repoPath = current ? state.projects.find((p) => p.name === current.project)?.path ?? "repo chính" : "";
  // Dự án đang thử epic nào ở repo chính (để cảnh báo khi chuyển sang epic khác)
  const tryingOther = current ? epics?.find((e) => e.project === current.project && e.trying && e.epic !== current.epic) : undefined;

  const act = async (action: "pr" | "check" | "fix" | "open" | "terminal" | "prepare" | "try" | "tryBack") => {
    if (!current) return;
    if (
      action === "try" &&
      !current.trying &&
      !confirm(
        `Thư mục ${repoPath} sẽ chuyển sang code mới nhất của ${current.epic} (detached HEAD) để bạn chạy thử như mọi khi.` +
          (tryingOther ? ` Repo đang thử ${tryingOther.epic}, sẽ chuyển sang epic này.` : "") +
          `\n\nFile không nằm trong git (.env, node_modules…) giữ nguyên. Repo phải không có thay đổi chưa commit. Xong bấm Về ${current.base}.`,
      )
    )
      return;
    if (
      action === "pr" &&
      !confirm(
        current.epic_pr?.state === "OPEN"
          ? `Đẩy thay đổi mới nhất của ${current.epic} lên PR #${current.epic_pr.number}?`
          : `Push ${current.epic} và tạo PR vào ${current.base}? PR không tự merge.`,
      )
    )
      return;
    if (action === "fix") {
      const chk = current.check;
      const what =
        current.pr_error && !chk?.cause
          ? "push bị hook chặn"
          : chk?.cause === "conflict" || epicPhase(current) === "conflict"
            ? "conflict với " + current.base
            : chk?.summary ?? "lỗi của PR";
      if (
        !confirm(
          `Tạo một task trong ${current.epic} để sửa: ${what}.\n\nWorker (sonnet) sửa ngay trong epic, chạy kiểm tra bắt buộc, xong thì PR tự cập nhật. Không cần planner.`,
        )
      )
        return;
    }
    setBusy(true);
    const waiting: Record<string, string> = {
      check: "Đang kiểm tra PR…",
      fix: "Đang kiểm tra lại và tạo task sửa…",
      pr: "Đang push và tạo PR…",
      prepare: "Đang lấy nhánh về máy…",
      try: "Đang chuyển repo chính sang code của epic…",
      tryBack: `Đang đưa repo chính về ${current.base}…`,
    };
    setOutput(waiting[action] ?? "");
    try {
      const result = await api.epicAction(current.project, current.epic, action);
      const report =
        action === "pr" || action === "check" || action === "fix" || action === "prepare" || action === "try" || action === "tryBack";
      if (report) setOutput(`${result.output}\n[exit ${result.code}]`);
      else if (result.code !== 0) setOutput(result.output);
      if (report) {
        const list = await api.epics();
        setEpics(list);
        loadDiff();
      }
    } catch (e) {
      setOutput(message(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page split">
      <aside className="list">
        <header className="toolbar drag">
          <h1>Epic</h1>
        </header>
        <div className="filter-bar">
          <ProjectSelect
            value={filter}
            onChange={(p) => {
              setFilter(p);
              localStorage.setItem("ahq-epic-project", p);
            }}
            projects={state.projects.map((p) => p.name)}
            groups={groups}
            allLabel="Tất cả dự án"
            note={(p) => {
              const n = (epics ?? []).filter((e) => inFilter(p, e.project, groups) && e.open > 0).length;
              return n ? `${n} epic đang làm` : "";
            }}
          />
        </div>
        {error && <div className="notice bad small">{error}</div>}
        {shownEpics?.length === 0 && <div className="empty small">Chưa có epic nào{filter ? ` của ${filterName(filter)}` : ""}.</div>}
        {groupByProject(shownEpics ?? [], (e) => e.project, state.projects.map((p) => p.name)).map(([project, items]) => (
          <EpicGroup key={project} project={project} items={items} selected={selected} onSelect={setSelected} />
        ))}
      </aside>
      <section className="detail">
        {current ? (
          <>
            <header className="toolbar drag">
              <h2>{current.epic}</h2>
              <ProjectTag name={current.project} />
              <span className="muted">
                {current.files} file khác {current.compare}
              </span>
              <div className="grow" />
              {originOnly && current.files > 0 && (
                <button disabled={busy} onClick={() => act("prepare")} title="Tạo nhánh epic trên máy từ origin và thư mục kiểm tra">
                  Lấy về máy
                </button>
              )}
              {current.trying ? (
                <>
                  <button disabled={busy} onClick={() => act("try")} title="Lấy thêm các task mới ghép vào epic sang repo chính">
                    Cập nhật bản thử
                  </button>
                  <button disabled={busy} onClick={() => act("tryBack")} title={`Đưa ${repoPath} về nhánh trước khi thử`}>
                    Về {current.base}
                  </button>
                </>
              ) : (
                !current.cleaned &&
                current.files > 0 && (
                  <button disabled={busy} onClick={() => act("try")} title={`Chuyển ${repoPath} sang code của epic để chạy thử`}>
                    Thử ở repo chính
                  </button>
                )
              )}
              <button disabled={busy || !current.worktree} title={noFolder} onClick={() => act("open")}>
                Mở thư mục
              </button>
              <button disabled={busy || !current.worktree} title={noFolder} onClick={() => act("terminal")}>
                Mở Terminal
              </button>
              {epicMerged(current) && !current.cleaned && (
                <button disabled={busy} onClick={cleanup} title="Xóa worktree, nhánh epic/task trên máy và origin, log thô. Giữ task, commit, PR, log .log">
                  Dọn epic
                </button>
              )}
            </header>
            <div className="epic-body">
              <div className="epic-meta">
                <EpicProgress e={current} />
                {!originOnly && <PrPanel e={current} busy={busy} onAction={act} />}
                {current.trying && (
                  <p className="trying-note">
                    Repo <code>{repoPath}</code> đang ở code của epic này: chạy hoặc load lại app/extension ở đó để thử. Có task mới
                    ghép vào thì bấm Cập nhật bản thử; xong bấm Về {current.base}.
                  </p>
                )}
                {current.files === 0 && current.open === 0 && current.epic_pr?.state === "OPEN" && (
                  <p className="muted">
                    PR #{current.epic_pr.number} còn mở nhưng không có thay đổi nào chưa vào {current.base}. Đóng PR đó trên GitHub rồi
                    bấm Dọn epic.
                  </p>
                )}
                {originOnly && (
                  <p className="muted">
                    Epic này chỉ có trên GitHub (làm theo luồng cũ), chưa có nhánh và thư mục trên máy.
                    {current.files > 0 ? " Bấm Lấy về máy để xem code, mở Terminal hoặc đẩy cập nhật PR." : ""}
                  </p>
                )}
                {current.worktree && (
                  <p className="muted">
                    Thư mục kiểm tra: <code>{current.worktree}</code>
                  </p>
                )}
                <div className="task-chips">
                  {current.tasks.map((t) => (
                    <span key={t.key} className={`chip ${STATUS_CLASS[t.status] ?? ""}`} title={`${t.status}: ${t.name}`}>
                      <b>{t.key}</b>
                      <span className="chip-name">{t.name}</span>
                      <ModelBadge model={t.model} effort={t.effort} />
                    </span>
                  ))}
                </div>
                {output && <pre className="output">{output}</pre>}
              </div>
              {current.cleaned ? (
                <div className="empty">
                  Đã merge vào {current.base}
                  {current.epic_pr?.state === "MERGED" ? ` (PR #${current.epic_pr.number})` : ""}
                  . Worktree và nhánh epic đã được
                  dọn; code nằm trong {current.base}, tổng kết ở file kế hoạch.
                </div>
              ) : current.files === 0 && current.open === 0 ? (
                <div className="empty">Mọi thay đổi của epic đã nằm trong {current.base}.</div>
              ) : diffError ? (
                <div className="empty">{diffError}</div>
              ) : !diff ? (
                <div className="empty">Đang tải diff…</div>
              ) : !diff.stat ? (
                <div className="empty">Không có thay đổi nào chưa vào {current.compare}.</div>
              ) : (
                <>
                  <pre className="output stat">{diff.stat}</pre>
                  {diff.log && (
                    <details className="commits">
                      <summary>Commit</summary>
                      <pre className="output">{diff.log}</pre>
                    </details>
                  )}
                  <DiffView text={diff.diff} />
                  {diff.truncated && <p className="muted">Diff quá dài, chỉ hiện 400KB đầu. Mở thư mục để xem đầy đủ.</p>}
                </>
              )}
            </div>
          </>
        ) : (
          <div className="empty">{epics === null ? "Đang tải…" : "Chọn một epic."}</div>
        )}
      </section>
    </div>
  );
}

// ---------- Terminal ----------
/** onEnd: có thì chữ cuối cùng vẫn để đọc khi lệnh chạy xong, không che bằng nút Kết nối lại. */
function Terminal({ target, onEnd }: { target: PtyTarget; onEnd?: () => void }) {
  const end = useRef(onEnd);
  end.current = onEnd;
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
      if (pid !== id) return;
      if (end.current) end.current();
      else setEnded(true);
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
/** Màu cố định theo tên dự án, để nhận ra dự án ở mọi tab. */
function projectHue(name: string) {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) % 360;
  return h;
}
function ProjectTag({ name }: { name?: string }) {
  if (!name) return null;
  return (
    <span className="project-tag" style={{ "--hue": projectHue(name) } as React.CSSProperties} title={`Dự án ${name}`}>
      {name}
    </span>
  );
}

/** Giá trị bộ lọc của một nhóm dự án ("" = tất cả, "group:<tên>" = mọi dự án trong nhóm, còn lại là tên dự án). */
const GROUP_PREFIX = "group:";
/** Dự án có nằm trong bộ lọc không. Nhóm không còn (đã xóa) thì coi như tất cả. */
function inFilter(filter: string, project: string | undefined, groups: Group[]) {
  if (!filter) return true;
  if (!filter.startsWith(GROUP_PREFIX)) return project === filter;
  const g = groups.find((x) => GROUP_PREFIX + x.name === filter);
  return !g || (!!project && g.projects.includes(project));
}
const filterName = (filter: string) => (filter.startsWith(GROUP_PREFIX) ? `nhóm ${filter.slice(GROUP_PREFIX.length)}` : filter);

/**
 * Chọn dự án bằng select, gọn khi có nhiều dự án. allLabel: thêm lựa chọn "tất cả" (giá trị "").
 * groups: thêm lựa chọn theo nhóm dự án (giá trị "group:<tên>"), như bộ lọc trên board.
 */
function ProjectSelect({
  value,
  onChange,
  projects,
  groups = [],
  allLabel,
  note,
}: {
  value: string;
  onChange: (project: string) => void;
  projects: string[];
  groups?: Group[];
  allLabel?: string;
  note?: (project: string) => string;
}) {
  const label = (p: string, name = p) => (note && note(p) ? `${name} · ${note(p)}` : name);
  const options = projects.map((p) => (
    <option key={p} value={p}>
      {label(p)}
    </option>
  ));
  return (
    <select className="project-select" value={value} onChange={(e) => onChange(e.target.value)} aria-label="Dự án">
      {allLabel !== undefined && <option value="">{note && note("") ? `${allLabel} · ${note("")}` : allLabel}</option>}
      {groups.length > 0 ? (
        <>
          <optgroup label="Nhóm dự án">
            {groups.map((g) => (
              <option key={g.name} value={GROUP_PREFIX + g.name} title={g.projects.join(", ")}>
                {label(GROUP_PREFIX + g.name, `${g.name} (nhóm ${g.projects.length} dự án)`)}
              </option>
            ))}
          </optgroup>
          <optgroup label="Dự án">{options}</optgroup>
        </>
      ) : (
        options
      )}
    </select>
  );
}

function PlannerTab({ state }: { state: AppState }) {
  const projects = state.projects;
  // Mỗi planner là một dự án lẻ hoặc một nhóm dự án (groups.conf: nhiều repo dùng chung một planner)
  const groups = activeGroups(state.groups, projects.map((p) => p.name));
  const planners = plannerNames(projects, state.groups);
  const [windows, setWindows] = useState<string[] | null>(null);
  const [current, setCurrent] = useState(() => localStorage.getItem("ahq-planner") || "");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const refresh = useCallback(() => api.status().then((s) => setWindows(s.plannerWindows)), []);
  useInterval(refresh, 5000);
  // Planner đang chọn phải còn trong danh sách; dự án vừa vào nhóm thì chuyển sang nhóm của nó; mặc định planner đầu tiên
  const selected = planners.includes(current)
    ? current
    : (groups.find((g) => g.projects.includes(current))?.name ?? planners[0] ?? "");
  useEffect(() => {
    if (selected) localStorage.setItem("ahq-planner", selected);
  }, [selected]);
  const group = groups.find((g) => g.name === selected);
  const members = group
    ? group.projects.map((n) => projects.find((p) => p.name === n)).filter((p): p is Project => !!p)
    : projects.filter((p) => p.name === selected);
  const running = !!windows?.includes(selected);

  const startPlanner = async () => {
    setBusy(true);
    setNotice("");
    try {
      const result = await api.run("start");
      if (result.code !== 0) setNotice(result.output);
    } catch (e) {
      setNotice(message(e));
    } finally {
      setBusy(false);
      refresh();
    }
  };
  const openPlan = async () => {
    try {
      const result = await api.openPlan(selected);
      if (result.code !== 0) setNotice(result.output);
    } catch (e) {
      setNotice(message(e));
    }
  };

  return (
    <div className="page full">
      <header className="toolbar drag">
        <h1>Planner</h1>
        <span className={running ? "dot on" : "dot"} title={running ? "Planner đang chạy" : "Planner chưa chạy"} />
        <ProjectSelect
          value={selected}
          onChange={setCurrent}
          projects={planners}
          note={(p) => {
            const g = groups.find((x) => x.name === p);
            return `${g ? `nhóm ${g.projects.length} repo · ` : ""}${windows?.includes(p) ? "đang chạy" : "chưa chạy"}`;
          }}
        />
      </header>
      {members.length > 0 && (
        <div className="planner-info">
          <ProjectTag name={selected} />
          <span className="muted">
            {running ? "planner đang chạy" : "planner chưa chạy"}
            {group ? (
              <>
                {" "}· nhóm {members.length} repo:{" "}
                {members.map((p, i) => (
                  <span key={p.name}>
                    {i > 0 && ", "}
                    {p.name} (<code>{p.path}</code>, <code>{p.branch || "main"}</code>)
                  </span>
                ))}
              </>
            ) : (
              <>
                {" "}· repo <code>{members[0].path}</code> · nhánh chính <code>{members[0].branch || "main"}</code>
              </>
            )}{" "}
            · kế hoạch <code>plans/{selected}.md</code>
          </span>
          <div className="grow" />
          <button onClick={openPlan}>Mở file kế hoạch</button>
        </div>
      )}
      {notice && <div className="notice bad small">{notice}</div>}
      {projects.length === 0 ? (
        <div className="empty">Chưa có dự án. Vào Cài đặt để thêm dự án.</div>
      ) : windows === null ? (
        <div className="empty">Đang tải…</div>
      ) : !running ? (
        <div className="empty">
          <div className="stack">
            <div>Planner của {group ? `nhóm ${selected}` : selected} chưa chạy.</div>
            <button className="primary" disabled={busy} onClick={startPlanner}>
              {busy ? "Đang mở…" : "Mở planner"}
            </button>
          </div>
        </div>
      ) : (
        <Terminal key={selected} target={{ session: "planner", window: selected }} />
      )}
    </div>
  );
}

// ---------- Workers ----------
/** Gom theo dự án, giữ thứ tự dự án trong projects.conf; mục không rõ dự án xếp cuối. */
function groupByProject<T>(items: T[], projectOf: (item: T) => string, order: string[]) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = projectOf(item);
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  const rank = (k: string) => (k ? (order.includes(k) ? order.indexOf(k) : order.length) : order.length + 1);
  return [...groups.entries()].sort((a, b) => rank(a[0]) - rank(b[0]) || a[0].localeCompare(b[0]));
}

function WorkersTab({ state }: { state: AppState }) {
  const [logs, setLogs] = useState<WorkerLog[]>([]);
  const [filter, setFilter] = useState(() => localStorage.getItem("ahq-workers-project") || "");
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

  const projectNames = state.projects.map((p) => p.name);
  const groups = activeGroups(state.groups, projectNames);
  const shown = logs.filter((l) => inFilter(filter, l.task?.project, groups));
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
        <div className="filter-bar">
          <ProjectSelect
            value={filter}
            onChange={(p) => {
              setFilter(p);
              localStorage.setItem("ahq-workers-project", p);
            }}
            projects={projectNames}
            groups={groups}
            allLabel="Tất cả dự án"
            note={(p) => {
              const n = logs.filter((l) => l.running && inFilter(p, l.task?.project, groups)).length;
              return n ? `${n} đang chạy` : "";
            }}
          />
        </div>
        {shown.length === 0 && <div className="empty small">Chưa có worker nào{filter ? ` của ${filterName(filter)}` : ""}.</div>}
        {groupByProject(shown, (l) => l.task?.project ?? "", projectNames).map(([project, items]) => {
          const running = items.filter((l) => l.running).length;
          return (
            <ProjectGroup
              key={project || "none"}
              project={project}
              // Worker đang chạy lên đầu, còn lại giữ thứ tự mới nhất trước
              items={[...items].sort((a, b) => Number(b.running) - Number(a.running))}
              limit={5}
              store="workers"
              keep={(l) => l.key === selected}
              subtitle={
                <>
                  {items.length} log
                  {running > 0 && <span className="epic-group-active"> · {running} đang chạy</span>}
                </>
              }
              render={(l) => (
                <button key={l.key} className={l.key === selected ? "row worker active" : "row worker"} onClick={() => setSelected(l.key)}>
                  <div className="worker-line">
                    <span className={l.running ? "dot on" : "dot"} />
                    <b>{l.key}</b>
                    <ModelBadge model={l.task?.model} effort={l.task?.effort} runModel={l.task?.run_model} />
                  </div>
                  {l.task && <div className="worker-name">{l.task.name}</div>}
                  <div className="muted small">
                    {l.task ? `${l.task.status} · ` : ""}
                    {new Date(l.modified).toLocaleString("vi-VN")}
                  </div>
                </button>
              )}
            />
          );
        })}
      </aside>
      <section className="detail">
        {selected ? (
          <>
            <header className="toolbar drag">
              <h2>{selected}</h2>
              <ProjectTag name={current?.task?.project} />
              <ModelBadge model={current?.task?.model} effort={current?.task?.effort} runModel={current?.task?.run_model} />
              <span className="muted ellipsis">
                {current?.running ? "đang chạy" : "đã dừng"}
                {current?.task ? ` · ${current.task.status} · ${current.task.name}` : ""}
              </span>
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
const CORE = ["Planner (tmux)", "Workers (tmux)", "Dispatcher (launchd)"];

function SystemTab() {
  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [busy, setBusy] = useState<Action | null>(null);
  const [output, setOutput] = useState("");
  const refresh = useCallback(() => api.status().then(setStatus), []);
  useInterval(refresh, 5000);

  const runAction = async (action: Action) => {
    if (
      action === "stop" &&
      !confirm(
        "Tạm dừng hệ thống?\n\n- Dispatcher không giao task mới\n- Đóng planner và mọi worker\n- Task đang làm dở chuyển về Resume để làm tiếp khi bấm Start",
      )
    )
      return;
    setBusy(action);
    setOutput("");
    try {
      const result = await api.run(action);
      setOutput(`${result.output || "(không có output)"}${result.code ? `\n\n[exit ${result.code}]` : ""}`);
    } catch (e) {
      setOutput(message(e));
    } finally {
      setBusy(null);
      refresh();
    }
  };

  // Một trạng thái tổng: đã tạm dừng / đang chạy / chưa chạy đủ (thiếu planner, worker hoặc launchd)
  const missing = (status?.services ?? []).filter((s) => CORE.includes(s.name) && !s.ok);
  const state = !status ? "loading" : status.paused ? "paused" : missing.length ? "partial" : "running";
  const workers = status?.workerWindows.length ?? 0;
  const headline = {
    loading: { icon: "…", title: "Đang kiểm tra…", text: "" },
    running: {
      icon: "●",
      title: "Đang chạy",
      text: `${workers} worker đang làm · planner: ${status?.plannerWindows.join(", ") || "-"}`,
    },
    paused: {
      icon: "■",
      title: "Đã tạm dừng",
      text: "Dispatcher không giao task mới, planner và worker đã đóng. Bấm Start để chạy lại.",
    },
    partial: {
      icon: "▲",
      title: "Chưa chạy đủ",
      text: `Thiếu: ${missing.map((s) => s.name).join(", ")}. Bấm Start để mở lại.`,
    },
  }[state];

  return (
    <div className="page scroll">
      <header className="toolbar drag">
        <h1>Hệ thống</h1>
      </header>

      <section className={`system-state ${state}`}>
        <div className="system-headline">
          <span className="system-icon">{headline.icon}</span>
          <div>
            <div className="system-title">{headline.title}</div>
            {headline.text && <div className="muted">{headline.text}</div>}
          </div>
          <div className="grow" />
          {state === "running" ? (
            <button className="danger" disabled={!!busy} onClick={() => runAction("stop")} title="Tạm dừng: không giao task mới, đóng planner và worker">
              {busy === "stop" ? "Đang dừng…" : "Dừng"}
            </button>
          ) : (
            state !== "loading" && (
              <>
                {state === "partial" && (
                  <button className="danger" disabled={!!busy} onClick={() => runAction("stop")}>
                    {busy === "stop" ? "Đang dừng…" : "Dừng"}
                  </button>
                )}
                <button className="primary" disabled={!!busy} onClick={() => runAction("start")} title="Mở planner, worker và cho dispatcher giao task">
                  {busy === "start" ? "Đang chạy…" : "Start"}
                </button>
              </>
            )
          )}
        </div>
        {state === "running" && <DispatcherControl onRan={refresh} />}
      </section>

      {output && <pre className="output">{output}</pre>}

      <h2 className="section-title">Chi tiết</h2>
      <div className="cards">
        {(status?.services ?? []).map((s) => (
          <div key={s.name} className={s.ok ? "card ok" : "card bad"}>
            <div className="card-title">
              <span className={s.ok ? "svc-icon ok" : "svc-icon bad"}>
                <Icon name={serviceIcon(s.name)} size={18} />
              </span>
              {s.name}
              <span className={s.ok ? "pill ok" : "pill warn"}>{s.ok ? "Tốt" : "Cần xem"}</span>
            </div>
            <div className="muted">{s.detail}</div>
          </div>
        ))}
      </div>

      <div className="actions">
        <button disabled={!!busy} onClick={() => runAction("install")} title="Kiểm tra công cụ, tạo lại tác vụ nền, chép skill">
          {busy === "install" ? "Đang cài…" : "Cài lại"}
        </button>
      </div>

      <h2>agent-hq.log</h2>
      <pre className="output tall">{status?.log || "(trống)"}</pre>
    </div>
  );
}

// ---------- Settings ----------
function SettingsTab({ state, setState }: { state: AppState; setState: (s: AppState) => void }) {
  const models = useModels();
  const [config, setConfig] = useState(state.config);
  const [projects, setProjects] = useState<Project[]>(state.projects);
  const [groups, setGroups] = useState<Group[]>(state.groups);
  // where: phần đã bấm Lưu (thông báo hiện thêm cạnh nút của phần đó)
  const [notice, setNotice] = useState<{ ok: boolean; text: string; where?: "projects" | "groups" } | null>(null);
  const [busy, setBusy] = useState(false);
  // App làm mới state định kỳ: chỉ nạp lại phần người dùng chưa sửa, để dòng dự án đang nhập không bị xóa
  const synced = useRef(state);
  useEffect(() => {
    const prev = synced.current;
    const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
    setConfig((c) => (same(c, prev.config) ? state.config : c));
    setProjects((p) => (same(p, prev.projects) ? state.projects : p));
    setGroups((g) => (same(g, prev.groups) ? state.groups : g));
    synced.current = state;
  }, [state]);

  const act = async (fn: () => Promise<AppState | void>, done: string, where?: "projects" | "groups") => {
    setBusy(true);
    setNotice(null);
    try {
      const next = await fn();
      if (next) {
        synced.current = next;
        setConfig(next.config);
        setProjects(next.projects);
        setGroups(next.groups);
        setState(next);
      }
      setNotice({ ok: true, text: done, where });
    } catch (e) {
      setNotice({ ok: false, text: message(e), where });
    } finally {
      setBusy(false);
    }
  };
  const editGroup = (i: number, patch: Partial<Group>) =>
    setGroups((gs) => gs.map((g, j) => (j === i ? { ...g, ...patch } : g)));
  const savedNames = state.projects.map((p) => p.name);
  const groupProblems = groupErrors(groups, savedNames);
  const savedGroupOf = (name: string) => activeGroups(state.groups, savedNames).find((g) => g.projects.includes(name))?.name;
  // Dự án đã lưu đang chờ xác nhận xóa (dòng mới chưa lưu thì bỏ khỏi bảng luôn)
  const [removing, setRemoving] = useState<string | null>(null);
  const [deleteTasks, setDeleteTasks] = useState(false);
  const [removeOutput, setRemoveOutput] = useState("");
  const removeProject = async () => {
    if (!removing) return;
    setBusy(true);
    setNotice(null);
    setRemoveOutput("");
    try {
      const result = await api.removeProject(removing, deleteTasks);
      setState(result.state);
      setRemoveOutput(result.output);
      setNotice({ ok: true, text: `Đã xóa dự án ${removing}`, where: "projects" });
      setRemoving(null);
    } catch (e) {
      setNotice({ ok: false, text: message(e), where: "projects" });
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
      {notice && !notice.where && <div className={notice.ok ? "notice ok" : "notice bad"}>{notice.text}</div>}

      {!state.hqValid && <div className="notice bad">Không thấy phần chạy của Agent HQ ở {state.hqDir}. Cài lại app.</div>}

      {state.hqValid && (
        <>
          <section className="panel">
            <h2>Board</h2>
            <BoardChooser
              api={api}
              state={state}
              onDone={(s) => {
                setState(s);
                setNotice({ ok: true, text: "Đã nối board" });
              }}
            />
          </section>

          <section className="panel">
            <h2>Công cụ và tài khoản</h2>
            <ToolsPanel api={api} Terminal={Terminal} />
          </section>

          <section className="panel">
            <h2>config.env</h2>
            {!state.configExists && <p className="muted">Chưa có config.env; lưu sẽ tạo từ config.example.env.</p>}
            <div className="form">
              {CONFIG_FIELDS.filter((field) => !field.own).map((field) => {
                // Model: lấy theo máy (tên model thật). Codex bật bằng công tắc WORKER_PROVIDER, không chọn ở đây.
                const f =
                  field.key === "DEFAULT_MODEL" || field.key === "PLANNER_MODEL"
                    ? { ...field, options: modelOptions(models, false) }
                    : field;
                return (
                <label key={f.key}>
                  <span>
                    {f.label} <code>{f.key}</code>
                  </span>
                  {f.options ? (
                    <select
                      value={config[f.key] ?? ""}
                      onChange={(e) => setConfig({ ...config, [f.key]: e.target.value })}
                    >
                      {!f.options.some((o) => o.value === (config[f.key] ?? "")) && (
                        // Giữ giá trị đang có trong config.env dù không nằm trong danh sách
                        <option value={config[f.key] ?? ""}>
                          {config[f.key] ? `${config[f.key]} (hiện tại)` : (f.unset ?? "(chưa đặt)")}
                        </option>
                      )}
                      {f.options.map((o) => (
                        <option key={o.value} value={o.value} title={o.title}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      type={f.secret ? "password" : "text"}
                      value={config[f.key] ?? ""}
                      placeholder={f.secret ? "dán giá trị mới để đổi" : ""}
                      onFocus={(e) => f.secret && config[f.key] === "•••" && e.target.select()}
                      onChange={(e) => setConfig({ ...config, [f.key]: e.target.value })}
                      spellCheck={false}
                    />
                  )}
                </label>
                );
              })}
            </div>
            <button className="primary" disabled={busy} onClick={() => act(() => api.saveConfig(config), "Đã lưu config.env")}>
              Lưu cấu hình
            </button>
          </section>

          <DiscordPanel api={api} />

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
                      <button
                        className="danger"
                        disabled={busy}
                        onClick={() => {
                          const g = savedGroupOf(p.name);
                          if (g) {
                            setNotice({
                              ok: false,
                              text: `Dự án ${p.name} đang thuộc nhóm ${g}: bỏ khỏi nhóm ở mục Nhóm dự án bên dưới trước`,
                              where: "projects",
                            });
                          } else if (state.projects.some((s) => s.name === p.name)) {
                            setRemoving(p.name);
                            setDeleteTasks(false);
                            setRemoveOutput("");
                          } else setProjects(projects.filter((_, j) => j !== i));
                        }}
                      >
                        Xóa
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {removing && (
              <div className="remove-project">
                <b>Xóa dự án {removing}?</b>
                <p className="muted">
                  Đóng planner, xóa worktree và file state của dự án, cất <code>plans/{removing}.md</code> vào{" "}
                  <code>plans/archive/</code>, bỏ khỏi projects.conf và xóa trên board. Thư mục repo và nhánh trên GitHub giữ
                  nguyên. Không xóa được khi còn worker đang chạy task của dự án.
                </p>
                <label className="radio">
                  <input type="radio" checked={!deleteTasks} onChange={() => setDeleteTasks(false)} />
                  Giữ task trên board để tra cứu (task còn mở chuyển sang Cancelled)
                </label>
                <label className="radio">
                  <input type="radio" checked={deleteTasks} onChange={() => setDeleteTasks(true)} />
                  Xóa hẳn mọi task của dự án trên board (kèm log)
                </label>
                <div className="inline">
                  <button className="danger" disabled={busy} onClick={removeProject}>
                    {busy ? "Đang xóa…" : `Xóa ${removing}`}
                  </button>
                  <button disabled={busy} onClick={() => setRemoving(null)}>
                    Thôi
                  </button>
                </div>
              </div>
            )}
            {removeOutput && <pre className="output">{removeOutput}</pre>}
            <div className="inline">
              <button onClick={() => setProjects([...projects, { name: "", path: "", branch: "main", test: "" }])}>
                + Thêm dự án
              </button>
              <button
                className="primary"
                disabled={busy}
                onClick={() => act(() => api.saveProjects(projects), "Đã lưu projects.conf và đồng bộ lên board", "projects")}
              >
                Lưu dự án
              </button>
            </div>
            {notice?.where === "projects" && <div className={notice.ok ? "notice ok" : "notice bad"}>{notice.text}</div>}
            <p className="muted">Sau khi thêm dự án, vào Hệ thống bấm Start để mở cửa sổ planner cho dự án đó.</p>
          </section>

          <section className="panel">
            <h2>Nhóm dự án (planner chung)</h2>
            <p className="muted">
              Nhiều repo riêng (ví dụ app và server) dùng chung một planner để làm tính năng cần sửa cả hai phía. Mỗi dự án vẫn
              có task, epic, nhánh và PR riêng. Lưu xong, planner riêng của các dự án trong nhóm được đóng và planner của nhóm
              được mở (khi hệ thống đang chạy). Chỉ chọn được dự án đã lưu ở trên.
            </p>
            {groups.length > 0 && (
              <table className="projects groups">
                <thead>
                  <tr>
                    <th>Tên nhóm</th>
                    <th>Dự án trong nhóm</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {groups.map((g, i) => (
                    <tr key={i}>
                      <td>
                        <input value={g.name} placeholder="vd: shop" onChange={(e) => editGroup(i, { name: e.target.value })} />
                      </td>
                      <td>
                        <div className="group-members">
                          {/* Thêm cả tên không còn trong projects.conf (sửa tay groups.conf) để bỏ chọn được */}
                          {[...savedNames, ...g.projects.filter((n) => !savedNames.includes(n))].map((name) => (
                            <label key={name} className="check">
                              <input
                                type="checkbox"
                                checked={g.projects.includes(name)}
                                onChange={(e) =>
                                  editGroup(i, {
                                    projects: e.target.checked
                                      ? savedNames.filter((n) => n === name || g.projects.includes(n))
                                      : g.projects.filter((n) => n !== name),
                                  })
                                }
                              />
                              {name}
                            </label>
                          ))}
                        </div>
                      </td>
                      <td>
                        <button className="danger" disabled={busy} onClick={() => setGroups(groups.filter((_, j) => j !== i))}>
                          Xóa
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {groupProblems.length > 0 && (
              <ul className="group-problems">
                {groupProblems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            )}
            <div className="inline">
              <button onClick={() => setGroups([...groups, { name: "", projects: [] }])}>+ Thêm nhóm</button>
              <button
                className="primary"
                disabled={busy || groupProblems.length > 0}
                onClick={() => act(() => api.saveGroups(groups), "Đã lưu groups.conf, cập nhật cửa sổ planner", "groups")}
              >
                Lưu nhóm
              </button>
            </div>
            {notice?.where === "groups" && <div className={notice.ok ? "notice ok" : "notice bad"}>{notice.text}</div>}
          </section>
        </>
      )}
    </div>
  );
}

/** Giao diện lỗi thì báo và cho mở lại, không để màn hình trống. */
class ErrorScreen extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="loading">
        <p>Giao diện gặp lỗi. Planner và worker vẫn chạy bình thường.</p>
        <pre className="output">{error.stack || error.message}</pre>
        <button className="primary" onClick={() => this.setState({ error: null })}>
          Mở lại
        </button>
      </div>
    );
  }
}

createRoot(document.getElementById("root")!).render(
  <ErrorScreen>
    <App />
  </ErrorScreen>,
);
