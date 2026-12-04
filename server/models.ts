import { AppError, type Env, exec, get, now } from "./types";
import { CODEX_SLUG } from "./tasks";

/** Model Codex có trên máy Mac (`codex debug models`), để web cho chọn. */
export interface CodexModel {
  slug: string;
  name: string;
  /** Mô tả của Codex ("Fast, go-to model for coding..."). */
  desc: string;
  efforts: string[];
}

/** Model trên máy Mac, do `ahq models --sync` gửi lên (dispatcher chạy mỗi 6 giờ). */
export interface MachineModels {
  codex: CodexModel[];
  /** Model Codex dùng khi task chọn "codex" (model trong ~/.codex/config.toml). */
  codex_default: string;
  /** Alias Claude -> model thật lần chạy gần nhất (sonnet -> claude-sonnet-5-5). */
  claude: Record<string, string>;
  updated_at: string | null;
}

const KEY = "models";
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:\/-]{0,79}$/;
const EFFORT = /^[a-z]{1,16}$/;

export function machineModels(env: Env): MachineModels {
  const row = get<{ value: string; updated_at: string }>(
    env,
    "SELECT value, updated_at FROM settings WHERE key = ?",
    KEY,
  );
  if (!row) return { codex: [], codex_default: "", claude: {}, updated_at: null };
  return { ...(JSON.parse(row.value) as Omit<MachineModels, "updated_at">), updated_at: row.updated_at };
}

export function setMachineModels(env: Env, body: Record<string, unknown>) {
  const list = body.codex ?? [];
  if (!Array.isArray(list) || list.length > 100) throw new AppError("invalid_models");
  const codex: CodexModel[] = list.map((item) => {
    const m = item as Record<string, unknown>;
    if (typeof m.slug !== "string" || !CODEX_SLUG.test(m.slug)) throw new AppError("invalid_models");
    const name = typeof m.name === "string" && m.name.trim() ? m.name.trim().slice(0, 80) : m.slug;
    const efforts = Array.isArray(m.efforts)
      ? m.efforts.filter((e): e is string => typeof e === "string" && EFFORT.test(e)).slice(0, 10)
      : [];
    const desc = typeof m.desc === "string" ? m.desc.trim().slice(0, 200) : "";
    return { slug: m.slug, name, desc, efforts };
  });
  const def = body.codex_default ?? "";
  if (typeof def !== "string" || (def && !MODEL_ID.test(def))) throw new AppError("invalid_models");
  const map = body.claude ?? {};
  if (typeof map !== "object" || map === null || Array.isArray(map)) throw new AppError("invalid_models");
  const claude: Record<string, string> = {};
  for (const [alias, id] of Object.entries(map)) {
    if (!["haiku", "sonnet", "opus"].includes(alias)) continue;
    if (typeof id !== "string" || !MODEL_ID.test(id)) throw new AppError("invalid_models");
    claude[alias] = id;
  }
  exec(
    env,
    "INSERT INTO settings (key, value, updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    KEY,
    JSON.stringify({ codex, codex_default: def, claude }),
    now(),
  );
  return machineModels(env);
}
