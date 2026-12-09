import { NextResponse, type NextRequest } from "next/server";
import { assistantAuthorized, ownerSession, readCookie, sessionCookieName } from "@/lib/auth";
import { assistantRouteAllowed, isStateChange, originAllowed } from "@/lib/guard";
import { NO_STORE } from "@/lib/http";
import { getStore } from "@/lib/store";

export async function proxy(request: NextRequest) {
  if (isStateChange(request.method) && !originAllowed(request)) {
    return NextResponse.json({ error: "Cross-origin request blocked." }, { status: 403, headers: { "Cache-Control": NO_STORE } });
  }
  if (assistantAuthorized(request)) {
    if (assistantRouteAllowed(request)) return NextResponse.next();
    return NextResponse.json({ error: "This token cannot call that." }, { status: 403, headers: { "Cache-Control": NO_STORE } });
  }
  const store = await getStore();
  const meta = await store.getMeta();
  const token = request.cookies.get(sessionCookieName())?.value ?? readCookie(request.headers.get("cookie") ?? "", sessionCookieName());
  if (ownerSession(token, process.env.SESSION_SECRET, meta.sessionVersion)) return NextResponse.next();
  if (request.nextUrl.pathname.startsWith("/api/")) {
    return NextResponse.json({ error: "Sign in required." }, { status: 401, headers: { "Cache-Control": NO_STORE } });
  }
  const url = request.nextUrl.clone();
  url.pathname = "/login";
  url.search = "";
  if (request.nextUrl.pathname !== "/") url.searchParams.set("next", request.nextUrl.pathname);
  return NextResponse.redirect(url);
}

export const config = {
  matcher: [
    "/((?!login|api/ingest|api/cron|api/auth/login|api/health|robots.txt|_next/static|_next/image|favicon.ico|icon.svg|demo/|.*\\.svg$).*)",
  ],
};
