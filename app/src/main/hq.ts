import { app } from "electron";
import { execFile } from "node:child_process";
import {
  existsSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { userInfo } from "node:os";
import { join, sep } from "node:path";
import {
  type Action,
  type ActionResult,
  type AppState,
  CONFIG_FIELDS,
  type DispatcherInfo,
  type EpicDiff,
  type EpicInfo,
  type Group,
  groupErrors,
  TASK_KEY,
  type Project,
  type RepoInfo,
  type SystemStatus,
  type WorkerLog,
} from "../shared/types";
import { type MachineModels, NO_MODELS } from "../shared/models";
import { findHq, isHq } from "./engine";
import { localBoardEnv, savedBoards } from "./local-board";
import { command, forApp, forShell, homeDir, isWindows, onlyOwner } from "./wsl";

// ---------- App settings ----------
const settingsFile = () => join(app.getPath("userData"), "settings.json");
function readSettings(): { hqDir?: string; setupDone?: boolean } {
  try {
    return JSON.parse(readFileSync(settingsFile(), "utf8"));
  } catch {
    return {}; // lần đầu mở
  }
}
export function markSetupDone() {
  writeFileSync(settingsFile(), JSON.stringify({ ...readSettings(), setupDone: true }, null, 2));
}
let dirCache = "";
/** Thư mục agent-hq: người dùng không phải chọn, xem findHq. */
export function hqDir(): string {
  return (dirCache ||= findHq(readSettings().hqDir, forApp(homeDir())));
}
/** Phần chạy kèm trong app (chỉ có ở bản đóng gói, hoặc sau npm run engine). */
export const engineDir = () => (app.isPackaged ? join(process.resourcesPath, "engine") : join(app.getAppPath(), "engine"));
/** Chương trình chạy board trên máy. macOS: chính app, chạy như Node. Linux và WSL: Node riêng (AppImage bung ra thư mục tạm
 *  mỗi lần mở, còn app Windows thì không chạy trong WSL được), chưa có thì tải về. */
export async function nodeProgram() {
  if (process.platform === "darwin") return process.execPath;
  const result = await run("/bin/bash", [join(hqDir(), "lib/board-local.sh"), "node"], { timeout: 600000 });
  const file = result.stdout.split("\n").pop() ?? "";
  if (result.code !== 0 || !file.startsWith("/")) throw new Error(result.output || "Không tải được Node để chạy board");
  return file;
}

// ---------- Environment for child processes ----------
/** Apps opened from Finder get a bare PATH; add Homebrew, ~/.local/bin and agent-hq/bin. */
export function childEnv(): NodeJS.ProcessEnv {
  const hq = hqDir();
  let installPath = "";
  try {
    installPath =
      readFileSync(join(hq, "state/env.sh"), "utf8").match(
        /PATH="([^"$]+)"/,
      )?.[1] ?? "";
  } catch {
    /* setup.sh chưa chạy lần nào */
  }
  const parts = [
    forShell(join(hq, "bin")),
    ...installPath.split(":"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/home/linuxbrew/.linuxbrew/bin",
    `${homeDir()}/.local/bin`,
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin",
    ...(isWindows ? [] : (process.env.PATH || "").split(":")),
  ].filter((part) => part && !(process.env.APPDIR && part.startsWith(process.env.APPDIR)));
  const PATH = [...new Set(parts)].join(":");
  if (isWindows)
    return {
      ...Object.fromEntries(Object.entries(process.env).filter(([key]) => key.startsWith("AHQ_"))),
      PATH,
      LANG: "C.UTF-8",
      TERM: "xterm-256color",
      BROWSER: forShell(join(hq, "lib/open-url.sh")), // trang đăng nhập mở bằng trình duyệt của Windows
    };
  const env: NodeJS.ProcessEnv = { ...process.env, PATH, LANG: process.env.LANG || (process.platform === "darwin" ? "en_US.UTF-8" : "C.UTF-8"), TERM: "xterm-256color" };
  // AppImage trỏ các biến này vào thư viện của nó: git, tmux, claude dùng nhầm sẽ lỗi
  if (process.env.APPDIR) for (const key of ["APPDIR", "APPIMAGE", "ARGV0", "OWD", "LD_LIBRARY_PATH", "GSETTINGS_SCHEMA_DIR", "XDG_DATA_DIRS"]) delete env[key];
  return env;
}

