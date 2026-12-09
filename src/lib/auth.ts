import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

export const SESSION_MS = 1000 * 60 * 60 * 24 * 7;
const LOCK_MS = 1000 * 60 * 15;
export const LOGIN_LOCK_AFTER = 8;

export function cookieIsSecure(): boolean {
  return process.env.VERCEL === "1";
}

export function sessionCookieName(): string {
  return cookieIsSecure() ? "__Host-agv_session" : "agv_session";
}

export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) {
    timingSafeEqual(left, left);
    return false;
  }
  return timingSafeEqual(left, right);
}

export function verifyPassword(password: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const stored = env.OWNER_PASSWORD_HASH?.trim();
  if (stored) return verifyScrypt(password, stored);
  const plain = env.OWNER_PASSWORD ?? "";
  if (!plain) return false;
  const salt = env.SESSION_SECRET || "agv-login";
  const actual = scryptSync(password, salt, 32);
  const expected = scryptSync(plain, salt, 32);
  return timingSafeEqual(actual, expected);
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 32).toString("hex");
  return `scrypt$${salt}$${hash}`;
}

function verifyScrypt(password: string, stored: string): boolean {
  const [scheme, salt, hash] = stored.split("$");
  if (scheme !== "scrypt" || !salt || !hash) return false;
  const actual = scryptSync(password, salt, 32);
  const expected = Buffer.from(hash, "hex");
  if (actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}

export function signSession(secret: string, sessionVersion: number, now = Date.now()): string {
  const exp = now + SESSION_MS;
  const payload = `v2.${exp}.${sessionVersion}`;
  const sig = createHmac("sha256", secret).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

export function ownerSession(token: string | undefined, secret: string | undefined, sessionVersion: number, now = Date.now()): boolean {
  if (!token || !secret) return false;
  const parts = token.split(".");
  if (parts.length !== 4) return false;
  const [version, expRaw, sessionRaw, sig] = parts;
  if (version !== "v2" || !expRaw || !sessionRaw || !sig) return false;
  const exp = Number(expRaw);
  const presented = Number(sessionRaw);
  if (!Number.isFinite(exp) || exp < now || presented !== sessionVersion) return false;
  const expected = createHmac("sha256", secret).update(`${version}.${expRaw}.${sessionRaw}`).digest("base64url");
  return safeEqual(sig, expected);
}

export function bearerToken(request: Request): string | null {
  const header = request.headers.get("authorization");
  if (!header?.toLowerCase().startsWith("bearer ")) return null;
  return header.slice(7).trim();
}

export function assistantAuthorized(request: Request, env: NodeJS.ProcessEnv = process.env): boolean {
  const expected = env.ASSISTANT_TOKEN?.trim();
  const presented = bearerToken(request);
  if (!expected || !presented) return false;
  return safeEqual(presented, expected);
}

export function cronAuthorized(request: Request, env: NodeJS.ProcessEnv = process.env): boolean {
  const expected = env.CRON_SECRET?.trim();
  const presented = bearerToken(request);
  if (!expected || !presented) return false;
  return safeEqual(presented, expected);
}

/** Header or HTTP Basic password. Query strings are never accepted. */
export function secretMatches(request: Request, expected: string | undefined): boolean {
  const secret = expected?.trim();
  if (!secret) return false;
  const header = request.headers.get("x-ingest-secret");
  if (header && safeEqual(header, secret)) return true;
  const basic = request.headers.get("authorization");
  if (basic?.toLowerCase().startsWith("basic ")) {
    const decoded = Buffer.from(basic.slice(6), "base64").toString("utf8");
    const password = decoded.slice(decoded.indexOf(":") + 1);
    if (password && safeEqual(password, secret)) return true;
  }
  return false;
}

export function readCookie(header: string, name: string): string | undefined {
  for (const part of header.split(";")) {
    const [rawKey, ...rest] = part.trim().split("=");
    if (rawKey === name) return decodeURIComponent(rest.join("="));
  }
  return undefined;
}

export function loginLocked(failures: number, lockedUntil: string | null, now = Date.now()): boolean {
  if (!lockedUntil) return false;
  return failures >= LOGIN_LOCK_AFTER && Date.parse(lockedUntil) > now;
}

export function nextLoginFailure(failures: number, now = Date.now()): { failures: number; lockedUntil: string | null } {
  const count = failures + 1;
  if (count >= LOGIN_LOCK_AFTER) {
    return { failures: count, lockedUntil: new Date(now + LOCK_MS).toISOString() };
  }
  return { failures: count, lockedUntil: null };
}
