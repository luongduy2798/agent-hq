/** Shapes passed between the main process and the renderer. */

export interface Project {
  name: string;
  path: string;
  branch: string;
  test: string;
}

/** Keys of config.env the app shows. Secrets come back only as "set or not". */
export const CONFIG_FIELDS = [
  { key: "AHQ_URL", label: "Board URL", secret: false },
  { key: "AHQ_TOKEN", label: "Board API token", secret: true },
  { key: "MAX_WORKERS", label: "Số worker chạy cùng lúc", secret: false },
  { key: "AUTO_PR", label: "Tự tạo PR khi task xong (1/0)", secret: false },
  { key: "DEFAULT_MODEL", label: "Model mặc định của worker", secret: false },
  { key: "DEFAULT_EFFORT", label: "Effort mặc định", secret: false },
  { key: "WORKER_MAX_TURNS", label: "Số lượt tối đa mỗi lần chạy", secret: false },
  { key: "PLANNER_MODEL", label: "Model của planner", secret: false },
  { key: "DISPATCH_INTERVAL", label: "Chu kỳ dispatcher (giây)", secret: false },
  { key: "ESCALATE_AFTER_MIN", label: "Báo câu hỏi chờ quá (phút)", secret: false },
  { key: "TELEGRAM_BOT_TOKEN", label: "Telegram bot token", secret: true },
  { key: "TELEGRAM_CHAT_ID", label: "Telegram chat id", secret: false },
] as const;
export type ConfigKey = (typeof CONFIG_FIELDS)[number]["key"];

export interface AppState {
  hqDir: string;
  hqValid: boolean;
  configExists: boolean;
  /** Plain values for normal keys; "" or "•••" (set) for secrets. */
  config: Record<string, string>;
  projects: Project[];
}

export interface ServiceStatus {
  name: string;
  ok: boolean;
  detail: string;
}
export interface SystemStatus {
  services: ServiceStatus[];
  plannerWindows: string[];
  workerWindows: string[];
  log: string;
}

export interface BoardSummary {
  ok: boolean;
  error?: string;
  needs: { key: string; name: string; project: string; question: string }[];
  failed: { key: string; name: string }[];
  running: number;
  review: number;
}

export interface WorkerLog {
  key: string;
  running: boolean;
  modified: number;
}

export interface EpicInfo {
  project: string;
  epic: string;
  tasks: { key: string; name: string; status: string }[];
  total: number;
  done: number;
  open: number;
  pr: string;
  worktree: string;
  local: boolean;
  /** Files that differ from the main branch (only what is not merged yet). */
  files: number;
  base: string;
  compare: string;
  /** Merged and cleaned up: no branch or worktree left, tasks stay on the board. */
  cleaned: boolean;
}
export interface EpicDiff {
  stat: string;
  diff: string;
  log: string;
  truncated: boolean;
}
export type EpicAction = "pr" | "open" | "terminal" | "cleanup" | "cleanupPreview";

export type Action = "start" | "stop" | "dispatch" | "install";
export interface ActionResult {
  code: number;
  output: string;
}

export interface PtyTarget {
  session: "planner" | "workers";
  window: string;
}

export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface AgentHQApi {
  getState(): Promise<AppState>;
  chooseHqDir(): Promise<AppState>;
  saveConfig(values: Record<string, string>): Promise<AppState>;
  saveProjects(projects: Project[]): Promise<AppState>;
  pickRepo(): Promise<string | null>;
  status(): Promise<SystemStatus>;
  run(action: Action): Promise<ActionResult>;
  workerLogs(): Promise<WorkerLog[]>;
  readLog(key: string): Promise<string>;
  boardSummary(): Promise<BoardSummary | null>;
  epics(): Promise<EpicInfo[]>;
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
}
