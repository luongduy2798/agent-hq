import {
  BrowserWindow,
  Notification,
  app,
  dialog,
  ipcMain,
  type IpcMainInvokeEvent,
  shell,
} from "electron";
import { homedir } from "node:os";
import { join } from "node:path";
import { type Action, CONFIG_FIELDS, type Project } from "../shared/types";
import {
  attachBoard,
  currentSummary,
  fetchSummary,
  openBoardExternal,
  reloadBoard,
  setBoardBounds,
  startPoller,
} from "./board";
import {
  appState,
  hqDir,
  isHq,
  readLog,
  run,
  runAction,
  setHqDir,
  systemStatus,
  workerLogs,
  writeConfig,
  writeProjects,
} from "./hq";
import {
  killAllTerminals,
  killTerminal,
  openTerminal,
  resizeTerminal,
  writeTerminal,
} from "./pty";

let win: BrowserWindow | null = null;
let quitting = false;
let refreshSummary: (() => Promise<void>) | null = null;

if (!app.requestSingleInstanceLock()) app.quit();

function show(tab?: string) {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  if (tab) win.webContents.send("navigate", tab);
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 560,
    title: "Agent HQ",
    titleBarStyle: "hiddenInset",
    backgroundColor: "#111316",
    show: false,
    webPreferences: {
      preload: join(__dirname, "preload.cjs"),
      contextIsolation: true,
      sandbox: false,
      nodeIntegration: false,
    },
  });
  win.loadFile(join(__dirname, "renderer/index.html"));
  win.once("ready-to-show", () => win?.show());
  win.on("close", (event) => {
    if (!quitting) {
      event.preventDefault();
      win?.hide();
    }
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (event) => event.preventDefault());
  attachBoard(win);
}

/** Only the app's own window may call into the main process. */
function guard<A extends unknown[], R>(
  handler: (event: IpcMainInvokeEvent, ...args: A) => R,
) {
  return (event: IpcMainInvokeEvent, ...args: A) => {
    if (!win || event.sender !== win.webContents) throw new Error("forbidden");
    return handler(event, ...args);
  };
}
function on<A extends unknown[]>(
  channel: string,
  handler: (...args: A) => void,
) {
  ipcMain.on(channel, (event, ...args) => {
    if (win && event.sender === win.webContents) handler(...(args as A));
  });
}

async function trayAction(action: Action) {
  const result = await runAction(action);
  new Notification({
    title: `Agent HQ: ${action} ${result.code === 0 ? "xong" : "lỗi"}`,
    body: result.output.split("\n").slice(-3).join("\n").slice(0, 200),
  }).show();
  refreshSummary?.();
}

function registerIpc() {
  ipcMain.handle("state:get", guard(() => appState()));
  ipcMain.handle(
    "state:chooseHq",
    guard(async () => {
      const result = await dialog.showOpenDialog(win!, {
        title: "Chọn thư mục agent-hq",
        defaultPath: hqDir(),
        properties: ["openDirectory"],
      });
      const dir = result.filePaths[0];
      if (!result.canceled && dir) {
        if (!isHq(dir))
          throw new Error(`${dir} không phải thư mục agent-hq (thiếu bin/ahq)`);
        setHqDir(dir);
      }
      return appState();
    }),
  );
  ipcMain.handle(
    "config:save",
    guard((_e, values: Record<string, string>) => {
      const changes: Record<string, string> = {};
      for (const field of CONFIG_FIELDS) {
        const value = values?.[field.key];
        if (typeof value !== "string") continue;
        if (field.secret && value === "•••") continue;
        changes[field.key] = value.trim();
      }
      writeConfig(changes);
      reloadBoard();
      refreshSummary?.();
      return appState();
    }),
  );
  ipcMain.handle(
    "projects:save",
    guard(async (_e, projects: Project[]) => {
      if (!Array.isArray(projects)) throw new Error("Dữ liệu không hợp lệ");
      await writeProjects(
        projects.map((p) => ({
          name: String(p.name ?? "").trim(),
          path: String(p.path ?? "").trim(),
          branch: String(p.branch ?? "").trim(),
          test: String(p.test ?? "").trim(),
        })),
      );
      await run("/bin/bash", [join(hqDir(), "bin/ahq"), "sync-projects"]);
      return appState();
    }),
  );
  ipcMain.handle(
    "projects:pickRepo",
    guard(async () => {
      const result = await dialog.showOpenDialog(win!, {
        title: "Chọn repo git của dự án",
        properties: ["openDirectory"],
      });
      const dir = result.filePaths[0];
      if (result.canceled || !dir) return null;
      return dir.startsWith(homedir() + "/") ? `~${dir.slice(homedir().length)}` : dir;
    }),
  );
  ipcMain.handle("system:status", guard(() => systemStatus()));
  ipcMain.handle(
    "system:run",
    guard(async (_e, action: Action) => {
      const result = await runAction(action);
      refreshSummary?.();
      return result;
    }),
  );
  ipcMain.handle(
    "workers:logs",
    guard(async () => {
      const windows = await run("tmux", ["list-windows", "-t", "workers", "-F", "#W"]);
      return workerLogs(windows.code === 0 ? windows.output.split("\n") : []);
    }),
  );
  ipcMain.handle("workers:read", guard((_e, key: string) => readLog(key)));
  ipcMain.handle(
    "board:summary",
    guard(async () => currentSummary() ?? (await fetchSummary())),
  );
  on("board:bounds", setBoardBounds);
  on("board:reload", reloadBoard);
  on("board:external", openBoardExternal);
  ipcMain.handle(
    "pty:open",
    guard((event, target, cols: number, rows: number) =>
      openTerminal(event.sender, target, cols, rows),
    ),
  );
  on("pty:write", writeTerminal);
  on("pty:resize", resizeTerminal);
  on("pty:kill", killTerminal);
}

app.whenReady().then(() => {
  app.setName("Agent HQ");
  registerIpc();
  createWindow();
  const tick = startPoller({
    show,
    broadcast: (summary) => win?.webContents.send("board:summary", summary),
    action: (action) => void trayAction(action),
  });
  refreshSummary = tick;
});

app.on("second-instance", () => show());
app.on("activate", () => show());
app.on("before-quit", () => {
  quitting = true;
  killAllTerminals();
});
// Agents keep running in tmux; the app stays in the menu bar until Quit.
app.on("window-all-closed", () => {});
