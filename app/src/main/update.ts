import { spawn } from "node:child_process";
import { closeSync, openSync, readFileSync } from "node:fs";
import type { UpdateState } from "../shared/types";
import { childEnv } from "./hq";

const REPO = process.env.AGENT_HQ_REPOSITORY || "luongduy2798/agent-hq";
const EVERY = 6 * 60 * 60 * 1000;

export function newer(a: string, b: string) {
  const parts = (v: string) => v.replace(/^v/, "").split("-")[0].split(".").map((n) => Number(n) || 0);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}

/** Hỏi GitHub bản mới nhất; người dùng bấm Cập nhật thì chạy đúng lệnh cài công khai (tự kiểm tra SHA-256, cài lỗi thì
 *  giữ bản cũ), lệnh đó tự đóng app này rồi mở bản mới. */
export function createUpdater(current: string, log: string, changed: (state: UpdateState) => void) {
  let state: UpdateState = { current, phase: "idle" };
  const set = (patch: Partial<UpdateState>) => changed((state = { ...state, ...patch }));
  const check = async () => {
    if (state.phase === "installing") return;
    try {
      const response = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
        headers: { Accept: "application/vnd.github+json", "User-Agent": "agent-hq" },
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) return;
      const tag = String(((await response.json()) as { tag_name?: string }).tag_name ?? "").replace(/^v/, "");
      if (/^[\w.-]+$/.test(tag)) set({ latest: newer(tag, current) ? tag : undefined });
    } catch {
      /* không có mạng: hỏi lại lượt sau */
    }
  };
  return {
    state: () => state,
    start() {
      void check();
      setInterval(() => void check(), EVERY);
    },
    install() {
      if (state.phase === "installing" || !state.latest) return;
      set({ phase: "installing", error: undefined });
      const base = `https://github.com/${REPO}/releases/latest/download`;
      const out = openSync(log, "w");
      const child =
        process.platform === "win32"
          ? spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", `irm ${base}/install.ps1 | iex`], {
              detached: true,
              stdio: ["ignore", out, out],
              windowsHide: true,
            })
          : spawn("/bin/sh", ["-c", `set -e; f=$(mktemp); curl -fsSL ${base}/install.sh -o "$f"; sh "$f"; rm -f "$f"`], {
              detached: true,
              stdio: ["ignore", out, out],
              env: childEnv(),
            });
      closeSync(out);
      const failed = () => {
        let text = "";
        try {
          text = readFileSync(log, "utf8").trim().split("\n").slice(-2).join(" ");
        } catch {
          /* chưa ghi gì */
        }
        set({ phase: "idle", error: `Chưa cập nhật được, vẫn giữ bản đang dùng. ${text}`.trim() });
      };
      child.on("error", failed);
      child.on("exit", (code) => code !== 0 && failed());
      child.unref();
    },
  };
}
