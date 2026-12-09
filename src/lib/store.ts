import { join } from "node:path";
import { isDemoMode } from "@/lib/config";
import { seedDemoIfEmpty } from "@/lib/demo";
import { openFileStore } from "@/lib/store-file";
import { createNeonStore } from "@/lib/store-neon";
import type { Store } from "@/lib/types";

let singleton: Promise<Store> | null = null;

export function getStore(): Promise<Store> {
  if (!singleton) singleton = openStore();
  return singleton;
}

async function openStore(): Promise<Store> {
  if (!process.env.DATABASE_URL && process.env.VERCEL) {
    console.warn(JSON.stringify({ msg: "database_missing", detail: "DATABASE_URL is required for events to persist on Vercel." }));
  }
  const store = process.env.DATABASE_URL
    ? await createNeonStore(process.env.DATABASE_URL)
    : await openFileStore(process.env.STORE_PATH || join(process.cwd(), "data", "store.json"));
  if (isDemoMode()) await seedDemoIfEmpty(store);
  return store;
}
