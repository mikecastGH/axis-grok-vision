import { ChatBox } from "@/components/chat-box";

export default function Page() {
  return (
    <div className="px-4">
      <h1 className="mt-2 font-serif text-4xl">Ask the house</h1>
      <p className="mt-2 text-sm leading-6 text-muted">Questions stay on the event log, the captions, and the snapshots. Nothing here listens to audio.</p>
      <div className="mt-5">
        <ChatBox />
      </div>
    </div>
  );
}
