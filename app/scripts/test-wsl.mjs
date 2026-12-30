// Thử phần nối app Windows với WSL (app/src/main/wsl.ts): node scripts/test-wsl.mjs
// Chạy được trên mọi máy có bash 4 trở lên. Trên Windows có WSL thì chạy qua wsl.exe thật.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { buildSync } from "esbuild";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const dir = mkdtempSync(join(tmpdir(), "ahq-wsl-"));
buildSync({ entryPoints: ["src/main/wsl.ts"], bundle: true, platform: "node", format: "esm", outfile: join(dir, "wsl.mjs") });
const { linuxPath, windowsPath, pickedPath, pickDistro, wslArgs } = await import(pathToFileURL(join(dir, "wsl.mjs")));
rmSync(dir, { recursive: true });

const root = "\\\\wsl.localhost\\Ubuntu\\home\\nam";
assert.equal(windowsPath("/home/nam/.agent-hq", "Ubuntu"), `${root}\\.agent-hq`);
assert.equal(linuxPath(`${root}\\.agent-hq\\bin\\ahq`, "Ubuntu"), "/home/nam/.agent-hq/bin/ahq");
assert.equal(linuxPath("\\\\wsl$\\ubuntu\\home", "Ubuntu"), "/home");
assert.equal(linuxPath("\\\\wsl.localhost\\Debian\\home", "Ubuntu"), "\\\\wsl.localhost\\Debian\\home");
for (const same of ["epic/a..b", "C:\\ghi chú", "refs/heads/x", ""]) assert.equal(linuxPath(same, "Ubuntu"), same);
assert.equal(pickedPath("C:\\Users\\Nam\\du an", "Ubuntu"), "/mnt/c/Users/Nam/du an");
assert.equal(pickedPath("D:\\", "Ubuntu"), "/mnt/d");
assert.equal(pickedPath(`${root}\\Projects\\app`, "Ubuntu"), "/home/nam/Projects/app");
assert.throws(() => pickedPath("\\\\nas\\chung\\app", "Ubuntu"));
assert.equal(pickDistro("docker-desktop\r\nUbuntu-24.04\r\nDebian\r\n"), "Ubuntu-24.04");
assert.equal(pickDistro("docker-desktop\r\n"), undefined);

// Tham số có đủ thứ dễ hỏng phải tới nơi nguyên vẹn, và stdin vẫn dùng được
const hard = ["", " đầu cuối ", "a'b\"c", "$HOME `id` $(id)", "\\ \\\\ \\n", "dòng 1\ndòng 2", "* ? [a] {b,c}", "%PATH% ^ & | < >", "tiếng Việt 👀", "-n"];
const print = 'import sys, json, os; print(json.dumps([sys.argv[1:], os.environ["THU"], os.getcwd(), sys.stdin.read()]))';
const windows = process.platform === "win32";
const distro = windows ? pickDistro(execFileSync("wsl.exe", ["-l", "-q"], { env: { ...process.env, WSL_UTF8: "1" } }).toString().replaceAll("\0", "")) : "Ubuntu";
const args = wslArgs(distro, { file: "python3", args: ["-c", print, ...hard], cwd: "/usr", env: { THU: "x'y $z", PATH: "/usr/bin:/bin" } });
const out = windows
  ? execFileSync("wsl.exe", args, { input: "tin vào" })
  : execFileSync(process.env.BASH_BIN || args[3], args.slice(4), { input: "tin vào" });
assert.deepEqual(JSON.parse(out.toString()), [hard, "x'y $z", "/usr", "tin vào"]);
console.log(`Đạt${windows ? ` (wsl.exe thật, ${distro})` : ""}`);
