import { execFile, spawn } from "node:child_process";
import { homedir } from "node:os";

/** Trên Windows, planner, worker, git và board đều chạy trong WSL (Linux có sẵn của Windows), còn app vẫn là app Windows.
 *  Một file có hai đường dẫn: app đọc ghi bằng \\wsl.localhost\Ubuntu\home\..., lệnh trong WSL dùng /home/... */
export const isWindows = process.platform === "win32";

interface Wsl {
  distro: string;
  home: string;
}
let wsl: Wsl | null = null;
const current = () => {
  if (!wsl) throw new Error("WSL chưa sẵn sàng");
  return wsl;
};

const UNC = /^[\\/]{2}(?:wsl\.localhost|wsl\$)[\\/]([^\\/]+)(.*)$/i;
export function linuxPath(path: string, distro: string) {
  const match = path.match(UNC);
  if (!match || match[1].toLowerCase() !== distro.toLowerCase()) return path;
  return match[2].replaceAll("\\", "/") || "/";
}
export const windowsPath = (path: string, distro: string) =>
  path.startsWith("/") ? `\\\\wsl.localhost\\${distro}${path.replaceAll("/", "\\")}` : path;
/** Thư mục người dùng chọn trong hộp thoại Windows. Ổ C: nằm ở /mnt/c trong WSL. */
export function pickedPath(path: string, distro: string) {
  const drive = path.match(/^([A-Za-z]):[\\/]?(.*)$/);
  if (drive) return `/mnt/${drive[1].toLowerCase()}/${drive[2].replaceAll("\\", "/")}`.replace(/\/$/, "");
  const linux = linuxPath(path, distro);
  if (linux === path) throw new Error(`Thư mục này không nằm trong ${distro} hay ổ đĩa của máy: ${path}`);
  return linux;
}

const quote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;
/** Tham số cho wsl.exe. Cả lệnh gói thành base64: cách Windows và wsl.exe tách dấu nháy, $ và \ không đụng tới nội dung.
 *  source <(...) thay vì đưa qua stdin, để stdin vẫn là terminal. */
export function wslArgs(distro: string, command: { file: string; args: string[]; cwd: string; env: Record<string, string> }) {
  const script = [
    ...Object.entries(command.env).map(([key, value]) => `export ${key}=${quote(value)}`),
    'export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"',
    `cd ${quote(command.cwd)} 2>/dev/null || cd`,
    `exec ${[command.file, ...command.args].map((arg) => quote(linuxPath(arg, distro))).join(" ")}`,
  ].join("\n");
  const code = Buffer.from(`${script}\n`, "utf8").toString("base64");
  return ["-d", distro, "-e", "/bin/bash", "-c", `source <(echo ${code} | base64 -d)`];
}

// ---------- Dùng trong app; ngoài Windows thì trả nguyên ----------
export const homeDir = () => (isWindows ? current().home : homedir());
/** Đường dẫn cho lệnh và cho file cấu hình mà script đọc. */
export const forShell = (path: string) => (isWindows ? linuxPath(path, current().distro) : path);
/** Đường dẫn để app đọc ghi. */
export const forApp = (path: string) => (isWindows ? windowsPath(path, current().distro) : path);
export const fromDialog = (path: string) => (isWindows ? pickedPath(path, current().distro) : path);

export function command(file: string, args: string[], cwd: string, env: NodeJS.ProcessEnv) {
  if (!isWindows) return { file, args, cwd, env };
  const { distro } = current();
  const inside = Object.fromEntries(Object.entries(env).filter((e): e is [string, string] => typeof e[1] === "string"));
  return {
    file: "wsl.exe",
    args: wslArgs(distro, { file, args, cwd: linuxPath(cwd, distro), env: inside }),
    cwd: homedir(),
    env: process.env,
  };
}

/** File có mã khóa: ghi từ Windows thì WSL cho mọi tài khoản trong đó đọc được, nên đặt lại quyền. */
export function onlyOwner(file: string) {
  if (!isWindows) return;
  const { distro } = current();
  execFile("wsl.exe", ["-d", distro, "-e", "chmod", "600", linuxPath(file, distro)], { windowsHide: true }, () => {});
}

const ask = (args: string[], timeout: number) =>
  new Promise<{ ok: boolean; text: string }>((resolve) =>
    execFile(
      "wsl.exe",
      args,
      { timeout, windowsHide: true, encoding: "buffer", env: { ...process.env, WSL_UTF8: "1" } },
      // Bản WSL cũ không biết WSL_UTF8, in chữ UTF-16: bỏ byte 0 là đọc được tên
      (error, stdout) => resolve({ ok: !error, text: stdout.toString("utf8").replaceAll("\0", "").replace(/^\uFEFF/, "") }),
    ),
  );

const HOW_TO_INSTALL =
  "Agent HQ cần WSL (Linux có sẵn của Windows) để chạy planner và worker. Làm một lần:\n\n" +
  "1. Mở PowerShell bằng quyền admin, chạy: wsl --install -d Ubuntu\n" +
  "2. Khởi động lại máy, mở Ubuntu trong menu Start, đặt tên và mật khẩu.\n" +
  "3. Mở lại Agent HQ.";

/** Docker Desktop cũng tạo bản WSL riêng, không dùng được. Bản mặc định đứng đầu danh sách. */
export const pickDistro = (list: string) =>
  list
    .split(/\r?\n/)
    .map((name) => name.trim())
    .find((name) => /^[\w.-]+$/.test(name) && !/^(docker-desktop|rancher-desktop|podman-)/i.test(name));

/** Chạy trước mọi thứ khác trên Windows. Trả lời nhắn cho người dùng nếu chưa dùng được. */
export async function startWsl(): Promise<string | null> {
  const list = await ask(["-l", "-q"], 30000);
  const distro = process.env.AHQ_WSL_DISTRO || (list.ok ? pickDistro(list.text) : undefined);
  if (!distro) return HOW_TO_INSTALL;
  // Lần đầu sau khi bật máy WSL khởi động mất một lúc
  const info = await ask(["-d", distro, "-e", "/bin/bash", "-c", "echo ahq:$HOME:$(uname -r)"], 120000);
  const [, home, kernel] = info.text.match(/ahq:(\/[^:\r\n]*):(\S+)/) ?? [];
  if (!home) return `Không mở được ${distro} trong WSL. Mở ${distro} trong menu Start xem có báo lỗi gì, rồi mở lại Agent HQ.\n\n${info.text.trim().slice(0, 300)}`;
  if (/-Microsoft$/.test(kernel))
    return `${distro} đang là WSL 1, Agent HQ cần WSL 2. Mở PowerShell chạy: wsl --set-version ${distro} 2\nXong thì mở lại Agent HQ.`;
  wsl = { distro, home };
  return null;
}

/** Windows tắt WSL sau vài giây khi không còn chương trình nào mở từ Windows, tác vụ nền trong đó cũng bị tắt theo. Giữ một
 *  lệnh ngủ sống lâu hơn app để planner, worker vẫn chạy khi thoát app. flock: đang có rồi thì lệnh mới tự thoát. */
export function keepWslAlive() {
  if (!wsl) return;
  spawn("wsl.exe", ["-d", wsl.distro, "-e", "flock", "-n", "/tmp/agenthq-keepalive.lock", "sleep", "infinity"], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  })
    .on("error", () => {})
    .unref();
}

export function openWslTerminal(dir: string) {
  const { distro } = current();
  spawn("cmd.exe", ["/c", "start", "", "wsl.exe", "-d", distro, "--cd", linuxPath(dir, distro)], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  }).unref();
}