export function run(
  file: string,
  args: string[],
  options: { cwd?: string; timeout?: number } = {},
): Promise<ActionResult & { stdout: string }> {
  const cmd = command(file, args, options.cwd ?? hqDir(), childEnv());
  return new Promise((resolve) => {
    execFile(
      cmd.file,
      cmd.args,
      {
        cwd: cmd.cwd,
        env: cmd.env,
        timeout: options.timeout ?? 15000,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        const code =
          error && typeof (error as any).code === "number"
            ? (error as any).code
            : error
              ? 1
              : 0;
        let output = `${stdout}${stderr}`.replaceAll("\0", "").trimEnd(); // wsl.exe tự báo lỗi bằng UTF-16
        // Bị dừng do quá giờ: thường vì macOS đang hỏi quyền truy cập thư mục (Desktop, Documents) của repo
        if (error && (error as any).killed)
          output += `${output ? "\n" : ""}Hết thời gian chờ (${Math.round((options.timeout ?? 15000) / 1000)} giây).${process.platform === "darwin" ? " Nếu repo nằm trong Desktop hoặc Documents, kiểm tra hộp thoại xin quyền truy cập của macOS." : ""}`;
        resolve({ code, output, stdout: stdout.trim() }); // stdout: để đọc kết quả, không lẫn cảnh báo từ stderr
      },
    );
  });
}

