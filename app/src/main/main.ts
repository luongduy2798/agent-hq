import {
  BrowserWindow,
  Notification,
  app,
  dialog,
  ipcMain,
  type IpcMainInvokeEvent,
  shell,
} from "electron";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  type Action,
  type BoardChoice,
  CONFIG_FIELDS,
  type DiscordAction,
  type EpicAction,
  type EpicInfo,
  type Group,
  type Project,
  type ToolStatus,
  plannerNames,
} from "../shared/types";
import { createDiscord } from "./discord";
import { isCheckout, updateEngine } from "./engine";
import { checkConnection, installLocalBoard, localBoardEnv, parseConnection, refreshLocalBoard, testConnection } from "./local-board";
import { createUpdater } from "./update";
import {
  attachBoard,
  currentSummary,
  fetchSummary,
  fetchTasks,
  openBoardExternal,
  releaseSecureInput,
  reloadBoard,
  setBoardBounds,
  startPoller,
} from "./board";
import {
  appState,
  readConfig,
  readDiscordLinks,
  readGroups,
  readProjects,
  epicDiff,
  epicPr,
  epicPrepare,
  epicTry,
  epicCleanup,
  epicCheckFix,
  planFile,
  dispatcherInfo,
  epicWorktree,
  engineDir,
  hqDir,
  listEpics,
  machineModels,
  markSetupDone,
  nodeProgram,
  repoInfo,
  readLog,
  run,
  runAction,
  systemStatus,
  tmuxArgs,
  workerLogs,
  writeConfig,
  writeDiscordLinks,
  writeProjects,
  writeGroups,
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
    ...(process.platform === "darwin" ? { titleBarStyle: "hiddenInset" as const } : { autoHideMenuBar: true }),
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
      releaseSecureInput();
      win?.hide();
    }
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (event) => event.preventDefault());
  attachBoard(win, {
    dispatch: async () => {
      const result = await runAction("dispatch");
      refreshSummary?.();
      return result;
    },
    embedded: (on) => win?.webContents.send("board:embedded", on),
  });
}

// ---------- Discord ----------
const pauseFile = () => join(hqDir(), "state/discord/paused");
const discord = createDiscord({
  token: () => readConfig().DISCORD_BOT_TOKEN ?? "",
  paused: () => existsSync(pauseFile()),
  setPaused: (on) => {
    mkdirSync(join(hqDir(), "state/discord"), { recursive: true });
    if (on) writeFileSync(pauseFile(), "");
    else rmSync(pauseFile(), { force: true });
  },
  planners: () => plannerNames(readProjects(), readGroups()),
  links: readDiscordLinks,
  saveLinks: writeDiscordLinks,
  ahq: (args) => run("/bin/bash", [join(hqDir(), "bin/ahq"), ...args], { timeout: 180000 }),
  changed: (state) => win?.webContents.send("discord:state", state),
  api: process.env.AHQ_DISCORD_API?.replace(/\/v10$/, ""), // Discord giả khi thử, chung biến với lib/discord.py
});

async function discordAction(action: DiscordAction) {
  if (action?.kind === "token") {
    const token = String(action.token ?? "").trim();
    if (token && !/^[\w-]{20,}\.[\w-]{4,}\.[\w-]{20,}$/.test(token))
      throw new Error("Đây không phải mã bot. Mã lấy ở mục Bot, nút Reset Token, dạng ba đoạn nối bằng dấu chấm");
    writeConfig({ DISCORD_BOT_TOKEN: token });
    // Nối Discord thì app phải mở sẵn từ lúc bật máy, không thì bot offline mà không ai để ý
    if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: !!token });
    if (discord.state().phase === "paused") await discord.pause(false);
    else await discord.start();
  } else if (action?.kind === "pause") await discord.pause(action.on === true);
  else if (action?.kind === "intents") await discord.enableIntents();
  else if (action?.kind === "retry") await discord.start();
  else if (action?.kind === "link") discord.link(String(action.planner), action.channelId ? String(action.channelId) : null);
  else throw new Error("Không rõ thao tác");
  return discord.state();
}

// ---------- Cài lần đầu, board, cập nhật ----------
const updater = createUpdater(app.getVersion(), join(app.getPath("temp"), "agent-hq-update.log"), (state) =>
  win?.webContents.send("update:state", state),
);
const boardDeps = () => ({
  hq: hqDir(),
  engine: engineDir(),
  exe: nodeProgram(),
  run: (file: string, args: string[]) => run(file, args, { timeout: 60000 }),
});

