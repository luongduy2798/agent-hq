import {
  type BrowserWindow,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  Menu,
  ipcMain,
  Notification,
  Tray,
  WebContentsView,
  app,
  nativeImage,
  shell,
  systemPreferences,
} from "electron";
import { existsSync, closeSync, openSync, readFileSync, readSync, readdirSync, statSync, statfsSync } from "node:fs";
import { join } from "node:path";
import type { Action, BoardSummary, Bounds, ClaudeUsage, TaskBrief } from "../shared/types";
import { spawn } from "node:child_process";
import { childEnv, hqDir, readConfig } from "./hq";
import { command } from "./wsl";

// ---------- Embedded board ----------
// The board refuses iframes (X-Frame-Options DENY), so it runs in its own view
// laid over the renderer's board area. Its login lives in a persistent partition.
let view: WebContentsView | null = null;
let loadedUrl = "";

function boardUrl() {
  return (readConfig().AHQ_URL || "").replace(/\/$/, "");
}

function sameOrigin(url: string) {
  try {
    return new URL(url).origin === new URL(boardUrl()).origin;
  } catch {
    return false;
  }
}

// ---------- Secure Input ----------
// Con trỏ ở ô mật khẩu thì Chromium bật Secure Input của macOS: không app nào khác đọc được phím,
// bộ gõ như EVKey không bỏ dấu được. WebContentsView không tự nhả khi app ra nền, cũng không nhả
// khi ô mật khẩu biến mất. Chỉ nhả được lúc cửa sổ còn đang có focus, bằng cách đưa focus sang
// cửa sổ chính, nên phải làm ngay TRƯỚC khi app rời đi (sự kiện blur của Electron là đã muộn).
let host: BrowserWindow | null = null;
let passwordFocused = false;
/** Đã vào ô mật khẩu mà chưa chắc đã nhả (rời ô mật khẩu thôi thì chưa nhả). */
let maybeHeld = false;
/** Rời app lúc đang ở board: quay lại thì trả con trỏ về board. */
let refocusBoard = false;

/** Gọi trước khi app ra nền, cửa sổ bị ẩn hoặc thu nhỏ. */
export function releaseSecureInput() {
  // Cửa sổ đang ẩn thì bỏ qua: focus() sẽ làm nó hiện lại
  if (!maybeHeld || !view || !host?.isVisible() || host.isMinimized()) return;
  refocusBoard = view.webContents.isFocused() || refocusBoard;
  host.webContents.focus();
  maybeHeld = passwordFocused;
}

/** Nhả khi app đang ở trước: đưa focus ra ngoài một nhịp rồi trả lại cho board. */
function bounceFocus(back: boolean) {
  if (!view || !host?.isFocused()) return;
  host.webContents.focus();
  maybeHeld = passwordFocused;
  if (!back) return;
  // Trả lại ngay thì Chromium vẫn tưởng còn ở ô mật khẩu và bật lại
  setTimeout(() => {
    if (view?.getVisible() && host?.isFocused()) view.webContents.focus();
  }, 150);
}

function watchSecureInput(win: BrowserWindow) {
  host = win;
  if (process.platform !== "darwin") return;
  for (const event of [
    "NSApplicationWillResignActiveNotification",
    "NSApplicationWillHideNotification",
    "NSWindowWillMiniaturizeNotification",
  ])
    systemPreferences.subscribeLocalNotification(event, releaseSecureInput);
  win.on("focus", () => {
    if (!maybeHeld && !refocusBoard) return;
    bounceFocus(refocusBoard || !!view?.webContents.isFocused());
    refocusBoard = false;
  });
}

function passwordChanged(on: boolean) {
  passwordFocused = on;
  if (on) maybeHeld = true;
  // App đang ở nền thì để lúc quay lại: gọi focus() lúc đó sẽ kéo app lên trước
  else if (maybeHeld) bounceFocus(!!view?.webContents.isFocused());
}

interface BoardHooks {
  /** Chạy dispatcher ngay (nút trên board khi nhúng trong app). */
  dispatch(): Promise<{ code: number; output: string }>;
  /** Board đã báo hỗ trợ chạy trong app (true) hoặc vừa tải lại trang (false). */
  embedded(on: boolean): void;
}

