import {
  BrowserWindow,
  Notification,
  app,
  dialog,
  ipcMain,
  type IpcMainInvokeEvent,
  powerSaveBlocker,
  shell,
} from "electron";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  type Action,
  type BoardChoice,
  CONFIG_FIELDS,
  type EpicAction,
  type EpicInfo,
  type Group,
  type Project,
  type ToolStatus,
  TASK_KEY,
} from "../shared/types";
import { isCheckout, updateEngine } from "./engine";
import {
  checkConnection,
  forgetBoard,
  installLocalBoard,
  localBoardEnv,
  parseConnection,
  refreshLocalBoard,
  rememberBoard,
  savedBoards,
  testConnection,
} from "./local-board";
import { createUpdater } from "./update";
import { setOpenAtLogin } from "./login";
import { forApp, forShell, fromDialog, homeDir, isWindows, keepWslAlive, openWslTerminal, startWsl } from "./wsl";
import {
  appIcon,
  attachBoard,
  currentSummary,
  fetchSummary,
  fetchPrefixes,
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
  tmuxWindows,
  workerLogs,
  writeConfig,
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
/** Mở lúc bật máy: chỉ nằm ở khay, không bật cửa sổ lên. */
const hidden = process.argv.includes("--hidden");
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
    ...(process.platform === "darwin" ? { titleBarStyle: "hiddenInset" as const } : { autoHideMenuBar: true, icon: appIcon() }),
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
  if (!hidden) win.once("ready-to-show", () => win?.show());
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

// ---------- Cài lần đầu, board, cập nhật ----------
const updater = createUpdater(app.getVersion(), join(app.getPath("temp"), "agent-hq-update.log"), (state) =>
  win?.webContents.send("update:state", state),
);
const boardDeps = async () => ({
  hq: hqDir(),
  engine: engineDir(),
  exe: await nodeProgram(),
  run: (file: string, args: string[]) => run(file, args, { timeout: 60000 }),
});

async function toolStatus(): Promise<ToolStatus[]> {
  const result = await run("/bin/bash", [join(hqDir(), "lib/tools.sh"), "check"], { timeout: 60000 });
  return result.output
    .split("\n")
    .map((line) => line.split("|"))
    .filter((parts) => parts.length >= 3 && /^[\w-]+$/.test(parts[0]))
    .map(([name, ok, ...detail]) =>
      name === "login-claude"
        ? { name, ok: ok === "1", detail: detail[0], expiresAt: detail[1] || undefined }
        : { name, ok: ok === "1", detail: detail.join("|") },
    );
}

async function chooseBoard(choice: BoardChoice) {
  const before = readConfig();
  // Worker đang làm sẽ báo kết quả vào board mới, nơi không có task của nó
  const busy = before.AHQ_URL ? ((await tmuxWindows("workers")) ?? []).filter((w) => TASK_KEY.test(w)) : [];
  if (busy.length) throw new Error(`Đang có worker làm ${busy.join(", ")}. Chờ xong hoặc bấm Stop rồi đổi board`);
  rememberBoard(hqDir(), before); // giữ mã của board đang dùng trước khi config.env bị ghi đè
  let target: { url: string; token: string };
  if (choice?.kind === "local") target = await installLocalBoard(await boardDeps());
  else {
    const saved = choice?.kind === "saved" ? savedBoards(hqDir()).find((b) => b.url === choice.url) : undefined;
    if (choice?.kind === "saved" && !saved) throw new Error("Không còn mã đã lưu của board này, nối lại bằng mã kết nối");
    target =
      saved ??
      (choice?.kind === "manual"
        ? checkConnection(String(choice.url ?? ""), String(choice.token ?? ""))
        : parseConnection(String((choice as { code?: string })?.code ?? "")));
    await testConnection(target);
    // Đổi sang board trên server: tắt board trên máy, dữ liệu của nó vẫn giữ ở state/board
    if (localBoardEnv(hqDir())) await run("/bin/bash", [join(hqDir(), "lib/board-local.sh"), "remove"], { timeout: 30000 });
  }
  writeConfig({ AHQ_URL: target.url, AHQ_TOKEN: target.token });
  rememberBoard(hqDir(), readConfig());
  if (readProjects().length) await run("/bin/bash", [join(hqDir(), "bin/ahq"), "sync-projects"], { timeout: 30000 });
  reloadBoard();
  refreshSummary?.();
  return appState();
}

/** Mở app: bung bản mới của phần chạy (nếu app quản lý thư mục đó), rồi làm mới skill, tác vụ nền và board trên máy. */
async function refreshEngine(changed: boolean) {
  // File ghi từ Windows chưa có quyền chạy
  if (changed && isWindows) await run("/bin/bash", ["-c", "chmod +x ./*.sh bin/ahq lib/*.sh lib/*.py"]);
  try {
    rememberBoard(hqDir(), readConfig());
  } catch {
    /* chưa lưu được (vd đầy ổ): lúc đổi board sẽ lưu lại, và báo lỗi nếu vẫn không được */
  }
  if (changed && existsSync(join(hqDir(), "config.env")))
    await run("/bin/bash", [join(hqDir(), "setup.sh"), "refresh"], { timeout: 60000 });
  if (appState().board !== "local" || !existsSync(engineDir())) return;
  const deps = await boardDeps();
  await refreshLocalBoard(deps, async (from, to) => {
    if (process.platform !== "darwin") {
      // Dữ liệu nằm trong WSL (hoặc board chạy bằng Node riêng): sao lưu bằng chính Node đó
      const result = await deps.run("/bin/bash", [join(hqDir(), "lib/board-local.sh"), "backup", deps.exe, from, to]);
      if (result.code !== 0) throw new Error(result.output);
      return;
    }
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
  ipcMain.handle("setup:finish", guard(() => {
    markSetupDone();
    // Windows: planner, worker chỉ sống khi WSL được giữ mở, mà việc đó do app lo nên app phải mở cùng máy
    if (isWindows && app.isPackaged) setOpenAtLogin(true);
    keepRunning();
    return appState();
  }));
  ipcMain.handle("setup:tools", guard(() => toolStatus()));
  ipcMain.handle("setup:board", guard((_e, choice: BoardChoice) => chooseBoard(choice)));
  ipcMain.handle(
    "setup:forget-board",
    guard((_e, url: string) => {
      if (readConfig().AHQ_URL === url) throw new Error("Đang dùng board này, đổi sang board khác trước");
      forgetBoard(hqDir(), String(url));
      return appState();
    }),
  );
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
      if (!readConfig().AHQ_URL) return appState(); // đang cài, chưa chọn board: chưa có planner nào để mở
      // Mở planner của nhóm, đóng planner riêng của các dự án vừa vào nhóm (chỉ khi hệ thống đang chạy)
      const result = await run("/bin/bash", [join(hqDir(), "bin/ahq"), "planners"], { timeout: 30000 });
      if (result.code !== 0) throw new Error(`Đã lưu groups.conf nhưng ahq planners lỗi: ${result.output.slice(-400)}`);
      // Gửi nhóm lên board để lọc theo nhóm (lỗi mạng không chặn việc lưu)
      await run("/bin/bash", [join(hqDir(), "bin/ahq"), "sync-projects"]);
      return appState();
    }),
  );
  ipcMain.handle("prefixes:list", guard((_e, extra?: string) => fetchPrefixes(String(extra ?? ""))));
  ipcMain.handle(
    "prefixes:save",
    guard(async (_e, planner: string, prefix: string) => {
      const result = await run("/bin/bash", [join(hqDir(), "bin/ahq"), "prefix", String(planner), String(prefix)], { timeout: 30000 });
      if (result.code !== 0) throw new Error(result.output.trim().replace(/^Lỗi: /, "") || "Chưa đổi được mã task");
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
        ...(isWindows ? { defaultPath: forApp(homeDir()) } : {}),
      });
      if (result.canceled || !result.filePaths[0]) return null;
      const dir = fromDialog(result.filePaths[0]);
      return dir.startsWith(`${homeDir()}/`) ? `~${dir.slice(homeDir().length)}` : dir;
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
      if (action === "terminal" && isWindows) {
        openWslTerminal(dir);
        return { code: 0, output: forShell(dir) };
      }
      if (action === "terminal")
        return process.platform === "darwin"
          ? run("open", ["-a", "Terminal", dir])
          : run("/bin/sh", ["-c", 'cd "$1" && (setsid x-terminal-emulator >/dev/null 2>&1 &)', "sh", dir]);
      throw new Error("Không rõ thao tác");
    }),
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

