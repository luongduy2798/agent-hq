import type { SQLiteDatabase } from "./node-db";

export interface Env {
  database: SQLiteDatabase;
  assets: StaticAssets;
  APP_ORIGIN: string;
  TRUSTED_PROXY_IP?: string;
  /** Tên container của proxy đứng trước, thay cho IP cố định. */
  TRUSTED_PROXY_HOST?: string;
  ADMIN_PASSWORD_HASH: string;
  SESSION_SECRET: string;
  API_TOKEN: string;
  /** "1": app Agent HQ dùng API_TOKEN lấy link đăng nhập một lần (board chạy ngay trên máy, không ai biết mật khẩu). */
  APP_LOGIN?: string;
}
export interface PreparedStatement {
  bind(...values: unknown[]): PreparedStatement;
  run(): Promise<{ meta: { changes: number; last_row_id: number } }>;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
}
export interface StaticAssets {
  fetch(request: Request): Promise<Response>;
}
export interface RequestContext {
  remoteAddress?: string;
}
export class AppError extends Error {
  constructor(
    public code: string,
    public status = 400,
  ) {
    super(code);
  }
}
export const now = () => new Date().toISOString();
export const later = (ms: number) => new Date(Date.now() + ms).toISOString();

type SQLValue = null | number | bigint | string;
const values = (args: unknown[]) =>
  args.map((value) =>
    value === undefined ? null : typeof value === "boolean" ? +value : value,
  ) as SQLValue[];

// node:sqlite is synchronous, so a sequence of these calls without an await in
// between cannot interleave with another request.
export const get = <T>(env: Env, sql: string, ...args: unknown[]) =>
  (env.database.raw.prepare(sql).get(...values(args)) as T | undefined) ?? null;
export const all = <T>(env: Env, sql: string, ...args: unknown[]) =>
  env.database.raw.prepare(sql).all(...values(args)) as T[];
export const exec = (env: Env, sql: string, ...args: unknown[]) => {
  const result = env.database.raw.prepare(sql).run(...values(args));
  return {
    changes: Number(result.changes),
    lastId: Number(result.lastInsertRowid),
  };
};
export function transaction<T>(env: Env, fn: () => T): T {
  env.database.raw.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    env.database.raw.exec("COMMIT");
    return result;
  } catch (error) {
    env.database.raw.exec("ROLLBACK");
    throw error;
  }
}
export function classify(error: unknown) {
  return error instanceof AppError ? error.code : "internal_error";
}
