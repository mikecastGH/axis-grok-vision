"use client";

export default function Error({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="px-4 py-8">
      <h1 className="font-serif text-3xl">Something went wrong</h1>
      <p className="mt-2 text-sm text-muted">{error.message || "The dashboard could not load."}</p>
      <button type="button" onClick={reset} className="mt-4 h-12 rounded-2xl bg-amber px-5 font-semibold text-ink">
        Try again
      </button>
    </div>
  );
}
