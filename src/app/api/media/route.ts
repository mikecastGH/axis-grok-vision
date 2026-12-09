import { authorize } from "@/lib/guard";
import { json, mediaHeaders } from "@/lib/http";
import { getMedia } from "@/lib/media";

export async function GET(request: Request) {
  const access = await authorize(request);
  if (access instanceof Response) return access;
  const key = new URL(request.url).searchParams.get("key");
  if (!key) return json({ error: "Missing key." }, 400);
  try {
    const media = await getMedia(key);
    if (!media) return new Response("Not found.", { status: 404, headers: mediaHeaders("text/plain") });
    const headers = mediaHeaders(media.contentType);
    return new Response(new Uint8Array(media.bytes), { headers });
  } catch {
    return new Response("Not found.", { status: 404, headers: mediaHeaders("text/plain") });
  }
}
