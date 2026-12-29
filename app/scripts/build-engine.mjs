// Gói phần chạy vào app: app/engine/hq (script, skill; app bung ra thư mục agent-hq của người dùng) và app/engine/board
// (board đã gói thành một file, chạy bằng Node có sẵn trong app). Chạy trước electron-builder.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const app = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const root = resolve(app, "..");
const out = join(app, "engine");
const board = join(root, "board");

const walk = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.name === "__pycache__" || e.name === ".DS_Store" ? [] : e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)],
  );
const files = [
  ...["bin", "lib", "skills", "templates"].flatMap((d) => walk(join(root, d))),
  ...readdirSync(root).filter((f) => f.endsWith(".sh")).map((f) => join(root, f)),
  join(root, "config.example.env"),
  join(root, "projects.example.conf"),
].map((f) => relative(root, f));

if (!existsSync(join(board, "node_modules"))) execFileSync("npm", ["ci"], { cwd: board, stdio: "inherit", shell: process.platform === "win32" });
execFileSync("npm", ["run", "bundle"], { cwd: board, stdio: "inherit", shell: process.platform === "win32" });

rmSync(out, { recursive: true, force: true });
const hash = createHash("sha256");
for (const f of files.sort()) {
  const to = join(out, "hq", f);
  mkdirSync(dirname(to), { recursive: true });
  // Windows checkout có thể đổi xuống dòng: script bash phải luôn là LF
  writeFileSync(to, readFileSync(join(root, f), "utf8").replaceAll("\r\n", "\n"));
  chmodSync(to, f.endsWith(".sh") || f === "bin/ahq" || statSync(join(root, f)).mode & 0o100 ? 0o755 : 0o644);
  hash.update(f).update(readFileSync(to));
}
cpSync(join(board, "dist/server.mjs"), join(out, "board/server.mjs"));
cpSync(join(board, "dist/client"), join(out, "board/dist/client"), { recursive: true });
cpSync(join(board, "migrations"), join(out, "board/migrations"), { recursive: true });
const boardHash = createHash("sha256");
for (const f of walk(join(out, "board")).sort()) boardHash.update(readFileSync(f));
writeFileSync(
  join(out, "engine.json"),
  JSON.stringify({ version: hash.digest("hex").slice(0, 16), board: boardHash.digest("hex").slice(0, 16), files }, null, 1),
);
console.log(`engine: ${files.length} file`);
