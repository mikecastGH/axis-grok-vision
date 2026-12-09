import { isDemoMode } from "@/lib/config";

export async function GET(request: Request) {
  request.headers.get("user-agent");
  return Response.json({ ok: true, demo: isDemoMode() });
}
