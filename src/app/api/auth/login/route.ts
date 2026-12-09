import { NextResponse } from "next/server";
import { cookieIsSecure, nextLoginFailure, sessionCookieName, signSession, verifyPassword, loginLocked, SESSION_MS } from "@/lib/auth";
import { originAllowed } from "@/lib/guard";
import { json } from "@/lib/http";
import { clientIp } from "@/lib/rate-limit";
import { getStore } from "@/lib/store";
import { sleep } from "@/lib/time";

export async function POST(request: Request) {
  if (!originAllowed(request)) return json({ error: "Cross-origin request blocked." }, 403);
  const secret = process.env.SESSION_SECRET;
  if (!secret || (!process.env.OWNER_PASSWORD && !process.env.OWNER_PASSWORD_HASH)) {
    return json({ error: "Owner sign-in is not configured." }, 503);
  }
  const ip = clientIp(request);
  const store = await getStore();
  const existing = await store.getLoginAttempt(ip);
  if (existing && loginLocked(existing.failures, existing.lockedUntil)) {
    await sleep(300);
    return json({ error: "Too many attempts. Wait a few minutes." }, 429);
  }
  const body = (await request.json().catch(() => null)) as { password?: string } | null;
  const password = body?.password ?? "";
  if (!verifyPassword(password)) {
    const prior = existing && existing.lockedUntil && Date.parse(existing.lockedUntil) <= Date.now() ? 0 : existing?.failures ?? 0;
    await store.saveLoginAttempt({ ip, ...nextLoginFailure(prior) });
    await sleep(300);
    return json({ error: "That password did not match." }, 401);
  }
  await store.clearLoginAttempt(ip);
  const meta = await store.getMeta();
  const response = NextResponse.json({ ok: true }, { headers: { "Cache-Control": "private, no-store" } });
  response.cookies.set({
    name: sessionCookieName(),
    value: signSession(secret, meta.sessionVersion),
    httpOnly: true,
    sameSite: "strict",
    secure: cookieIsSecure(),
    path: "/",
    maxAge: SESSION_MS / 1000,
  });
  return response;
}
