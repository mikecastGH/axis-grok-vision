import { clearDemo } from "@/lib/demo";
import { authorize, ownerOnly } from "@/lib/guard";
import { getStore } from "@/lib/store";

export async function POST(request: Request) {
  const access = await authorize(request);
  const denied = ownerOnly(access);
  if (denied) return denied;
  const store = await getStore();
  const removed = await clearDemo(store);
  return Response.json({ ok: true, removed });
}
