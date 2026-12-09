import { assistantAuthorized, ownerSession, readCookie, sessionCookieName } from "@/lib/auth";
import { json } from "@/lib/http";
import { getStore } from "@/lib/store";


export function assistantRouteAllowed(request: Request): boolean {
  const path = new URL(request.url).pathname;
  const method = request.method.toUpperCase();
  if (method === "GET" && (path === "/api/events" || path === "/api/stories" || path === "/api/media")) return true;
  if (method === "POST" && (path === "/api/snap" || path === "/api/chat")) return true;
  return false;
}

export function originAllowed(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  const allowed = new Set<string>();
  const configured = process.env.APP_ORIGIN?.trim().replace(/\/$/, "");
  if (configured) allowed.add(configured.startsWith("http") ? configured : `https://${configured}`);
  try {
    allowed.add(new URL(request.url).origin);
  } catch {
    /* The platform URL can differ from the browser host. */
  }
  const host = request.headers.get("x-forwarded-host") || request.headers.get("host");
  const forwardedProto = request.headers.get("x-forwarded-proto");
  const proto = forwardedProto || (origin.startsWith("http://") ? "http" : "https");
  if (host) allowed.add(`${proto}://${host}`);
  const production = process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  if (production) {
    allowed.add(production);
    allowed.add(`https://${production}`);
  }
  return allowed.has(origin);
}

export function isStateChange(method: string): boolean {
  return method === "POST" || method === "PUT" || method === "PATCH" || method === "DELETE";
}

export async function authorize(request: Request): Promise<"owner" | "assistant" | Response> {
  if (isStateChange(request.method) && !originAllowed(request)) {
    return json({ error: "Cross-origin request blocked." }, 403);
  }
  if (assistantAuthorized(request)) {
    if (assistantRouteAllowed(request)) return "assistant";
    return json({ error: "This token cannot call that." }, 403);
  }
  const store = await getStore();
  const meta = await store.getMeta();
  const cookie = readCookie(request.headers.get("cookie") ?? "", sessionCookieName());
  if (ownerSession(cookie, process.env.SESSION_SECRET, meta.sessionVersion)) return "owner";
  return json({ error: "Sign in required." }, 401);
}

export function ownerOnly(access: "owner" | "assistant" | Response): Response | null {
  if (access instanceof Response) return access;
  if (access !== "owner") return json({ error: "Sign in required." }, 403);
  return null;
}
