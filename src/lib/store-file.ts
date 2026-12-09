import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { createMemoryStore, emptyStoreData } from "@/lib/store-memory";
import type { Store, StoreData } from "@/lib/types";

export async function openFileStore(path: string): Promise<Store> {
  const initial = readStore(path);
  return createMemoryStore(initial, (data) => writeStore(path, data));
}

function readStore(path: string): StoreData {
  try {
    const raw = readFileSync(path, "utf8");
    const parsed = JSON.parse(raw) as StoreData;
    if (!parsed.events || !parsed.settings) return emptyStoreData();
    return parsed;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyStoreData();
    throw error;
  }
}

function writeStore(path: string, data: StoreData): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(data));
  renameSync(tmp, path);
}
