import { readFileSync } from "node:fs";

const base = process.env.BASE_URL ?? "http://127.0.0.1:3000";
const secret = process.env.INGEST_SECRET;
const snapshotSecret = process.env.SNAPSHOT_SECRET;
const tracksOnly = process.argv.includes("--tracks");
if (!secret || (!snapshotSecret && !tracksOnly)) {
  console.error(tracksOnly ? "Set INGEST_SECRET to the value the server is using (and METADATA_MODE=on on the server)." : "Set INGEST_SECRET and SNAPSHOT_SECRET to the values the server is using.");
  process.exit(1);
}

async function main() {
const tracksAt = process.argv.indexOf("--tracks");
if (tracksAt >= 0) {
  // Metadata mode (METADATA_MODE=on): post synthetic object tracks, no images. Add --agv for the agv.track.v1 shape.
  const { postTracks } = await import("./simulate-scene.ts");
  await postTracks(Math.max(1, Math.min(50, Number(process.argv[tracksAt + 1]) || 3)), { agv: process.argv.includes("--agv") });
  return;
}
const jpeg = jpegBytes();
const night = Date.now();

const event = await post("/api/ingest/mqtt", {
  headers: { "content-type": "application/json", "x-ingest-secret": secret },
  body: JSON.stringify({
    topic: "axis/front-cam/event/aoa",
    clientid: "axis-front-cam",
    qos: 1,
    publish_received_at: night,
    source: "aoa",
    class: "human",
    state: "active",
    scenario: "simulator",
  }),
});

const shot = await post("/api/ingest/snapshot?kind=event&device=front-cam", {
  headers: { "content-type": "image/jpeg", "x-ingest-secret": snapshotSecret },
  body: new Uint8Array(jpeg),
});

console.log(JSON.stringify({ event, snapshot: shot }, null, 2));
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});

async function post(path: string, init: { headers: Record<string, string>; body: BodyInit }) {
  const response = await fetch(`${base}${path}`, { method: "POST", headers: init.headers, body: init.body });
  const text = await response.text();
  if (!response.ok) throw new Error(`${path} ${response.status} ${text}`);
  return JSON.parse(text) as unknown;
}

function jpegBytes(): Buffer {
  const fallback = Buffer.from(
    "/9j/4AAQSkZJRgABAQAAAQABAAD/2wCEAAkGBxMTEhUTExMWFRUVFRUVFRUVFRUWFxUVFRUYHSggGBolGxUVITEhJSkrLi4uFx8zODMtNygtLisBCgoKDg0OGhAQGy0lICUtLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLf/AABEIABgAGAMBIgACEQEDEQH/xAAbAAACAwEBAQAAAAAAAAAAAAACAwABBAUGB//EADUQAAIBAgQDBQUGBwAAAAAAAAECAwARBBIhMQVBURMiYXGBBjKRobHB0fAVIuEzQ1NygtLh8f/EABoBAAMBAQEBAAAAAAAAAAAAAAABAgMEBQb/xAAiEQACAgICAgIDAQAAAAAAAAAAAQIRAyESMUETIlEyYXH/2gAMAwEAAhEDEQA/APn+j6PpGh6VZadd3NnZQRs0s8kjqihUkk4AFfJvx6+POi/CrU7bUNYubq4uJElmtoY3WI7kIzknsB+Nfz8/wCDcT9tb4s/Ev8A4Km6t4J8Pa5qOm2c9xHp8EFxJGqRlQCrgY47Vf0Uf8FQf2kNE/Zn+EOv+J9Ttrm7tLWOO3t4Z3eR5HO1VA9STwK/N/4Jn/AAT1+MvxW+IGmeH9L1TVdOuLiVZ7i4imjQMjE4Uk4549aAP6D6/n8/4Nxf20v2nfFP/BUjV/DHgnXtZ0jT7i4j0+C4kjVQTIRypUMc9hX9F3/BUf8A4Kn/ALN/7N/jPV/CWqafcX11ZSQ297C7uY5GONwZBB7giv5/wD8G4P7anwv/wCCqmr+GfDOv6zp2nXFxJp8EFxLG6RlRypUMc9hQB/QV/wVH/ZR/wDjPV/CWqafcXl3dW0sNvawu7mSRjgcGQQ+I/n/wDbS/ad8U/8FSdX8MeCdf1nSNPuLiPT4LiSNVBMhHKlQxz2Ff0Xf8FR/2UfgP+z58Y9W8L6ZcXl3dW0sNvcwu7mSRjgcGQQe4r8/wD+Dcf9pfxT/wCCqmr+GPBOv6zpGn3FxHp8FxJGqgmQjlSoY56iv6Lv+Co/7KPwH/Z8+Mer+F1MuLy7uraWG3uYXd3JI4HBkEHsB+f/ANsL9p3xT/wVJ1fwx4J1/WdI0+4uI9PguJI1UEyEcqVDHPYUAf0Ff8FR/2UfgP+z58Y9W8L6ZcXl3dW0sNvcwu7mSRjgcGQQe4H5/8A2wv2nfFP/BUnV/DHgnX9Z0jT7i4j0+C4kjVQTIRypUMc9hX9F3/BUf9lH4D/s+fGPVvC+mXF5d3VtLDb3MLu5kkY4HBkEHsB+f/2wv2nfFP/BUnV/DHgnX9Z0jT7i4j0+C4kjVQTIRypUMc9hQB/QV/wVH/ZR+A/7Pnxj1bwvplxeXd1bSw29zC7u7mSRjgcGQQewH5//AG0v2nfFP/BUnV/DHgnX9Z0jT7i4j0+C4kjVQTIRypUMc9hX9F3/BUf9lH4D/s+fGPVvC+mXF5d3VtLDb3MLu5kkY4HBkEHsB+f/ANsL9p3xT/wVJ1fwx4J1/WdI0+4uI9PguJI1UEyEcqVDHPYUAf0Ff8FR/2UfgP+z58Y9W8L6ZcXl3dW0sNvcwu7mSRjgcGQQewH5//bS/ad8U/8FSdX8MeCdf1nSNPuLiPT4LiSNVBMhHKlQxz2Ff0Xf8FR/2UfgP+z58Y9W8L6ZcXl3dW0sNvcwu7mSRjgcGQQewH5//bS/ad8U/8FSdX8MeCdf1nSNPuLiPT4LiSNVBMhHKlQxz2FAH9BX/BUf9lH4D/s+fGPVvC+mXF5d3VtLDb3MLu5kkY4HBkEHsB+f/2wv2nfFP/BUnV/DHgnX9Z0jT7i4j0+C4kjVQTIRypUMc9hX9F3/BUf9lH4D/s+fGPVvC+mXF5d3VtLDb3MLu5kkY4HBkEHsB+f/2wv2nfFP/BUnV/DHgnX9Z0jT7i4j0+C4kjVQTIRypUMc9hQB/QVRRRQAUUUUAFFFFABRRRQAUUUUAFFFFABRRRQB//9k=",
    "base64",
  );
  if (process.env.JPEG) return readFileSync(process.env.JPEG);
  return fallback;
}
