import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** app/scripts/build-engine.mjs ghi file này khi đóng gói. */
export interface EngineManifest {
  version: string;
  board: string;
  files: string[];
}
const STAMP = ".engine.json";
/** Của người dùng: bản cập nhật không bao giờ ghi vào, dù file kê khai có nhắc tới. */
const KEEP = /^(config\.env|discord\.conf|projects\.conf|groups\.conf|(state|logs|worktrees|plans)(\/|$))/;
const readJson = <T>(file: string): T | null => {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
};
export const readManifest = (engine: string) => readJson<EngineManifest>(join(engine, "engine.json"));

export const isHq = (dir: string) => existsSync(join(dir, "bin/ahq")) && existsSync(join(dir, "dispatcher.sh"));
/** Bản clone từ GitHub: người dùng tự cập nhật bằng git, app không đụng vào. */
export const isCheckout = (dir: string) => existsSync(join(dir, ".git"));

/** Thư mục agent-hq: bản đã chọn ở app cũ, bản clone ở ~/agent-hq, còn lại là ~/.agent-hq do app tự quản. */
export function findHq(saved: string | undefined, home = homedir(), override = process.env.AGENT_HQ_HOME) {
  if (override) return override;
  if (saved && isHq(saved)) return saved;
  const clone = join(home, "agent-hq");
  if (isHq(clone)) return clone;
  return join(home, ".agent-hq");
}

/** Bung phần chạy từ app ra `target`. Trả true nếu có thay đổi. Ghi ra file tạm rồi đổi tên: bash đọc script theo từng
 *  đoạn nên ghi đè thẳng sẽ làm hỏng script đang chạy. */
export function updateEngine(engine: string, target: string): boolean {
  const next = readManifest(engine);
  if (!next || isCheckout(target)) return false;
  const files = next.files.filter((f) => !KEEP.test(f) && !f.split("/").includes("..") && !f.startsWith("/"));
  const before = readJson<EngineManifest>(join(target, STAMP));
  if (before?.version === next.version && files.every((f) => existsSync(join(target, f)))) return false;
  for (const f of files) {
    const from = join(engine, "hq", f);
    const to = join(target, f);
    mkdirSync(dirname(to), { recursive: true });
    writeFileSync(`${to}.new`, readFileSync(from));
    chmodSync(`${to}.new`, statSync(from).mode & 0o777);
    renameSync(`${to}.new`, to);
  }
  for (const f of before?.files ?? [])
    if (!files.includes(f) && !KEEP.test(f) && !f.split("/").includes("..") && !f.startsWith("/")) rmSync(join(target, f), { force: true });
  writeFileSync(join(target, STAMP), JSON.stringify(next));
  return true;
}
