"use client";

import { useEffect, useState } from "react";

export type CaptureKind = "snap" | "peek";

let busy: CaptureKind | null = null;
const listeners = new Set<() => void>();
const EVENT = "agv-capture-busy";

export function setCaptureBusy(kind: CaptureKind | null): void {
  busy = kind;
  for (const listener of listeners) listener();
  if (typeof window !== "undefined") window.dispatchEvent(new Event(EVENT));
}

/** Which capture (Snap now or Peek) is in progress, shared between the two buttons. */
export function useCaptureBusy(): CaptureKind | null {
  const [value, setValue] = useState<CaptureKind | null>(busy);
  useEffect(() => {
    const update = () => setValue(busy);
    listeners.add(update);
    return () => {
      listeners.delete(update);
    };
  }, []);
  return value;
}
