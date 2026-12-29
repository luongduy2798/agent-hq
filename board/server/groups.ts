import { AppError, type Env, exec, get, now } from "./types";

/**
 * Nhóm dự án (groups.conf trên máy Mac): nhiều repo dùng chung một planner. Board chỉ dùng để lọc
 * (chọn nhóm thì thấy task của mọi dự án trong nhóm); task vẫn thuộc từng dự án.
 */
export interface ProjectGroup {
  name: string;
  projects: string[];
}

const KEY = "groups";
const GROUP = /^[\w.-]{1,40}$/;
const PROJECT = /^[\w.-]{1,100}$/;

export function listGroups(env: Env): ProjectGroup[] {
  const row = get<{ value: string }>(env, "SELECT value FROM settings WHERE key = ?", KEY);
  return row ? (JSON.parse(row.value) as ProjectGroup[]) : [];
}

/** Thay cả danh sách (ahq sync-projects gửi các nhóm hợp lệ trong groups.conf). */
export function setGroups(env: Env, body: Record<string, unknown>) {
  const list = body.groups;
  if (!Array.isArray(list) || list.length > 50) throw new AppError("invalid_groups");
  const seen = new Set<string>();
  const groups: ProjectGroup[] = list.map((item) => {
    const g = item as Record<string, unknown>;
    if (typeof g.name !== "string" || !GROUP.test(g.name) || seen.has(g.name)) throw new AppError("invalid_groups");
    seen.add(g.name);
    const projects = g.projects;
    if (
      !Array.isArray(projects) ||
      projects.length < 2 ||
      projects.length > 50 ||
      projects.some((p) => typeof p !== "string" || !PROJECT.test(p))
    )
      throw new AppError("invalid_groups");
    return { name: g.name, projects: [...new Set(projects as string[])] };
  });
  exec(
    env,
    "INSERT INTO settings (key, value, updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    KEY,
    JSON.stringify(groups),
    now(),
  );
  return listGroups(env);
}
