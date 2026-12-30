/** Shapes passed between the main process and the renderer. */

export interface Project {
  name: string;
  path: string;
  branch: string;
  test: string;
}

/** Mã task: tiền tố của planner và số (RED-12); task cũ là T-12. */
export const TASK_KEY = /^[A-Z][A-Z0-9]{0,3}-\d+$/;

/** Nhóm dự án (groups.conf): nhiều repo dùng chung một planner; mỗi dự án vẫn có task, epic, PR riêng. */
export interface Group {
  name: string;
  projects: string[];
}

/** Lỗi của các nhóm (rỗng = hợp lệ). Cùng quy tắc với groups_list trong lib/common.sh. */
export function groupErrors(groups: Group[], projectNames: string[]): string[] {
  const errors: string[] = [];
  const names = new Set<string>();
  const used = new Map<string, string>();
  for (const g of groups) {
    const label = g.name || "(chưa đặt tên)";
    if (!/^[\w.-]{1,40}$/.test(g.name)) errors.push(`Tên nhóm "${label}" chỉ gồm chữ, số, . _ - (tối đa 40 ký tự)`);
    else if (projectNames.includes(g.name)) errors.push(`Tên nhóm "${g.name}" trùng tên một dự án`);
    else if (names.has(g.name)) errors.push(`Trùng tên nhóm "${g.name}"`);
    names.add(g.name);
    if (g.projects.length < 2) errors.push(`Nhóm "${label}" cần ít nhất 2 dự án`);
    for (const p of g.projects) {
      if (!projectNames.includes(p)) errors.push(`Nhóm "${label}": không có dự án ${p}`);
      else if (used.has(p)) errors.push(`Dự án ${p} đã thuộc nhóm "${used.get(p)}"`);
      else used.set(p, label);
    }
  }
  return errors;
}

/** Nhóm có hiệu lực: như groups_list của bash, bỏ nhóm sai quy tắc (xét lần lượt, nhóm đứng trước được giữ). */
export function activeGroups(groups: Group[], projectNames: string[]): Group[] {
  const kept: Group[] = [];
  for (const g of groups) if (groupErrors([...kept, g], projectNames).length === 0) kept.push(g);
  return kept;
}

/** Tên các planner: nhóm (ở vị trí dự án đầu tiên của nhóm) và dự án không thuộc nhóm, theo thứ tự projects.conf. */
export function plannerNames(projects: Project[], groups: Group[]): string[] {
  const active = activeGroups(groups, projects.map((p) => p.name));
  const out: string[] = [];
  for (const p of projects) {
    const name = active.find((g) => g.projects.includes(p.name))?.name ?? p.name;
    if (!out.includes(name)) out.push(name);
  }
  return out;
}

import type { MachineModels } from "./models";
import { CLAUDE_EFFORTS } from "./models";

/** Keys of config.env the app shows. Secrets come back only as "set or not". */
export const MODELS = ["haiku", "sonnet", "opus", "codex"] as const;
export const EFFORTS = [...CLAUDE_EFFORTS, "ultra"] as const;

type Option = { value: string; label: string; title?: string };
const MODEL_OPTIONS: Option[] = MODELS.map((m) => ({ value: m, label: m }));
// Planner luôn là Claude (Remote Control, SendMessage, skill): không có codex
const PLANNER_MODEL_OPTIONS: Option[] = MODEL_OPTIONS.filter((o) => o.value !== "codex");
const EFFORT_OPTIONS: Option[] = EFFORTS.map((e) => ({
  value: e,
  label: e === "xhigh" ? "xhigh (rất cao)" : e === "ultra" ? "ultra (chỉ một số model Codex; Claude dùng max)" : e,
}));