export function attachBoard(win: BrowserWindow, hooks: BoardHooks) {
  view = new WebContentsView({
    webPreferences: {
      partition: "persist:board",
      sandbox: true,
      contextIsolation: true,
      preload: join(__dirname, "board-preload.cjs"),
    },
  });
  // Chỉ nhận lời gọi từ chính view board, khi trang đang ở origin của board
  const fromBoard = (event: IpcMainEvent | IpcMainInvokeEvent) =>
    !!view && event.sender === view.webContents && sameOrigin(event.senderFrame?.url ?? "");
  ipcMain.on("boardview:ready", (event) => {
    if (fromBoard(event)) hooks.embedded(true);
  });
  ipcMain.on("boardview:external", (event) => {
    if (fromBoard(event)) void openBoardExternal();
  });
  ipcMain.on("boardview:password", (event, on) => {
    if (view && event.sender === view.webContents) passwordChanged(on === true);
  });
  ipcMain.handle("boardview:dispatch", (event) => {
    if (!fromBoard(event)) throw new Error("forbidden");
    return hooks.dispatch();
  });
  view.setBackgroundColor("#14110f");
  view.setVisible(false);
  win.contentView.addChildView(view);
  watchSecureInput(win);
  const contents = view.webContents;
  contents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  // Trang mới tải: chờ board báo lại, bản board cũ không báo thì app giữ thanh công cụ của nó
  contents.on("did-start-navigation", (details) => {
    if (!details.isMainFrame || details.isSameDocument) return;
    hooks.embedded(false);
    passwordChanged(false);
  });
  contents.on("will-navigate", (event, url) => {
    if (!sameOrigin(url)) {
      event.preventDefault();
      if (/^https?:/.test(url)) shell.openExternal(url);
    }
  });
}

/** Board chạy trên máy: không ai biết mật khẩu, app lấy link vào một lần. Board trên server không mở đường này (404)
 *  thì trả địa chỉ thường, người dùng tự đăng nhập. */
async function entryUrl() {
  const url = boardUrl();
  const { AHQ_TOKEN } = readConfig();
  if (!url || !AHQ_TOKEN || new URL(url).hostname !== "127.0.0.1") return url;
  try {
    const response = await fetch(`${url}/api/app-login`, {
      method: "POST",
      headers: { Authorization: `Bearer ${AHQ_TOKEN}` },
      signal: AbortSignal.timeout(5000),
    });
    const path = response.ok ? ((await response.json()) as { path?: string }).path : "";
    return path?.startsWith("/app-login/") ? url + path : url;
  } catch {
    return url;
  }
}
let retry: NodeJS.Timeout | undefined;
async function load() {
  clearTimeout(retry);
  const url = boardUrl();
  loadedUrl = url;
  const entry = await entryUrl();
  if (loadedUrl === url)
    view?.webContents.loadURL(entry).catch((error) => {
      // Board chưa lên (vừa bật máy, vừa cập nhật) hoặc mất mạng: tự mở lại, không để trang trắng
      if ((error as { code?: string }).code !== "ERR_ABORTED" && loadedUrl === url) retry = setTimeout(() => void load(), 3000);
    });
}

export function setBoardBounds(bounds: Bounds | null) {
  if (!view) return;
  if (!bounds || bounds.width < 10 || bounds.height < 10) {
    view.setVisible(false);
    return;
  }
  const url = boardUrl();
  if (url && url !== loadedUrl) void load();
  view.setBounds({
    x: Math.round(bounds.x),
    y: Math.round(bounds.y),
    width: Math.round(bounds.width),
    height: Math.round(bounds.height),
  });
  view.setVisible(true);
}

export function reloadBoard() {
  if (!view) return;
  const url = boardUrl();
  // Board trên máy: luôn vào lại bằng link mới, phiên cũ có thể đã hết hạn
  if (url && (url !== loadedUrl || url.startsWith("http://127.0.0.1:"))) void load();
  else view.webContents.reload();
}

