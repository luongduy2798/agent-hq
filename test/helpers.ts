import { createHmac } from "node:crypto";
import { resolve } from "node:path";
import { handleRequest } from "../server/index";
import { SQLiteDatabase, applyMigrations } from "../server/node-db";
import type { ImportOptions } from "../server/notion";
import type { Env } from "../server/types";

export const ORIGIN = "http://board.test";
export const TOKEN = "test-api-token-0123456789abcdefghijklmnop";
export const PASSWORD = "correct horse";

function hashPassword(password: string) {
  const salt = Buffer.from("0123456789abcdef");
  let hash = createHmac("sha256", password).update(salt).digest();
  for (let count = 1; count < 1000; count++)
    hash = createHmac("sha256", password).update(hash).digest();
  const encoded = (value: Buffer) => value.toString("base64url");
  return `hmac1:${encoded(salt)}:${encoded(hash)}`;
}

export async function makeEnv(extra: Partial<Env> = {}) {
  const database = new SQLiteDatabase(":memory:");
  await applyMigrations(database, resolve("migrations"));
  return {
    database,
    assets: { fetch: async () => new Response("index") },
    APP_ORIGIN: ORIGIN,
    ADMIN_PASSWORD_HASH: hashPassword(PASSWORD),
    SESSION_SECRET: "session-secret",
    API_TOKEN: TOKEN,
    ...extra,
  } as Env;
}

/** Calls the app as an agent with the bearer token. */
export async function agent(
  env: Env,
  method: string,
  path: string,
  body?: unknown,
  options: ImportOptions = {},
  actor = "planner",
) {
  const response = await handleRequest(
    new Request(`${ORIGIN}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        "X-AHQ-Actor": actor,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    env,
    {},
    options,
  );
  return { status: response.status, body: (await response.json()) as any };
}

export async function raw(env: Env, path: string, init: RequestInit = {}) {
  const response = await handleRequest(
    new Request(`${ORIGIN}${path}`, init),
    env,
    { remoteAddress: "10.0.0.5" },
  );
  return {
    status: response.status,
    headers: response.headers,
    body: (await response.json()) as any,
  };
}