/** Fields with `options` are shown as a select instead of a text input. */
export const CONFIG_FIELDS: readonly {
  key: string;
  label: string;
  secret: boolean;
  options?: Option[];
  /** Shown when the key is missing from config.env (scripts then use their built-in default). */
  unset?: string;
  /** Có mục riêng trong Cài đặt, không hiện ở bảng config.env. */
  own?: boolean;
}[] = [
  { key: "AHQ_URL", own: true, label: "Board URL", secret: false },
  { key: "AHQ_TOKEN", own: true, label: "Board API token", secret: true },
  { key: "MAX_WORKERS", label: "Số worker chạy cùng lúc", secret: false },
  {
    key: "AUTO_PR",
    label: "Tự tạo PR khi task xong",
    secret: false,
    options: [
      { value: "1", label: "Bật: tự push epic và tạo/cập nhật PR (không merge)" },
      { value: "0", label: "Tắt: tự chạy ahq pr hoặc bấm Tạo PR" },
    ],
    unset: "Chưa đặt (mặc định: Bật)",
  },
  {
    key: "AUTO_MERGE",
    label: "Tự merge PR của epic",
    secret: false,
    options: [
      { value: "0", label: "Tắt: bạn tự merge PR (Mở PR ở tab Epic)" },
      {
        value: "1",
        label: "Bật: epic xong, không conflict, check CI qua thì tự merge; lỗi thì tự tạo task sửa (tối đa 3 vòng mỗi lần nhánh chính đổi)",
        title: "Cần Tự tạo PR bật. Merge theo cách merge mặc định của bạn trên repo. Conflict, check CI lỗi, hook chặn push: tự tạo task sửa trong epic rồi thử lại, tối đa 3 vòng mỗi lần nhánh chính đổi, 8 vòng tổng mỗi epic. Ổ đĩa đầy thì chỉ báo. Cần review hay GitHub từ chối: chỉ báo, giữ PR",
      },
    ],
    unset: "Chưa đặt (mặc định: Tắt)",
  },
  { key: "DEFAULT_MODEL", label: "Model mặc định của worker", secret: false, options: MODEL_OPTIONS },
  {
    key: "WORKER_PROVIDER",
    label: "Worker chạy bằng",
    secret: false,
    options: [
      { value: "claude", label: "Claude" },
      { value: "codex", label: "Codex: haiku→luna, sonnet→sol (suy luận +1 nấc), opus→astra (khi sắp hết quota Claude)" },
    ],
    unset: "Chưa đặt (mặc định: Claude)",
  },
  { key: "DEFAULT_EFFORT", label: "Mức suy luận mặc định của worker", secret: false, options: EFFORT_OPTIONS },
  { key: "WORKER_MAX_TURNS", label: "Số lượt tối đa mỗi lần chạy", secret: false },
  {
    key: "WORKER_CHECKS",
    label: "Kiểm tra khi worker làm task",
    secret: false,
    options: [
      { value: "full", label: "Đầy đủ: chạy test, lint, build trước khi báo xong" },
      {
        value: "fast",
        label: "Nhanh: bỏ test, lint, build (đang phát triển)",
        title: "Worker chỉ đọc lại diff rồi commit. Task rủi ro: planner ghi \"Bắt buộc kiểm tra: <lệnh>\" trong spec",
      },
    ],
    unset: "Chưa đặt (mặc định: Đầy đủ)",
  },
  { key: "PLANNER_MODEL", label: "Model của planner", secret: false, options: PLANNER_MODEL_OPTIONS },
  {
    key: "PLANNER_REMOTE_CONTROL",
    label: "Remote Control cho planner",
    secret: false,
    options: [
      { value: "1", label: "Bật: nhắn planner từ claude.ai/code, app Claude" },
      { value: "0", label: "Tắt: chỉ dùng trên máy này" },
    ],
    unset: "Chưa đặt (mặc định: Bật)",
  },
  { key: "DISPATCH_INTERVAL", label: "Bao lâu xem task mới một lần (giây)", secret: false },
  { key: "ESCALATE_AFTER_MIN", label: "Nhắc lại planner khi việc chờ quá (phút)", secret: false },
] as const;
export type ConfigKey = string;

/** What the board says about a task, for showing name, status, model and effort. */
export interface TaskBrief {
  key: string;
  name: string;
  project: string;
  status: string;
  model: string;
  effort: string;
  /** Model thật lần chạy gần nhất (claude-sonnet-5-5, gpt-6.2-sol...). */
  run_model: string;
}

export interface AppState {
  hqDir: string;
  hqValid: boolean;
  /** false: hiện màn cài lần đầu thay cho các tab. */
  setupDone: boolean;
  /** local: board chạy trên máy này; server: board ở nơi khác; none: chưa chọn. */
  board: "local" | "server" | "none";
  /** Địa chỉ các board trên server đã nối, dùng lại được mà không phải nhập mã. */
  savedBoards: string[];
  platform: string;
  configExists: boolean;
  /** Plain values for normal keys; "" or "•••" (set) for secrets. */
  config: Record<string, string>;
  projects: Project[];
  groups: Group[];
}

export interface ServiceStatus {
  name: string;
  /** Phần này làm gì, cho người mới dùng. */
  about?: string;
  ok: boolean;
  detail: string;
}
export interface SystemStatus {
  services: ServiceStatus[];
  plannerWindows: string[];
  workerWindows: string[];
  log: string;
  /** Stopped with stop.sh (state/paused): the dispatcher hands out no tasks until Start. */
  paused: boolean;
}