/** Windows: giữ WSL mở, và không cho máy ngủ khi hệ thống đang chạy (macOS, Linux thì cửa sổ workers tự lo việc này). */
let awake: number | null = null;
function keepRunning() {
  if (!isWindows) return;
  keepWslAlive(); // cả lúc đang cài: board trên máy cũng nằm trong WSL
  const paused = !appState().setupDone || existsSync(join(hqDir(), "state/paused"));
  if (!paused && awake === null) awake = powerSaveBlocker.start("prevent-app-suspension");
  if (paused && awake !== null) {
    powerSaveBlocker.stop(awake);
    awake = null;
  }
}

/** WSL khởi động lần đầu sau khi bật máy có thể mất hơn chục giây: báo cho người dùng biết app đang mở. */
async function openWsl() {
  let splash: BrowserWindow | null = null;
  const wait = setTimeout(() => {
    if (hidden) return;
    splash = new BrowserWindow({ width: 340, height: 110, frame: false, resizable: false, backgroundColor: "#111316" });
    const page = '<body style="margin:0;height:100vh;display:grid;place-items:center;font:14px Segoe UI,sans-serif;color:#d8dadf">Đang mở WSL…</body>';
    void splash.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(page)}`);
  }, 1000);
  const problem = await startWsl();
  clearTimeout(wait);
  return { problem, close: () => splash?.destroy() };
}

app.whenReady().then(async () => {
  app.setName("Agent HQ");
  if (isWindows) {
    app.setAppUserModelId("com.agenthq.app"); // không có thì Windows không hiện thông báo
    const wsl = await openWsl();
    if (wsl.problem) {
      dialog.showErrorBox("Agent HQ", wsl.problem);
      return app.exit(1);
    }
    setTimeout(wsl.close, 1500);
  }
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
  void watchEpics();
  setInterval(() => void watchEpics(), 30000);
  keepRunning();
  if (isWindows) setInterval(keepRunning, 60000);
});

app.on("second-instance", () => show());
app.on("activate", () => show());
app.on("before-quit", () => {
  quitting = true;
  killAllTerminals();
});
// Agents keep running in tmux; the app stays in the menu bar until Quit.
app.on("window-all-closed", () => {});
