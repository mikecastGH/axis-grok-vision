import { cronAuthorized } from "@/lib/auth";
import { retain } from "@/lib/retention";
import { getStore } from "@/lib/store";

export const maxDuration = 60;

export async function GET(request: Request) {
  if (!cronAuthorized(request)) return Response.json({ error: "Unauthorized." }, { status: 401 });
  const store = await getStore();
  const removed = await retain(store);
  return Response.json({ ok: true, ...removed });
}