export interface BoardSummary {
  ok: boolean;
  error?: string;
  needs: { key: string; name: string; project: string; question: string }[];
  failed: { key: string; name: string }[];
  running: number;
  review: number;
  usage?: ClaudeUsage;
  /** Claude trên máy hết đăng nhập, hệ thống đang dừng chờ (state/claude-logout). */
  loggedOut?: boolean;
  /** Việc cần người dùng mà planner không tự báo được (state/alerts, alert_user trong lib/common.sh). */
  alerts?: { key: string; text: string }[];
  /** Dung lượng trống của ổ chứa agent-hq: low khi dưới 2 GB (test, build, worker không chạy được), warn khi dưới 5 GB */
  disk?: { freeMb: number; low: boolean; warn: boolean };
}

/** Claude quota of the whole account, from the last rate_limit_event in worker logs (times in seconds). */
export interface ClaudeUsage {
  fiveHour?: { pct: number; resetsAt: number };
  sevenDay?: { pct: number; resetsAt: number };
  /** When the log line was written (0 = no log yet, only the limit file). */
  at: number;
  /** Claude workers paused until this time after hitting a limit (state/claude-limit). */
  limitedUntil?: number;
}

/** Last dispatcher run as written by dispatcher.sh to state/dispatch.json (times in seconds). */
export interface DispatcherInfo {
  trigger: string;
  at: number;
  /** Last run started by launchd; the next one is due interval seconds later. */
  lastScheduled: number;
  interval: number;
  /** A run holds the lock right now. */
  running: boolean;
  /** Stopped with stop.sh: runs exit without handing out tasks. */
  paused: boolean;
}

export interface WorkerLog {
  key: string;
  running: boolean;
  modified: number;
  /** Missing when the board is unreachable or the task was deleted. */
  task?: TaskBrief;
}

export interface EpicInfo {
  project: string;
  epic: string;
  tasks: { id: number; key: string; name: string; status: string; model: string; effort: string }[];
  total: number;
  done: number;
  open: number;
  /** PR of the epic branch into the main branch (latest one), not the old per-task PRs. */
  epic_pr: {
    number: number;
    url: string;
    state: "OPEN" | "MERGED" | "CLOSED";
    /** From the PR cache (gh pr list), refreshed every minute: MERGEABLE | CONFLICTING | UNKNOWN */
    mergeable?: string | null;
    mergeStateStatus?: string | null;
    /** ISO time the PR was merged (MERGED only). */
    mergedAt?: string | null;
  } | null;
  pr: string;
  worktree: string;
  local: boolean;
  /** Last ahq epic-check result. */
  check?: EpicCheck | null;
  /** Last lines of the failed push (hook blocked it), cleared when a push succeeds. */
  pr_error?: string | null;
  /** ahq pr is running for this epic right now (push with hook test/build, then create or update the PR). */
  pr_running?: boolean;
  /** Ổ đĩa đầy chặn PR của epic: lần push báo ENOSPC, hoặc còn dưới 2 GB khi PR chưa có hay đang lỗi */
  disk_full?: boolean;
  disk_free_mb?: number;
  /** Open fix task created by ahq epic-fix (or an older sync task). */
  fix_task?: string | null;
  /** Files that differ from the main branch (only what is not merged yet). */
  files: number;
  base: string;
  compare: string;
  /** The project's main repo folder is checked out (detached) at this epic for a local test run. */
  trying: boolean;
  /** Commit của epic trên máy chưa có trên origin: lúc đó mới cần đẩy cập nhật PR bằng tay. */
  unpushed: number;
  /** Merged and cleaned up: no branch or worktree left, tasks stay on the board. */
  cleaned: boolean;
}
export interface EpicDiff {
  stat: string;
  diff: string;
  log: string;
  truncated: boolean;
}
export type EpicAction =
  | "pr"
  | "check"
  | "fix"
  | "open"
  | "terminal"
  | "cleanup"
  | "cleanupPreview"
  | "prepare"
  | "try"
  | "tryBack";

/** Result of ahq epic-check: why the epic PR cannot be merged yet (state/epic-<project>-<name>.check.json). */
export interface EpicCheck {
  at: number;
  pr: { number: number; url: string; mergeable: string; mergeStateStatus: string } | null;
  conflicts: string[];
  failing_checks: { name: string; url: string }[];
  checks_pending: boolean;
  push_error: string | null;
  cause: "conflict" | "checks" | "push" | "disk" | null;
  summary: string;
}

export type Action = "start" | "stop" | "dispatch" | "install";
export interface ActionResult {
  code: number;
  output: string;
}

/** "setup": chạy một việc cài đặt có sẵn trong terminal của app (lib/tools.sh), window là tên việc. */
export interface PtyTarget {
  session: "planner" | "workers" | "setup";
  window: string;
}
export type SetupTask = "install" | "login-claude" | "login-github";
/** Một dòng của lib/tools.sh check: công cụ hoặc tài khoản. */
export interface ToolStatus {
  name: string;
  ok: boolean;
  detail: string;
  /** Hạn đăng nhập chậm nhất (ISO), chỉ tài khoản Claude có. */
  expiresAt?: string;
}
/** Đăng nhập sắp hết hạn thì trả về câu nói còn bao lâu; còn lâu hoặc không rõ thì undefined. Hạn Claude Code đưa ra là hạn chậm
 *  nhất, đăng nhập có thể hết sớm hơn tới 3 ngày (`claude auth status --text`: "any day now, by ..."), nên đếm tới mốc sớm. */
