"use client";

import { useState } from "react";

type Turn = { role: "user" | "assistant"; content: string; toolsUsed?: string[] };

const SUGGESTIONS = ["Did anyone come by today?", "When did the fox show up?", "Any cars overnight?"];

export function ChatBox() {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [text, setText] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function ask(question: string) {
    const trimmed = question.trim();
    if (!trimmed || pending) return;
    const history = turns.map(({ role, content }) => ({ role, content }));
    setTurns((current) => [...current, { role: "user", content: trimmed }]);
    setText("");
    setPending(true);
    setError(null);
    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: trimmed, history }),
      });
      const data = (await response.json()) as { answer?: string; toolsUsed?: string[]; error?: string };
      if (!response.ok || !data.answer) {
        setError(data.error ?? "The house could not answer that.");
        return;
      }
      setTurns((current) => [...current, { role: "assistant", content: data.answer ?? "", toolsUsed: data.toolsUsed }]);
    } catch {
      setError("The house could not answer that.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div>
      <div className="flex flex-col gap-3">
        {turns.length === 0 ? (
          <div className="flex flex-col gap-2">
            {SUGGESTIONS.map((suggestion) => (
              <button key={suggestion} type="button" onClick={() => ask(suggestion)} className="h-12 rounded-2xl border border-line bg-panel px-4 text-left text-sm">
                {suggestion}
              </button>
            ))}
          </div>
        ) : (
          turns.map((turn, index) => (
            <div key={`${turn.role}-${index}`} className={`max-w-[95%] rounded-2xl px-4 py-3 text-sm leading-6 ${turn.role === "user" ? "ml-auto bg-amber text-ink" : "bg-panel"}`}>
              <p>{turn.content}</p>
              {turn.toolsUsed && turn.toolsUsed.length > 0 ? <p className="mt-2 text-xs text-muted">Checked the event log</p> : null}
            </div>
          ))
        )}
      </div>
      {error ? (
        <p role="alert" className="mt-3 text-sm text-coral">
          {error}
        </p>
      ) : null}
      <form
        className="mt-4 flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void ask(text);
        }}
      >
        <label className="sr-only" htmlFor="question">
          Ask about the house
        </label>
        <input
          id="question"
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder="Ask about today"
          className="h-12 min-w-0 flex-1 rounded-2xl border border-line bg-panel px-4 text-base"
        />
        <button type="submit" disabled={pending} className="h-12 rounded-2xl bg-paper px-4 text-sm font-semibold text-ink disabled:opacity-60">
          {pending ? "…" : "Ask"}
        </button>
      </form>
    </div>
  );
}