export async function openBoardExternal() {
  const url = await entryUrl();
  if (url) shell.openExternal(url);
}

// ---------- Poller, notifications, tray ----------
interface Task {
  key: string;
  name: string;
  project: string;
  status: string;
  question: string;
}

// Danh sách mọi task (kể cả Done) cho tab Workers; lưu tạm 10 giây vì tab hỏi mỗi 5 giây
let taskCache: { at: number; tasks: TaskBrief[] } | null = null;
export async function fetchTasks(): Promise<TaskBrief[]> {
  if (taskCache && Date.now() - taskCache.at < 10000) return taskCache.tasks;
  const { AHQ_URL, AHQ_TOKEN } = readConfig();
  if (!AHQ_URL || !AHQ_TOKEN) return [];
  const response = await fetch(`${AHQ_URL.replace(/\/$/, "")}/api/tasks`, {
    headers: { Authorization: `Bearer ${AHQ_TOKEN}`, "X-AHQ-Actor": "app" },
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const tasks = ((await response.json()) as TaskBrief[]).map(({ key, name, project, status, model, effort, run_model }) => ({
    key,
    name,
    project,
    status,
    model: model || "",
    effort: effort || "",
    run_model: run_model || "",
  }));
  taskCache = { at: Date.now(), tasks };
  return tasks;
}

export async function fetchPrefixes(extra = ""): Promise<Record<string, string> | null> {
  const { AHQ_URL, AHQ_TOKEN } = readConfig();
  if (!AHQ_URL || !AHQ_TOKEN) return null;
  try {
    const response = await fetch(`${AHQ_URL.replace(/\/$/, "")}/api/prefixes?for=${encodeURIComponent(extra)}`, {
      headers: { Authorization: `Bearer ${AHQ_TOKEN}`, "X-AHQ-Actor": "app" },
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) return null;
    return Object.fromEntries(((await response.json()) as { planner: string; prefix: string }[]).map((p) => [p.planner, p.prefix]));
  } catch {
    return null;
  }
}

let lastSummary: BoardSummary | null = null;
let seen: Set<string> | null = null;
let tray: Tray | null = null;

// Usage Claude của cả tài khoản: worker Claude chạy stream-json ghi dòng rate_limit_event vào logs/<mã task>.jsonl.
// Chỉ đọc file trên máy, không gọi Claude nên không tốn token. Lấy dòng cuối trong vài log mới nhất.
function tailText(file: string, bytes: number): string {
  const size = statSync(file).size;
  const len = Math.min(size, bytes);
  const buf = Buffer.alloc(len);
  const fd = openSync(file, "r");
  try {
    readSync(fd, buf, 0, len, size - len);
  } finally {
    closeSync(fd);
  }
  return buf.toString("utf8");
}

let usageAsked = 0;
function refreshUsage(hq: string) {
  if (Date.now() - usageAsked < 5 * 60 * 1000) return;
  usageAsked = Date.now();
  try {
    const cmd = command("/bin/bash", [join(hq, "bin/ahq"), "usage", "--refresh"], hq, childEnv());
    spawn(cmd.file, cmd.args, {
      cwd: cmd.cwd,
      env: cmd.env,
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    }).unref();
  } catch {
    // thử lại ở lượt sau
  }
}

function readClaudeUsage(): ClaudeUsage | undefined {
  const hq = hqDir();
  let usage: ClaudeUsage | undefined;
  type Win = { utilization?: number; resetsAt?: number };
  const win = (x?: Win) =>
    x && typeof x.utilization === "number" ? { pct: Math.round(x.utilization * 100), resetsAt: x.resetsAt || 0 } : undefined;
  const fromWindows = (w: { five_hour?: Win; seven_day?: Win }, at: number): ClaudeUsage => ({
    fiveHour: win(w.five_hour),
    sevenDay: win(w.seven_day),
    at,
  });
  // worker-run ghi quota của lần chạy Claude gần nhất ở đây (log thô bị xóa khi dọn epic)
  try {
    const saved = JSON.parse(readFileSync(join(hq, "state", "claude-usage.json"), "utf8"));
    if (saved?.windows && saved.at) usage = fromWindows(saved.windows, saved.at);
  } catch {
    // chưa có worker Claude nào chạy từ bản này
  }
  // Chưa có hoặc cũ hơn 15 phút (không có worker Claude nào chạy): hỏi lại ở nền, lần làm mới sau sẽ thấy số mới
  if (!usage || Date.now() / 1000 - usage.at > 15 * 60) refreshUsage(hq);
  // Dự phòng khi chưa có file trên: log thô còn sót lại
  if (!usage) try {
    const dir = join(hq, "logs");
    const files = readdirSync(dir)
      .filter((f) => f.endsWith(".jsonl"))
      .map((f) => ({ file: join(dir, f), mtime: statSync(join(dir, f)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime)
      .slice(0, 5);
    for (const { file, mtime } of files) {
      const lines = tailText(file, 512 * 1024).split("\n");
      for (let i = lines.length - 1; i >= 0 && !usage; i--) {
        if (!lines[i].includes('"rate_limit_event"')) continue;
        try {
          const w = JSON.parse(lines[i]).rate_limit_info?.unifiedWindows;
          if (!w) continue;
          usage = fromWindows(w, Math.floor(mtime / 1000));
        } catch {
          // dòng bị cắt ở đầu đoạn đọc
        }
      }
      if (usage) break;
    }
  } catch {
    // chưa có thư mục logs
  }
  try {
    const until = Number(readFileSync(join(hq, "state", "claude-limit"), "utf8").split("\n")[0]);
    if (until > Date.now() / 1000) usage = { ...(usage || { at: 0 }), limitedUntil: until };
  } catch {
    // không bị giới hạn
  }
  return usage;
}

export async function fetchSummary(): Promise<BoardSummary> {
  return { ...(await fetchBoardSummary()), usage: readClaudeUsage(), disk: readDisk(), loggedOut: existsSync(join(hqDir(), "state/claude-logout")), alerts: readAlerts() };
}

function readAlerts(): BoardSummary["alerts"] {
  const dir = join(hqDir(), "state/alerts");
  try {
    return readdirSync(dir)
      .filter((key) => !key.startsWith("."))
      .map((key) => ({ key, text: readFileSync(join(dir, key), "utf8").trim() }));
  } catch {
    return [];
  }
}

/** Dung lượng trống của ổ chứa agent-hq (worktree, node_modules, build của worker đều nằm ở đây). Ngưỡng low khớp
 *  DISK_MIN_MB của bin/ahq: dưới mức đó ahq pr không push, tự merge không tạo task sửa. */
const DISK_LOW_MB = 2048;
const DISK_WARN_MB = 5120;
function readDisk(): BoardSummary["disk"] {
  try {
    const s = statfsSync(hqDir());
    const freeMb = Math.floor((s.bavail * s.bsize) / 1048576);
    return { freeMb, low: freeMb < DISK_LOW_MB, warn: freeMb < DISK_WARN_MB };
  } catch {
    return undefined;
  }
}

async function fetchBoardSummary(): Promise<BoardSummary> {
  const { AHQ_URL, AHQ_TOKEN } = readConfig();
  if (!AHQ_URL || !AHQ_TOKEN)
    return { ok: false, error: "Chưa đặt AHQ_URL/AHQ_TOKEN", needs: [], failed: [], running: 0, review: 0 };
  try {
    const response = await fetch(`${AHQ_URL.replace(/\/$/, "")}/api/tasks?open=1`, {
      headers: { Authorization: `Bearer ${AHQ_TOKEN}`, "X-AHQ-Actor": "app" },
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const tasks = (await response.json()) as Task[];
    return {
      ok: true,
      needs: tasks
        .filter((t) => t.status === "Needs approval")
        .map((t) => ({ key: t.key, name: t.name, project: t.project, question: t.question || "" })),
      failed: tasks.filter((t) => t.status === "Failed").map((t) => ({ key: t.key, name: t.name })),
      running: tasks.filter((t) => t.status === "In progress").length,
      review: tasks.filter((t) => t.status === "Review").length,
    };
  } catch (error) {
    return { ok: false, error: (error as Error).message, needs: [], failed: [], running: 0, review: 0 };
  }
}

interface PollerHooks {
  show(tab: string): void;
  broadcast(summary: BoardSummary): void;
  action(action: Action): void;
}

export function startPoller(hooks: PollerHooks) {
  // macOS hiện chữ AHQ trên thanh menu; Windows, Linux không hiện chữ nên phải có hình
  tray = new Tray(process.platform === "darwin" ? nativeImage.createEmpty() : appIcon().resize({ width: 32, height: 32, quality: "best" }));
  tray.setTitle("AHQ");
  tray.setToolTip("Agent HQ");
  if (process.platform !== "darwin") tray.on("click", () => hooks.show("board"));
  updateTray(hooks);
  const tick = async () => {
    const summary = await fetchSummary();
    if (summary.ok) notifyNew(summary, hooks);
    lastSummary = summary;
    hooks.broadcast(summary);
    updateTray(hooks);
  };
  tick();
  setInterval(tick, 30000);
  return tick;
}

export const currentSummary = () => lastSummary;
export const appIcon = () => nativeImage.createFromPath(join(__dirname, "icon.png"));

const gb = (mb: number) => (Math.floor(mb / 102.4) / 10).toLocaleString("vi-VN");

function notifyNew(summary: BoardSummary, hooks: PollerHooks) {
  const items = [
    ...summary.needs.map((t) => ({ id: `q:${t.key}:${t.question}`, title: `${t.key} cần trả lời`, body: `${t.name}\n${t.question}` })),
    ...summary.failed.map((t) => ({ id: `f:${t.key}`, title: `${t.key} lỗi`, body: t.name })),
    ...(summary.alerts ?? []).map((a) => ({ id: `a:${a.key}`, title: "Agent HQ cần bạn", body: a.text })),
    ...(summary.disk?.low
      ? [
          {
            id: "disk:low",
            title: "Ổ đĩa đầy",
            body: `Còn ${gb(summary.disk.freeMb)} GB trống: worker, test, build và tạo PR sẽ lỗi. Dọn đĩa (cần trên 2 GB) rồi bấm Thử lại ở tab Epic.`,
          },
        ]
      : []),
  ];
  const first = seen === null;
  const next = new Set(items.map((i) => i.id));
  if (!first && Notification.isSupported())
    for (const item of items)
      if (!seen!.has(item.id)) {
        const note = new Notification({ title: item.title, body: item.body.slice(0, 200) });
        note.on("click", () => hooks.show("board"));
        note.show();
      }
  seen = next;
}

function updateTray(hooks: PollerHooks) {
  if (!tray) return;
  const s = lastSummary;
  const waiting = s?.needs.length ?? 0;
  const failed = s?.failed.length ?? 0;
  tray.setTitle(waiting ? `AHQ ❓${waiting}` : failed ? `AHQ ⚠${failed}` : s?.disk?.low ? "AHQ 💾" : "AHQ");
  if (app.dock) app.dock.setBadge(waiting ? String(waiting) : "");
  const questions = (s?.needs ?? []).slice(0, 10).map((t) => ({
    label: `${t.key} · ${t.name}`.slice(0, 60),
    click: () => hooks.show("board"),
  }));
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "Mở Agent HQ", click: () => hooks.show("board") },
      {
        label: s?.ok
          ? `${s.running} đang chạy · ${s.review} chờ review · ${waiting} câu hỏi`
          : `Board: ${s?.error ?? "đang tải…"}`,
        enabled: false,
      },
      ...(questions.length
        ? [{ type: "separator" as const }, { label: "Câu hỏi đang chờ", enabled: false }, ...questions]
        : []),
      { type: "separator" },
      { label: "Start (tmux + planner)", click: () => hooks.action("start") },
      { label: "Chạy task ngay", click: () => hooks.action("dispatch") },
      { label: "Stop", click: () => hooks.action("stop") },
      { type: "separator" },
      { label: "Thoát", role: "quit" },
    ]),
  );
}
