import { randomBytes } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import type { ActionResult } from "../shared/types";
import { readManifest } from "./engine";
import { forShell, onlyOwner } from "./wsl";

/** Board chạy ngay trên máy: mã ở state/board/app (chép từ app), dữ liệu và khóa ở state/board/. */
const dirOf = (hq: string) => join(hq, "state/board");
type Env = Record<string, string>;
export function localBoardEnv(hq: string): Env | null {
  try {
    return Object.fromEntries(
      readFileSync(join(dirOf(hq), ".env"), "utf8")
        .split("\n")
        .filter((l) => l.includes("="))
        .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
    );
  } catch {
    return null;
  }
}
const free = (port: number) =>
  new Promise<boolean>((resolve) => {
    const probe = createServer()
      .once("error", () => resolve(false))
      .listen(port, "127.0.0.1", () => probe.close(() => resolve(true)));
  });

interface Deps {
  hq: string;
  engine: string;
  /** Chương trình chạy được như Node (nodeProgram ở hq.ts). */
  exe: string;
  run(file: string, args: string[]): Promise<ActionResult>;
}

/** Chép mã board mới vào state/board/app nếu khác bản đang có. */
function copyCode({ hq, engine }: Deps) {
  const dir = dirOf(hq);
  const version = readManifest(engine)?.board;
  if (!version) throw new Error("App này chưa kèm board, tải bản phát hành mới");
  const stamp = join(dir, "app/version");
  if (existsSync(stamp) && readFileSync(stamp, "utf8") === version) return false;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  rmSync(join(dir, "app.new"), { recursive: true, force: true });
  cpSync(join(engine, "board"), join(dir, "app.new"), { recursive: true });
  writeFileSync(join(dir, "app.new/version"), version);
  rmSync(join(dir, "app"), { recursive: true, force: true });
  renameSync(join(dir, "app.new"), join(dir, "app"));
  return true;
}

