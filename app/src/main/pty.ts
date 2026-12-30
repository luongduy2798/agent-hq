import type { WebContents } from "electron";
import * as pty from "node-pty";
import { join } from "node:path";
import type { PtyTarget, SetupTask } from "../shared/types";
import { childEnv, hqDir, run, tmuxArgs } from "./hq";
import { command } from "./wsl";

const SETUP_TASKS = ["install", "login-claude", "login-github"] as const satisfies readonly SetupTask[];
const terminals = new Map<string, pty.IPty>();
let counter = 0;

/**
 * Opens a terminal on a planner or worker window. It attaches through a
 * throwaway tmux session grouped with the real one, so several terminals can
 * show different windows, and closing the app never stops an agent.
 */
export async function openTerminal(
  sender: WebContents,
  target: PtyTarget,
  cols: number,
  rows: number,
) {
  if (target.session === "setup") {
    // Chỉ chạy đúng các việc cài đặt có sẵn, trang giao diện không truyền lệnh tùy ý vào được
    if (!(SETUP_TASKS as readonly string[]).includes(target.window)) throw new Error("Không rõ việc cần cài");
    return attach(sender, "/bin/bash", [join(hqDir(), "lib/tools.sh"), target.window], cols, rows);
  }
  if (!["planner", "workers"].includes(target.session))
    throw new Error("Phiên tmux không hợp lệ");
  if (!/^[\w.-]{1,60}$/.test(target.window))
    throw new Error("Tên cửa sổ không hợp lệ");
  const exists = await run("tmux", tmuxArgs(target.session, "has-session", "-t", target.session));
  if (exists.code !== 0)
    throw new Error(
      `Phiên tmux "${target.session}" chưa chạy. Vào mục Hệ thống và bấm Start.`,
    );
  const view = `ahq-app-${process.pid}-${++counter}`;
  return attach(
    sender,
    "tmux",
    tmuxArgs(
      target.session,
      "new-session",
      "-t",
      target.session,
      "-s",
      view,
      ";",
      "set-option",
      "-t",
      view,
      "destroy-unattached",
      "on",
      ";",
      "select-window",
      "-t",
      `${view}:${target.window}`,
    ),
    cols,
    rows,
  );
}

function attach(sender: WebContents, file: string, args: string[], cols: number, rows: number) {
  const id = `pty-${++counter}`;
  const cmd = command(file, args, hqDir(), childEnv());
  const term = pty.spawn(cmd.file, cmd.args, {
    name: "xterm-256color",
    cols: Math.max(cols, 20),
    rows: Math.max(rows, 5),
    cwd: cmd.cwd,
    env: cmd.env as Record<string, string>,
  });
  terminals.set(id, term);
  term.onData((data) => {
    if (!sender.isDestroyed()) sender.send("pty:data", id, data);
  });
  term.onExit(({ exitCode }) => {
    terminals.delete(id);
    if (!sender.isDestroyed()) sender.send("pty:exit", id, exitCode);
  });
  return id;
}

export function writeTerminal(id: string, data: string) {
  terminals.get(id)?.write(data);
}
export function resizeTerminal(id: string, cols: number, rows: number) {
  try {
    terminals.get(id)?.resize(Math.max(cols, 20), Math.max(rows, 5));
  } catch {
    /* already exited */
  }
}
export function killTerminal(id: string) {
  const term = terminals.get(id);
  terminals.delete(id);
  // Killing the client detaches it; destroy-unattached removes the view session.
  term?.kill();
}
export function killAllTerminals() {
  for (const id of [...terminals.keys()]) killTerminal(id);
}
