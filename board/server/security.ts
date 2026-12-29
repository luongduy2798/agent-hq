import { createHash, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { AppError, type Env, exec, get, later, now } from "./types";

export function b64(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes));
}
export function unb64(value: string) {
  const normalized = value.replaceAll("-", "+").replaceAll("_", "/");
  return Uint8Array.from(
    atob(normalized + "=".repeat((4 - (normalized.length % 4)) % 4)),
    (c) => c.charCodeAt(0),
  );
}
export function randomToken() {
  return b64(crypto.getRandomValues(new Uint8Array(32)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}
export async function digest(value: string) {
  return b64(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
    ),
  );
}
export async function passwordMatches(password: string, stored: string) {
  if (!stored.startsWith("hmac1:"))
    throw new AppError("server_not_configured", 503);
  const [, salt, expected] = stored.split(":");
  if (!salt || !expected) throw new AppError("server_not_configured", 503);
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  let actual = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, unb64(salt)),
  );
  for (let count = 1; count < 1000; count++)
    actual = new Uint8Array(await crypto.subtle.sign("HMAC", key, actual));
  const target = unb64(expected);
  let difference = actual.length ^ target.length;
  actual.forEach((value, index) => {
    difference |= value ^ target[index];
  });
  return difference === 0;
}

/** Agent access: `Authorization: Bearer <API_TOKEN>`. */
export function bearerMatches(request: Request, env: Env) {
  const header = request.headers.get("Authorization") || "";
  const match = header.match(/^Bearer\s+(\S+)$/i);
  if (!match || !env.API_TOKEN) return false;
  const hash = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(hash(match[1]), hash(env.API_TOKEN));
}

export interface Session {
  id: string;
  csrf: string;
  expires_at: string;
}
export async function session(request: Request, env: Env) {
  const raw = request.headers
    .get("Cookie")
    ?.match(/(?:^|;\s*)ahq_session=([A-Za-z0-9_-]{43})/)?.[1];
  if (!raw) throw new AppError("unauthenticated", 401);
  const found = get<Session>(
    env,
    "SELECT * FROM sessions WHERE id=? AND expires_at>?",
    await digest(raw + env.SESSION_SECRET),
    now(),
  );
  if (!found) throw new AppError("unauthenticated", 401);
  return found;
}
export function originCheck(request: Request, env: Env) {
  if (request.headers.get("Origin") !== new URL(env.APP_ORIGIN).origin)
    throw new AppError("invalid_origin", 403);
}
export function csrfCheck(request: Request, current: Session) {
  if (request.headers.get("X-CSRF-Token") !== current.csrf)
    throw new AppError("invalid_csrf", 403);
}
export function sessionCookie(token: string, env: Env, expired = false) {
  return `ahq_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${expired ? 0 : 604800}${env.APP_ORIGIN.startsWith("https:") ? "; Secure" : ""}`;
}
export async function login(
  request: Request,
  env: Env,
  password: string,
  remoteAddress?: string,
) {
  const peer = remoteAddress?.replace(/^::ffff:(?=\d+\.)/i, "");
  const forwarded = request.headers.get("X-Real-IP");
  const clientIp =
    peer && peer === env.TRUSTED_PROXY_IP && forwarded && isIP(forwarded)
      ? forwarded
      : peer || "local";
  const id = await digest(clientIp + env.SESSION_SECRET);
  const limit = get<{ attempts: number; expires_at: string }>(
    env,
    "SELECT * FROM login_limits WHERE id=?",
    id,
  );
  if (limit && limit.expires_at > now() && limit.attempts >= 8)
    throw new AppError("login_rate_limited", 429);
  exec(
    env,
    `INSERT INTO login_limits VALUES (?,1,?) ON CONFLICT(id) DO UPDATE SET attempts=CASE WHEN expires_at<? THEN 1 ELSE attempts+1 END,expires_at=CASE WHEN expires_at<? THEN excluded.expires_at ELSE expires_at END`,
    id,
    later(900000),
    now(),
    now(),
  );
  if (!(await passwordMatches(password, env.ADMIN_PASSWORD_HASH)))
    throw new AppError("invalid_password", 401);
  return newSession(env);
}
async function newSession(env: Env) {
  const token = randomToken(),
    csrf = randomToken();
  exec(env, "DELETE FROM sessions WHERE expires_at<?", now());
  exec(
    env,
    "INSERT INTO sessions VALUES (?,?,?)",
    await digest(token + env.SESSION_SECRET),
    csrf,
    later(604800000),
  );
  return { token, csrf };
}

// Link đăng nhập một lần cho app: dùng được một lần, trong 60 giây
const appCodes = new Map<string, number>();
export function appLoginCode() {
  for (const [code, until] of appCodes)
    if (until < Date.now()) appCodes.delete(code);
  const code = randomToken();
  appCodes.set(code, Date.now() + 60000);
  return code;
}
export async function appLogin(env: Env, code: string) {
  const until = appCodes.get(code);
  appCodes.delete(code);
  if (!until || until < Date.now()) throw new AppError("link_expired", 401);
  return newSession(env);
}
export async function jsonBody(
  request: Request,
  maximum = 262144,
): Promise<Record<string, any>> {
  if (!request.headers.get("Content-Type")?.startsWith("application/json"))
    throw new AppError("json_required", 415);
  const text = await boundedText(request, maximum);
  try {
    const data = JSON.parse(text);
    if (!data || typeof data !== "object" || Array.isArray(data)) throw 0;
    return data;
  } catch {
    throw new AppError("invalid_json");
  }
}
export async function boundedText(
  source: { body: ReadableStream<Uint8Array> | null },
  maximum = 262144,
) {
  const reader = source.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let total = 0,
    text = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maximum) {
        await reader.cancel();
        throw new AppError("body_too_large", 413);
      }
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    reader.releaseLock();
  }
}
export function textField(value: unknown, name: string, max = 100) {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.length > max ||
    [...value].some(
      (char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127,
    )
  )
    throw new AppError(`invalid_${name}`);
  return value.trim();
}
