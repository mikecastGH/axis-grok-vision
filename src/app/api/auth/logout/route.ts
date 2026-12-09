import { NextResponse } from "next/server";
import { cookieIsSecure, sessionCookieName } from "@/lib/auth";
import { originAllowed } from "@/lib/guard";
import { json, NO_STORE } from "@/lib/http";

export async function POST(request: Request) {
  if (!originAllowed(request)) return json({ error: "Cross-origin request blocked." }, 403);
  const response = NextResponse.json({ ok: true }, { headers: { "Cache-Control": NO_STORE } });
  response.cookies.set({
    name: sessionCookieName(),
    value: "",
    httpOnly: true,
    sameSite: "strict",
    secure: cookieIsSecure(),
    path: "/",
    maxAge: 0,
  });
  return response;
}