async function toolStatus(): Promise<ToolStatus[]> {
  const result = await run("/bin/bash", [join(hqDir(), "lib/tools.sh"), "check"], { timeout: 60000 });
  return result.output
    .split("\n")
    .map((line) => line.split("|"))
    .filter((parts) => parts.length >= 3 && /^[\w-]+$/.test(parts[0]))
    .map(([name, ok, ...detail]) => ({ name, ok: ok === "1", detail: detail.join("|") }));
}

async function chooseBoard(choice: BoardChoice) {
  let target: { url: string; token: string };
  if (choice?.kind === "local") target = await installLocalBoard(boardDeps());
  else {
    target =
      choice?.kind === "manual"
        ? checkConnection(String(choice.url ?? ""), String(choice.token ?? ""))
        : parseConnection(String((choice as { code?: string })?.code ?? ""));
    await testConnection(target);
    // Đổi sang board trên server: tắt board trên máy, dữ liệu của nó vẫn giữ ở state/board
    if (localBoardEnv(hqDir())) await run("/bin/bash", [join(hqDir(), "lib/board-local.sh"), "remove"], { timeout: 30000 });
  }
  writeConfig({ AHQ_URL: target.url, AHQ_TOKEN: target.token });
  if (readProjects().length) await run("/bin/bash", [join(hqDir(), "bin/ahq"), "sync-projects"], { timeout: 30000 });
  reloadBoard();
  refreshSummary?.();
  return appState();
}