// ---------- config.env ----------
// config.env is sourced by bash, so values are limited to characters that are
// inert inside double quotes.
const SAFE_VALUE = /^[^"$`\\\n\r]*$/;
const LINE = (key: string) =>
  new RegExp(`^(${key}=)("[^"]*"|'[^']*'|[^\\s#]*)(.*)$`, "m");

export function readConfig(): Record<string, string> {
  const file = join(hqDir(), "config.env");
  const text = existsSync(file) ? readFileSync(file, "utf8") : "";
  const values: Record<string, string> = {};
  for (const { key } of CONFIG_FIELDS) {
    const match = text.match(LINE(key));
    values[key] = match ? match[2].replace(/^(['"])(.*)\1$/, "$2") : "";
  }
  return values;
}

export function writeConfig(changes: Record<string, string>) {
  const hq = hqDir();
  const file = join(hq, "config.env");
  let text = existsSync(file)
    ? readFileSync(file, "utf8")
    : readFileSync(join(hq, "config.example.env"), "utf8");
  for (const [key, value] of Object.entries(changes)) {
    if (!CONFIG_FIELDS.some((field) => field.key === key))
      throw new Error(`Không sửa được khóa ${key}`);
    if (!SAFE_VALUE.test(value))
      throw new Error(`${key}: không dùng các ký tự " $ \` \\ hoặc xuống dòng`);
    const pattern = LINE(key);
    const current = text.match(pattern);
    if (current && current[2].replace(/^(['"])(.*)\1$/, "$2") === value) continue;
    // Keep bare words bare so the file stays as the person wrote it.
    const quoted = /^[\w.:/@+-]*$/.test(value) && !/^["']/.test(current?.[2] ?? "") ? value : `"${value}"`;
    text = current
      ? text.replace(pattern, (_m, head, _old, rest) => `${head}${quoted}${rest}`)
      : `${text.replace(/\n?$/, "\n")}${key}=${quoted}\n`;
  }
  writeFileSync(file, text, { mode: 0o600 });
  onlyOwner(file);
}

// ---------- projects.conf ----------
export function readProjects(): Project[] {
  const file = join(hqDir(), "projects.conf");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim() && !line.trimStart().startsWith("#"))
    .map((line) => {
      const [name = "", path = "", branch = "", ...test] = line.split("|");
      return { name, path, branch, test: test.join("|") };
    });
}

export async function writeProjects(projects: Project[]) {
  const seen = new Set<string>();
  for (const p of projects) {
    if (!/^[\w.-]{1,40}$/.test(p.name))
      throw new Error(`Tên dự án "${p.name}" chỉ dùng chữ, số, . _ -`);
    if (seen.has(p.name)) throw new Error(`Trùng tên dự án ${p.name}`);
    seen.add(p.name);
    if (!p.path || /[|\n]/.test(p.path))
      throw new Error(`${p.name}: đường dẫn repo không hợp lệ`);
    if (!/^[\w./-]{1,100}$/.test(p.branch))
      throw new Error(`${p.name}: nhánh chính không hợp lệ`);
    if (/[|\n]/.test(p.test))
      throw new Error(`${p.name}: lệnh test không được chứa | hoặc xuống dòng`);
    const repo = p.path.replace(/^~(?=\/|$)/, homeDir());
    const origin = await run("git", ["-C", repo, "remote", "get-url", "origin"]);
    if (origin.code !== 0) {
      // Repo trong Desktop/Documents: macOS chặn khi app chưa được cấp quyền (mỗi lần cài bản build mới phải cấp lại)
      const denied = process.platform === "darwin" && /not permitted|permission denied/i.test(origin.output);
      throw new Error(
        `${p.name}: không đọc được remote origin của ${repo}` +
          (origin.output ? ` (${origin.output.split("\n").pop()})` : "") +
          (denied
            ? ". macOS đang chặn app đọc thư mục này: mở Cài đặt hệ thống → Quyền riêng tư & Bảo mật → Tệp và thư mục (hoặc Toàn quyền truy cập ổ đĩa), bật cho Agent HQ rồi lưu lại"
            : ""),
      );
    }
  }
  // Nhóm dự án tham chiếu theo tên: không bỏ hay đổi tên dự án đang thuộc nhóm, không đặt tên dự án trùng tên nhóm
  for (const g of readGroups()) {
    if (seen.has(g.name)) throw new Error(`Tên dự án ${g.name} trùng tên một nhóm dự án`);
    const missing = g.projects.find((name) => !seen.has(name));
    if (missing) throw new Error(`Dự án ${missing} đang thuộc nhóm ${g.name}: bỏ khỏi nhóm trước`);
  }
  const file = join(hqDir(), "projects.conf");
  const header = existsSync(file)
    ? readFileSync(file, "utf8")
        .split("\n")
        .filter((line) => line.trimStart().startsWith("#"))
    : ["# Danh sách dự án. Mỗi dòng: tên|đường dẫn repo|nhánh chính|lệnh test"];
  const body = projects.map((p) => `${p.name}|${p.path}|${p.branch}|${p.test}`);
  writeFileSync(file, [...header, ...body].join("\n") + "\n");
}

/** Đọc sẵn tên, nhánh chính của repo người dùng vừa chọn, và báo ngay nếu chưa dùng được. */
export async function repoInfo(path: string): Promise<RepoInfo> {
  const repo = path.replace(/^~(?=\/|$)/, homeDir());
  const git = (...args: string[]) => run("git", ["-C", repo, ...args]);
  const name = (path.split("/").filter(Boolean).pop() ?? "").replace(/[^\w.-]+/g, "-").slice(0, 40);
  const info: RepoInfo = { path, name, branch: "main" };
  if ((await git("rev-parse", "--git-dir")).code !== 0) return { ...info, problem: "Thư mục này không phải repo git" };
  const origin = await git("remote", "get-url", "origin");
  if (origin.code !== 0) return { ...info, problem: "Repo chưa có trên GitHub (chưa có remote origin)" };
  const head = await git("symbolic-ref", "--short", "refs/remotes/origin/HEAD");
  const current = await git("branch", "--show-current");
  info.branch = (head.code === 0 ? head.output.replace(/^origin\//, "") : current.output).trim() || "main";
  return info;
}

// ---------- groups.conf (nhóm dự án: tên|dự án,dự án) ----------
export function readGroups(): Group[] {
  const file = join(hqDir(), "groups.conf");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .map((line) => line.replace(/[ \t\r]/g, ""))
    .filter((line) => line && !line.startsWith("#"))
    .map((line) => {
      const [name = "", list = ""] = line.split("|");
      return { name, projects: list.split(",").filter(Boolean) };
    });
}

export function writeGroups(groups: Group[]) {
  const clean = groups.map((g) => ({ name: g.name.trim(), projects: [...new Set(g.projects)] }));
  const errors = groupErrors(clean, readProjects().map((p) => p.name));
  if (errors.length) throw new Error(errors.join("; "));
  const file = join(hqDir(), "groups.conf");
  const header = existsSync(file)
    ? readFileSync(file, "utf8")
        .split("\n")
        .filter((line) => line.trimStart().startsWith("#"))
    : [
        "# Nhóm dự án: nhiều repo dùng chung một planner. Mỗi dòng: tên nhóm|dự án,dự án",
        "# Mỗi dự án vẫn có task, epic, PR riêng. Sửa xong chạy: ahq planners",
      ];
  const body = clean.map((g) => `${g.name}|${g.projects.join(",")}`);
  writeFileSync(file, [...header, ...body].join("\n") + "\n");
}

export function appState(): AppState {
  const dir = hqDir();
  const valid = isHq(dir);
  const raw = valid ? readConfig() : {};
  const config: Record<string, string> = {};
  for (const field of CONFIG_FIELDS)
    config[field.key] = field.secret
      ? raw[field.key]
        ? "•••"
        : ""
      : (raw[field.key] ?? "");
  const local = localBoardEnv(dir)?.APP_ORIGIN;
  const projects = valid ? readProjects() : [];
  return {
    hqDir: dir,
    hqValid: valid,
    // setup.sh tạo state/env.sh: chưa có thì tác vụ nền chưa được cài, vẫn phải bấm Bật
    setupDone: readSettings().setupDone === true || !!(raw.AHQ_URL && raw.AHQ_TOKEN && projects.length && existsSync(join(dir, "state/env.sh"))),
    board: !raw.AHQ_URL || !raw.AHQ_TOKEN ? "none" : raw.AHQ_URL === local ? "local" : "server",
    savedBoards: savedBoards(dir).map((b) => b.url),
    platform: process.platform,
    configExists: existsSync(join(dir, "config.env")),
    config,
    projects,
    groups: valid ? readGroups() : [],
  };
}

// ---------- Status ----------
/** Planner và worker ở hai tmux server riêng (lib/common.sh: AHQ_TMUX_P, AHQ_TMUX_W): worker bị macOS Force Quit kèm
 *  cả tmux server của nó thì planner không chết theo. Mọi lệnh tmux của app phải kèm -L đúng server. */
const NS = process.env.AHQ_NS ? `-${process.env.AHQ_NS}` : ""; // bản tách riêng để thử, xem lib/os.sh
export function tmuxArgs(session: string, ...args: string[]) {
  return ["-L", `ahq${NS}-${session === "planner" ? "planner" : "workers"}`, ...args];
}
export async function tmuxWindows(session: string) {
  const result = await run("tmux", tmuxArgs(session, "list-windows", "-t", session, "-F", "#W"));
  return result.code === 0 ? result.output.split("\n").filter(Boolean) : null;
}
/** Tác vụ nền: launchd trên macOS, systemd trên Linux (lib/os.sh tạo). */
async function service(name: string) {
  if (process.platform !== "darwin") {
    const unit = `agenthq${NS}-${name}`;
    const enabled = await run("systemctl", ["--user", "is-enabled", `${unit}.timer`, `${unit}.service`]);
    if (!/^enabled$/m.test(enabled.output)) return { ok: false, detail: "chưa cài" };
    const failed = await run("systemctl", ["--user", "is-failed", `${unit}.service`]);
    return failed.output.trim() === "failed" ? { ok: false, detail: "lần cuối bị lỗi" } : { ok: true, detail: "đã nạp" };
  }
  const label = `com.agenthq${NS}.${name}`;
  const result = await run("launchctl", [
    "print",
    `gui/${userInfo().uid}/${label}`,
  ]);
  if (result.code !== 0) return { ok: false, detail: "chưa cài" };
  const exit = result.output.match(/last exit code = (.+)/)?.[1]?.trim();
  const state = result.output.match(/^\tstate = (.+)$/m)?.[1]?.trim();
  const runs = result.output.match(/^\truns = (\d+)/m)?.[1];
  const ok = !exit || exit === "0" || exit.startsWith("(never");
  return {
    ok,
    detail: [
      state === "running" ? "đang chạy" : "đã nạp, chờ lượt",
      runs ? `${runs} lần chạy` : "",
      exit && exit !== "0" && !exit.startsWith("(never") ? `lần cuối thoát ${exit}` : "",
    ]
      .filter(Boolean)
      .join(" · "),
  };
}

export async function systemStatus(): Promise<SystemStatus> {
  const hq = hqDir();
  const [planner, workers, dispatcher, start] = await Promise.all([
    tmuxWindows("planner"),
    tmuxWindows("workers"),
    service("dispatcher"),
    service("start"),
  ]);
  const config = readConfig();
  let board = { ok: false, detail: "chưa đặt AHQ_URL" };
  if (config.AHQ_URL) {
    try {
      const response = await fetch(`${config.AHQ_URL.replace(/\/$/, "")}/healthz`, {
        signal: AbortSignal.timeout(5000),
      });
      board = {
        ok: response.ok,
        detail: response.ok ? config.AHQ_URL : `HTTP ${response.status}`,
      };
    } catch (error) {
      board = { ok: false, detail: `không kết nối được (${(error as Error).message})` };
    }
  }
  const logFile = join(hq, "logs/agent-hq.log");
  const log = existsSync(logFile)
    ? readFileSync(logFile, "utf8").split("\n").slice(-60).join("\n")
    : "";
  const workerWindows = (workers ?? []).filter((w) => TASK_KEY.test(w));
  return {
    services: [
      { name: "Board", about: "Bảng chứa mọi task và trạng thái của chúng.", ...board },
      {
        name: "Planner",
        about: "Nhận yêu cầu của bạn, lập kế hoạch rồi chia thành task.",
        ok: !!planner,
        detail: planner ? planner.join(", ") : "không chạy",
      },
      {
        name: "Worker",
        about: "Làm từng task trên bản sao riêng của repo, nhiều worker cùng lúc.",
        ok: !!workers,
        detail: workers ? `${workerWindows.length} worker đang chạy` : "không chạy",
      },
      { name: "Tự chạy task", about: "Planner tạo task xong thì phần này mở worker để làm, và dọn việc đã xong.", ...dispatcher },
      { name: "Tự chạy khi đăng nhập", about: "Bật máy lên là planner và worker tự mở lại.", ...start },
      {
        name: "Cấu hình",
        ok: !!(config.AHQ_URL && config.AHQ_TOKEN && readProjects().length),
        detail: `${readProjects().length} dự án, token ${config.AHQ_TOKEN ? "đã đặt" : "chưa đặt"}`,
      },
    ],
    plannerWindows: planner ?? [],
    workerWindows,
    log,
    paused: existsSync(join(hq, "state/paused")),
  };
}

const SCRIPTS: Record<Action, { file: string; timeout: number; args?: string[] }> = {
  start: { file: "start.sh", timeout: 30000 },
  stop: { file: "stop.sh", timeout: 30000 },
  // "app": dispatcher ghi lại lượt này là do người dùng bấm trong app
  dispatch: { file: "dispatcher.sh", timeout: 120000, args: ["app"] },
  install: { file: "setup.sh", timeout: 300000 },
};
export function runAction(action: Action) {
  const script = SCRIPTS[action];
  if (!script) throw new Error("Không rõ thao tác");
  return run("/bin/bash", [join(hqDir(), script.file), ...(script.args ?? [])], {
    timeout: script.timeout,
  });
}

// ---------- Dispatcher ----------
export function dispatcherInfo(): DispatcherInfo | null {
  try {
    const raw = JSON.parse(readFileSync(join(hqDir(), "state/dispatch.json"), "utf8"));
    return {
      trigger: String(raw.trigger ?? ""),
      at: Number(raw.at) || 0,
      lastScheduled: Number(raw.last_scheduled) || 0,
      interval: Number(raw.interval) || 120,
      running: existsSync(join(hqDir(), "state/dispatch.lock")),
      paused: existsSync(join(hqDir(), "state/paused")),
    };
  } catch {
    return null; // dispatcher chưa chạy lần nào với bản mới
  }
}

// ---------- Worker logs ----------
export function workerLogs(running: string[]): WorkerLog[] {
  const dir = join(hqDir(), "logs");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((file) => file.endsWith(".log") && TASK_KEY.test(file.slice(0, -4)))
    .map((file) => ({
      key: file.replace(/\.log$/, ""),
      modified: statSync(join(dir, file)).mtimeMs,
    }))
    .map((log) => ({ ...log, running: running.includes(log.key) }))
    .sort((a, b) => b.modified - a.modified)
    .slice(0, 50);
}
export function readLog(key: string) {
  if (!TASK_KEY.test(key)) throw new Error("Mã task không hợp lệ");
  const file = join(hqDir(), "logs", `${key}.log`);
  if (!existsSync(file)) return "";
  const text = readFileSync(file, "utf8");
  return text.length > 200000 ? text.slice(-200000) : text;
}

// ---------- Epics ----------
const NAME = /^[\w.-]{1,80}$/;
function projectFor(name: string) {
  const project = readProjects().find((p) => p.name === name);
  if (!project) throw new Error(`Không có dự án ${name} trong projects.conf`);
  return { ...project, repo: project.path.replace(/^~(?=\/|$)/, homeDir()) };
}
/** File kế hoạch của một planner: plans/<dự án>.md, hoặc plans/<nhóm>.md (ahq plan tạo từ mẫu nếu chưa có). */
export async function planFile(planner: string) {
  const isGroup = readGroups().some((g) => g.name === planner);
  if (!isGroup) projectFor(planner);
  const result = await run("/bin/bash", [join(hqDir(), "bin/ahq"), "plan", isGroup ? "--group" : "--project", planner]);
  const file = forApp(result.stdout.split("\n").pop() ?? "");
  if (result.code !== 0 || !file.endsWith(".md") || !existsSync(file))
    throw new Error(result.output || `Chưa có file kế hoạch của ${planner}`);
  return file;
}

function epicName(epic: string) {
  const name = epic.replace(/^epic\//, "");
  if (!NAME.test(name)) throw new Error("Tên epic không hợp lệ");
  return name;
}
/** Worktree tích hợp của epic (worktrees/epic/<dự án>/<tên>, epic cũ: worktrees/epic-<tên>): hỏi ahq để khớp đúng quy tắc. */
export async function epicWorktree(projectName: string, epic: string) {
  projectFor(projectName);
  const result = await run("/bin/bash", [join(hqDir(), "bin/ahq"), "_epic-wt", epicName(epic), projectName]);
  const dir = forApp(result.stdout.split("\n").pop() ?? "");
  if (result.code !== 0 || !dir.startsWith(join(hqDir(), "worktrees") + sep))
    throw new Error(result.output || "Không tìm được worktree của epic");
  return dir;
}

export async function listEpics(): Promise<EpicInfo[]> {
  // Các dự án chạy song song
  const lists = await Promise.all(
    readProjects().map(async (project) => {
      const result = await run("/bin/bash", [join(hqDir(), "bin/ahq"), "epics", "--project", project.name], {
        timeout: 30000,
      });
      if (result.code !== 0) throw new Error(`ahq epics lỗi (${project.name})${result.output ? `: ${result.output.slice(-400)}` : ""}`);
      const start = result.stdout.indexOf("[");
      return start >= 0 ? (JSON.parse(result.stdout.slice(start)) as EpicInfo[]) : [];
    }),
  );
  const all = lists.flat();
  // Epic còn việc lên đầu, rồi epic còn thay đổi chưa merge, epic đã merge hết, cuối cùng epic đã dọn
  const rank = (e: EpicInfo) => (e.open > 0 ? 0 : e.files > 0 ? 1 : e.cleaned ? 3 : 2);
  return all.sort((a, b) => rank(a) - rank(b) || a.epic.localeCompare(b.epic));
}

/** Model trên máy qua `ahq models` (danh sách Codex lưu tạm 6 giờ ở state/, alias Claude từ log worker). */
export async function machineModels(): Promise<MachineModels> {
  const result = await run("/bin/bash", [join(hqDir(), "bin/ahq"), "models"], { timeout: 30000 });
  if (result.code !== 0) throw new Error(`ahq models lỗi${result.output ? `: ${result.output.slice(-400)}` : ""}`);
  const start = result.stdout.indexOf("{");
  return start >= 0 ? { ...NO_MODELS, ...(JSON.parse(result.stdout.slice(start)) as MachineModels) } : NO_MODELS;
}

const DIFF_LIMIT = 400 * 1024;
export async function epicDiff(projectName: string, epic: string): Promise<EpicDiff> {
  const project = projectFor(projectName);
  const name = epicName(epic);
  const branch = project.branch || "main";
  const remote = await run("git", ["-C", project.repo, "show-ref", "--verify", "-q", `refs/remotes/origin/${branch}`]);
  const base = remote.code === 0 ? `origin/${branch}` : branch;
  // Nhánh epic trên máy; chưa có thì xem bản trên origin (epic tạo theo luồng cũ)
  const local = await run("git", ["-C", project.repo, "show-ref", "--verify", "-q", `refs/heads/epic/${name}`]);
  const head = local.code === 0 ? `epic/${name}` : `origin/epic/${name}`;
  const range = `${base}...${head}`;
  const [stat, diff, log] = await Promise.all([
    run("git", ["-C", project.repo, "diff", "--stat", "--stat-width=120", range]),
    run("git", ["-C", project.repo, "diff", range], { timeout: 30000 }),
    run("git", ["-C", project.repo, "log", "--oneline", "--no-merges", "-n", "40", `${base}..${head}`]),
  ]);
  if (stat.code !== 0) throw new Error(stat.output || `Không đọc được epic/${name}`);
  return {
    stat: stat.output,
    diff: diff.output.slice(0, DIFF_LIMIT),
    truncated: diff.output.length > DIFF_LIMIT,
    log: log.output,
  };
}

/** Why the epic PR cannot be merged yet (ahq epic-check), or create a fix task inside the epic (ahq epic-fix). */
export function epicCheckFix(projectName: string, epic: string, fix: boolean) {
  projectFor(projectName);
  return run("/bin/bash", [join(hqDir(), "bin/ahq"), fix ? "epic-fix" : "epic-check", epicName(epic), "--project", projectName], {
    timeout: 120000,
  });
}

export function epicCleanup(projectName: string, epic: string, dryRun: boolean) {
  projectFor(projectName);
  const args = [join(hqDir(), "bin/ahq"), "cleanup", epicName(epic), "--project", projectName];
  if (dryRun) args.push("--dry-run");
  return run("/bin/bash", args, { timeout: 180000 });
}

/** Epic that exists only on origin (old flow): create the local branch and review worktree. */
export function epicPrepare(projectName: string, epic: string) {
  projectFor(projectName);
  return run("/bin/bash", [join(hqDir(), "bin/ahq"), "epic", epicName(epic), "--project", projectName], {
    timeout: 120000,
  });
}

/** Check out the epic (detached) in the project's main repo folder, or go back to the previous branch. */
export function epicTry(projectName: string, epic: string, back: boolean) {
  projectFor(projectName);
  const args = [join(hqDir(), "bin/ahq"), "try"];
  args.push(...(back ? ["--back"] : [epicName(epic)]), "--project", projectName);
  return run("/bin/bash", args, { timeout: 120000 });
}

export function epicPr(projectName: string, epic: string) {
  projectFor(projectName);
  return run("/bin/bash", [join(hqDir(), "bin/ahq"), "pr", epicName(epic), "--project", projectName], {
    timeout: 180000,
  });
}