async function healthy(url: string, seconds = 25) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; ) {
    try {
      if ((await fetch(`${url}/healthz`, { signal: AbortSignal.timeout(2000) })).ok) return true;
    } catch {
      /* đang khởi động */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

/** Bật board trên máy, trả địa chỉ và mã để ghi vào config.env. */
export async function installLocalBoard(deps: Deps) {
  const { hq, exe, run } = deps;
  const dir = dirOf(hq);
  copyCode(deps);
  let env = localBoardEnv(hq);
  if (!env?.API_TOKEN) {
    let port = 8790;
    while (!(await free(port)) && port < 8890) port++;
    env = {
      APP_ORIGIN: `http://127.0.0.1:${port}`,
      HOST: "127.0.0.1", // chỉ máy này mở được
      PORT: String(port),
      DB_PATH: forShell(join(dir, "agent-hq-board.sqlite")),
      APP_LOGIN: "1",
      // Không ai biết mật khẩu: vào bằng link một lần do app lấy (POST /api/app-login)
      ADMIN_PASSWORD_HASH: `hmac1:${randomBytes(16).toString("base64url")}:${randomBytes(32).toString("base64url")}`,
      SESSION_SECRET: randomBytes(32).toString("base64url"),
      API_TOKEN: randomBytes(32).toString("base64url"),
    };
    writeFileSync(join(dir, ".env"), Object.entries(env).map(([k, v]) => `${k}=${v}\n`).join(""), { mode: 0o600 });
    onlyOwner(join(dir, ".env"));
  }
  const result = await run("/bin/bash", [join(hq, "lib/board-local.sh"), "install", exe]);
  if (result.code !== 0 || !(await healthy(env.APP_ORIGIN)))
    throw new Error(`Board trên máy không chạy được. Xem ${join(hq, "logs/board.log")}${result.output ? `: ${result.output.slice(-300)}` : ""}`);
  return { url: env.APP_ORIGIN, token: env.API_TOKEN };
}

/** App vừa cập nhật hoặc bị chuyển chỗ: chép mã board mới, giữ một bản sao dữ liệu, chạy lại. */
export async function refreshLocalBoard(deps: Deps, backup: (from: string, to: string) => void | Promise<void>) {
  const { hq, exe, run } = deps;
  const dir = dirOf(hq);
  const env = localBoardEnv(hq);
  if (!env?.API_TOKEN) return;
  const changed = existsSync(join(dir, "app/version")) && readFileSync(join(dir, "app/version"), "utf8") !== readManifest(deps.engine)?.board;
  if (changed && env.DB_PATH && existsSync(join(dir, "agent-hq-board.sqlite"))) {
    const copy = join(dir, "truoc-cap-nhat.sqlite");
    rmSync(`${copy}.new`, { force: true });
    await backup(env.DB_PATH, forShell(`${copy}.new`));
    renameSync(`${copy}.new`, copy);
  }
  const copied = copyCode(deps);
  await run("/bin/bash", [join(hq, "lib/board-local.sh"), "install", exe]);
  if (!copied) return;
  await run("/bin/bash", [join(hq, "lib/board-local.sh"), "restart"]);
  await healthy(env.APP_ORIGIN, 10); // xong mới để app hỏi lại board
}

/** Các board trên server đã nối (state/boards.json, chỉ chủ máy đọc được): đổi board không làm mất mã, bấm Dùng lại là về. */
export interface Connection {
  url: string;
  token: string;
}
const boardsFile = (hq: string) => join(hq, "state/boards.json");
export function savedBoards(hq: string): Connection[] {
  try {
    const list = JSON.parse(readFileSync(boardsFile(hq), "utf8"));
    return Array.isArray(list) ? list.filter((b) => typeof b?.url === "string" && typeof b?.token === "string") : [];
  } catch {
    return [];
  }
}
function writeBoards(hq: string, list: Connection[]) {
  mkdirSync(join(hq, "state"), { recursive: true });
  const file = boardsFile(hq);
  writeFileSync(`${file}.new`, `${JSON.stringify(list, null, 2)}\n`, { mode: 0o600 });
  chmodSync(`${file}.new`, 0o600);
  renameSync(`${file}.new`, file);
  onlyOwner(file);
}
/** Nhớ board đang dùng nếu nó ở server. Board trên máy có mã riêng ở state/board/.env, không cần nhớ. */
export function rememberBoard(hq: string, config: Record<string, string>) {
  const url = (config.AHQ_URL ?? "").trim().replace(/\/+$/, "");
  const token = (config.AHQ_TOKEN ?? "").trim();
  if (!url || !token || url === localBoardEnv(hq)?.APP_ORIGIN) return;
  const list = savedBoards(hq);
  if (list[0]?.url === url && list[0].token === token) return;
  writeBoards(hq, [{ url, token }, ...list.filter((b) => b.url !== url)]);
}
export function forgetBoard(hq: string, url: string) {
  writeBoards(hq, savedBoards(hq).filter((b) => b.url !== url));
}

/** Mã kết nối do install-board.sh in ra: "ahq1." + base64url("địa chỉ\nmã API"). Nhận cả địa chỉ và mã nhập riêng. */
export function parseConnection(code: string): { url: string; token: string } {
  const body = code.trim().replace(/\s+/g, "");
  const [url = "", token = ""] = body.startsWith("ahq1.") ? Buffer.from(body.slice(5), "base64url").toString("utf8").split("\n") : [];
  return checkConnection(url, token);
}
export function checkConnection(url: string, token: string) {
  const address = url.trim().replace(/\/+$/, "");
  if (!/^https?:\/\/[\w.:-]+$/.test(address) || !/^[\w.~+/=-]{16,}$/.test(token.trim()))
    throw new Error("Mã kết nối không đúng. Copy lại cả dòng bắt đầu bằng ahq1.");
  return { url: address, token: token.trim() };
}
export async function testConnection({ url, token }: { url: string; token: string }) {
  let response: Response;
  try {
    response = await fetch(`${url}/api/projects`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000) });
  } catch {
    throw new Error(`Không vào được ${url}. Kiểm tra lại địa chỉ, và board trên server có đang chạy không`);
  }
  if (response.status === 401) throw new Error("Board từ chối mã này. Lấy lại mã kết nối trên server");
  if (!response.ok) throw new Error(`Board báo lỗi ${response.status}`);
}