/** Mở app: bung bản mới của phần chạy (nếu app quản lý thư mục đó), rồi làm mới skill, tác vụ nền và board trên máy. */
async function refreshEngine(changed: boolean) {
  if (changed && existsSync(join(hqDir(), "config.env")))
    await run("/bin/bash", [join(hqDir(), "setup.sh"), "refresh"], { timeout: 60000 });
  if (appState().board !== "local" || !existsSync(engineDir())) return;
  await refreshLocalBoard(boardDeps(), (from, to) => {
    const db = new DatabaseSync(from);
    try {
      db.exec(`VACUUM INTO '${to.replaceAll("'", "''")}'`);
    } finally {
      db.close();
    }
  });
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
  ipcMain.handle("setup:finish", guard(() => (markSetupDone(), appState())));
  ipcMain.handle("setup:tools", guard(() => toolStatus()));
  ipcMain.handle("setup:board", guard((_e, choice: BoardChoice) => chooseBoard(choice)));
  ipcMain.handle("projects:info", guard((_e, path: string) => repoInfo(String(path))));
  ipcMain.handle("update:state", guard(() => updater.state()));
  ipcMain.handle("update:install", guard(() => (updater.install(), updater.state())));
  ipcMain.handle(
    "config:save",
    guard((_e, values: Record<string, string>) => {
      const changes: Record<string, string> = {};
      for (const field of CONFIG_FIELDS) {
        const value = values?.[field.key];
        if (typeof value !== "string" || field.own) continue;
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
      await run("/bin/bash", [join(hqDir(), "bin/ahq"), "planners"]);
      return appState();
    }),
  );
  ipcMain.handle(
    "groups:save",
    guard(async (_e, groups: Group[]) => {
      if (!Array.isArray(groups)) throw new Error("Dữ liệu không hợp lệ");
      writeGroups(
        groups.map((g) => ({
          name: String(g?.name ?? "").trim(),
          projects: Array.isArray(g?.projects) ? g.projects.map((p) => String(p)) : [],
        })),
      );
      // Mở planner của nhóm, đóng planner riêng của các dự án vừa vào nhóm (chỉ khi hệ thống đang chạy)
      const result = await run("/bin/bash", [join(hqDir(), "bin/ahq"), "planners"], { timeout: 30000 });
      if (result.code !== 0) throw new Error(`Đã lưu groups.conf nhưng ahq planners lỗi: ${result.output.slice(-400)}`);
      // Gửi nhóm lên board để lọc theo nhóm (lỗi mạng không chặn việc lưu)
      await run("/bin/bash", [join(hqDir(), "bin/ahq"), "sync-projects"]);
      return appState();
    }),
  );
  ipcMain.handle(
    "projects:remove",
    guard(async (_e, name: string, deleteTasks: boolean) => {
      const project = String(name ?? "");
      if (!readProjects().some((p) => p.name === project)) throw new Error(`Không có dự án ${project} trong projects.conf`);
      const args = [join(hqDir(), "bin/ahq"), "remove-project", project];
      if (deleteTasks === true) args.push("--delete-tasks");
      const result = await run("/bin/bash", args, { timeout: 180000 });
      if (result.code !== 0) throw new Error(result.output.trim() || `ahq remove-project lỗi (exit ${result.code})`);
      return { output: result.output.trim(), state: await appState() };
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
      const windows = await run("tmux", tmuxArgs("workers", "list-windows", "-t", "workers", "-F", "#W"));
      const logs = workerLogs(windows.code === 0 ? windows.output.split("\n") : []);
      // Gắn tên, trạng thái, model, effort từ board; board lỗi thì vẫn trả log
      const tasks = await fetchTasks().catch(() => []);
      const byKey = new Map(tasks.map((t) => [t.key, t]));
      return logs.map((l) => ({ ...l, task: byKey.get(l.key) }));
    }),
  );
  ipcMain.handle("dispatcher:state", guard(() => dispatcherInfo()));
  ipcMain.handle("workers:read", guard((_e, key: string) => readLog(key)));
  ipcMain.handle(
    "board:summary",
    guard(async () => currentSummary() ?? (await fetchSummary())),
  );
  ipcMain.handle("epics:list", guard(() => listEpics()));
  ipcMain.handle("models:list", guard(() => machineModels()));
  ipcMain.handle(
    "epics:diff",
    guard((_e, project: string, epic: string) => epicDiff(String(project), String(epic))),
  );
  ipcMain.handle(
    "plan:open",
    guard(async (_e, planner: string) => {
      const file = await planFile(String(planner));
      const error = await shell.openPath(file);
      return { code: error ? 1 : 0, output: error || file };
    }),
  );
  ipcMain.handle(
    "epics:action",
    guard(async (_e, project: string, epic: string, action: EpicAction) => {
      if (action === "pr") return epicPr(String(project), String(epic));
      if (action === "check" || action === "fix") return epicCheckFix(String(project), String(epic), action === "fix");
      if (action === "prepare") return epicPrepare(String(project), String(epic));
      if (action === "try" || action === "tryBack") return epicTry(String(project), String(epic), action === "tryBack");
      if (action === "cleanup" || action === "cleanupPreview")
        return epicCleanup(String(project), String(epic), action === "cleanupPreview");
      const dir = await epicWorktree(String(project), String(epic));
      if (!existsSync(dir)) throw new Error(`Chưa có worktree ${dir}`);
      if (action === "open") {
        const error = await shell.openPath(dir);
        return { code: error ? 1 : 0, output: error || dir };
      }
      if (action === "terminal")
        return process.platform === "darwin"
          ? run("open", ["-a", "Terminal", dir])
          : run("/bin/sh", ["-c", 'cd "$1" && (setsid x-terminal-emulator >/dev/null 2>&1 &)', "sh", dir]);
      throw new Error("Không rõ thao tác");
    }),
  );
  ipcMain.handle("discord:state", guard(() => discord.state()));
  ipcMain.handle("discord:action", guard((_e, action: DiscordAction) => discordAction(action)));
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

// Báo khi một epic hết task đang làm (dev xong). Lần quét đầu chỉ ghi nhận, không báo.
let epicsSeen: Map<string, number> | null = null;
async function watchEpics() {
  let epics: EpicInfo[];
  try {
    epics = await listEpics();
  } catch {
    return;
  }
  const next = new Map(epics.map((e) => [`${e.project}/${e.epic}`, e.open]));
  if (epicsSeen && Notification.isSupported())
    for (const e of epics) {
      const before = epicsSeen.get(`${e.project}/${e.epic}`);
      if (e.open === 0 && e.total > 0 && before !== undefined && before > 0) {
        const note = new Notification({
          title: `${e.epic} dev xong`,
          body: `[${e.project}] ${e.done}/${e.total} task. ${e.pr ? "PR đã sẵn, merge khi bạn muốn." : "Kiểm tra rồi tạo PR."}`,
        });
        note.on("click", () => show("epics"));
        note.show();
      }
    }
  epicsSeen = next;
}

app.whenReady().then(() => {
  app.setName("Agent HQ");
  let engineChanged = false;
  try {
    // Bản chạy thử từ mã nguồn (npm start) dùng thẳng thư mục clone, không bung
    engineChanged = !isCheckout(hqDir()) && updateEngine(engineDir(), hqDir());
  } catch (error) {
    dialog.showErrorBox("Agent HQ", `Không ghi được phần chạy vào ${hqDir()}: ${(error as Error).message}`);
  }
  registerIpc();
  createWindow();
  const tick = startPoller({
    show,
    broadcast: (summary) => win?.webContents.send("board:summary", summary),
    action: (action) => void trayAction(action),
  });
  refreshSummary = tick;
  void refreshEngine(engineChanged).then(refreshSummary, () => {});
  if (app.isPackaged) updater.start();
  void discord.start();
  void watchEpics();
  setInterval(() => void watchEpics(), 30000);
});

app.on("second-instance", () => show());
app.on("activate", () => show());
app.on("before-quit", () => {
  quitting = true;
  void discord.stop();
  killAllTerminals();
});
// Agents keep running in tmux; the app stays in the menu bar until Quit.
app.on("window-all-closed", () => {});
