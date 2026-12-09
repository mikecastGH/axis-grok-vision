import { answerHouse, type ChatTurn } from "@/lib/chat";
import { authorize } from "@/lib/guard";
import { getStore } from "@/lib/store";

export const maxDuration = 30;

export async function POST(request: Request) {
  const access = await authorize(request);
  if (access instanceof Response) return access;
  const body = (await request.json().catch(() => null)) as { question?: string; history?: ChatTurn[] } | null;
  const question = body?.question?.trim() ?? "";
  if (!question || question.length > 1000) {
    return Response.json({ error: "Ask a question in a sentence or two." }, { status: 400 });
  }
  const history = Array.isArray(body?.history)
    ? body.history.filter((turn) => (turn.role === "user" || turn.role === "assistant") && typeof turn.content === "string").slice(-8)
    : [];
  const store = await getStore();
  const answer = await answerHouse(store, question, history);
  return Response.json(answer);
}
