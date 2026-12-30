import { app } from "electron";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** Tự mở app khi đăng nhập máy. Electron không làm được việc này trên Linux nên ghi file autostart. */
export function setOpenAtLogin(on: boolean) {
  if (process.platform !== "linux") {
    app.setLoginItemSettings({ openAtLogin: on, ...(process.platform === "win32" ? { args: ["--hidden"] } : {}) });
    return;
  }
  const dir = join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "autostart");
  const file = join(dir, "agent-hq.desktop");
  if (!on) return rmSync(file, { force: true });
  mkdirSync(dir, { recursive: true });
  // scripts/install.sh tạo lệnh này
  writeFileSync(file, `[Desktop Entry]\nType=Application\nName=Agent HQ\nExec="${join(homedir(), ".local/bin/agent-hq")}" --hidden\nTerminal=false\n`);
}
