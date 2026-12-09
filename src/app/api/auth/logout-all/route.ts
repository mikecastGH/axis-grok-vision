import { NextResponse } from "next/server";
import { cookieIsSecure, sessionCookieName } from "@/lib/auth";
import { authorize, ownerOnly } from "@/lib/guard";
import { NO_STORE } from "@/lib/http";
import { getStore } from "@/lib/store";

export async function POST(request: Request) {
  const access = await authorize(request);
  const denied = ownerOnly(access);
  if (denied) return denied;
  const store = await getStore();
  await store.bumpSessionVersion();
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