export function loginLeft(expiresAt?: string, now = Date.now()): string | undefined {
  const last = Date.parse(expiresAt ?? "");
  const hours = (last - now) / 3600000 - 72;
  if (!(hours < 5 * 24)) return undefined;
  if (hours > 24) return `còn ${Math.ceil(hours / 24)} ngày`;
  if (hours > 1) return `còn ${Math.ceil(hours)} giờ`;
  const day = new Date(last);
  return `có thể hết bất cứ lúc nào, chậm nhất ${day.getDate()}/${day.getMonth() + 1}`;
}
export interface RepoInfo {
  path: string;
  name: string;
  branch: string;
  /** Vì sao chưa dùng được repo này (không phải git, chưa có origin...). */
  problem?: string;
}
export type BoardChoice =
  | { kind: "local" }
  | { kind: "saved"; url: string }
  | { kind: "code"; code: string }
  | { kind: "manual"; url: string; token: string };
export interface UpdateState {
  current: string;
  /** Có bản mới hơn bản đang chạy. */
  latest?: string;
  phase: "idle" | "installing";
  error?: string;
}

export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface AgentHQApi {
  getState(): Promise<AppState>;
  /** Đã cài xong (hoặc người dùng bấm Để sau): không hiện màn cài lần đầu nữa. */
  finishSetup(): Promise<AppState>;
  tools(): Promise<ToolStatus[]>;
  /** Bật board trên máy này, hoặc nối board trên server bằng mã kết nối. */
  chooseBoard(choice: BoardChoice): Promise<AppState>;
  /** Xóa mã đã lưu của một board trên server (không phải board đang dùng). */
  forgetBoard(url: string): Promise<AppState>;
  repoInfo(path: string): Promise<RepoInfo>;
  update(): Promise<UpdateState>;
  installUpdate(): Promise<UpdateState>;
  onUpdate(handler: (state: UpdateState) => void): () => void;
  saveConfig(values: Record<string, string>): Promise<AppState>;
  saveProjects(projects: Project[]): Promise<AppState>;
  /** Ghi groups.conf rồi mở/đóng cửa sổ planner cho khớp (ahq planners). */
  saveGroups(groups: Group[]): Promise<AppState>;
  /** Tiền tố mã task của từng planner, kèm gợi ý cho planner sắp thêm. null: board bản cũ chưa có, hoặc chưa nối được. */
  prefixes(extra?: string): Promise<Record<string, string> | null>;
  setPrefix(planner: string, prefix: string): Promise<void>;
  pickRepo(): Promise<string | null>;
  /** Remove a saved project everywhere (board, planner, worktrees, state); the repo itself is untouched. */
  removeProject(name: string, deleteTasks: boolean): Promise<{ output: string; state: AppState }>;
  status(): Promise<SystemStatus>;
  run(action: Action): Promise<ActionResult>;
  dispatcher(): Promise<DispatcherInfo | null>;
  /** Opens the plan file of a planner (plans/<project>.md, or plans/<group>.md) in the default editor. */
  openPlan(planner: string): Promise<ActionResult>;
  workerLogs(): Promise<WorkerLog[]>;
  readLog(key: string): Promise<string>;
  boardSummary(): Promise<BoardSummary | null>;
  epics(): Promise<EpicInfo[]>;
  /** Model trên máy (ahq models): Codex, alias Claude -> model thật. */
  models(): Promise<MachineModels>;
  epicDiff(project: string, epic: string): Promise<EpicDiff>;
  epicAction(project: string, epic: string, action: EpicAction): Promise<ActionResult>;
  boardBounds(bounds: Bounds | null): void;
  boardReload(): void;
  boardOpenExternal(): void;
  ptyOpen(target: PtyTarget, cols: number, rows: number): Promise<string>;
  ptyWrite(id: string, data: string): void;
  ptyResize(id: string, cols: number, rows: number): void;
  ptyKill(id: string): void;
  onPtyData(handler: (id: string, data: string) => void): () => void;
  onPtyExit(handler: (id: string, code: number) => void): () => void;
  onSummary(handler: (summary: BoardSummary) => void): () => void;
  onNavigate(handler: (tab: string) => void): () => void;
  /** Board nhúng báo đã có thanh công cụ riêng cho app (true) hoặc vừa tải lại trang (false). */
  onBoardEmbedded(handler: (on: boolean) => void): () => void;
}
