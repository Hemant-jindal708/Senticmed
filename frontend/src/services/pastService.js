/**
 * "Chat with your past": ask a question about your own journal.
 *
 * Live mode: POST /api/journal-entries/ask. The backend searches only the caller's entries
 * (semantic search when the model service is up, keyword search otherwise) and the local LLM
 * writes a short answer that cites the entries it used.
 * Sandbox mode: a simple keyword search over the demo entries in this browser; no AI answer.
 */
import { isRealFirebaseConfigured } from "./firebase";
import { api } from "./apiClient";
import { getJournalEntries } from "./journalService";

const STOP = new Set(
  "a an and are as at be but by did do for from had has have how i in is it me my of on or so that the this to was we were what when where which who why with you your about felt feel feeling time times ever last".split(" ")
);
const terms = (s) => (String(s || "").toLowerCase().match(/[a-z]+/g) || []).filter((t) => t.length > 2 && !STOP.has(t));

function sandboxAsk(question) {
  const entries = getJournalEntries();
  const q = terms(question);
  const scored = entries
    .map((e) => {
      const words = terms(`${e.text} ${e.mood || ""} ${(e.tags || []).join(" ")}`);
      const hits = q.reduce((n, t) => n + words.filter((w) => w.startsWith(t.slice(0, Math.max(4, t.length - 2)))).length, 0);
      return { e, score: words.length ? hits / Math.sqrt(words.length) : 0 };
    })
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5);
  const max = scored[0]?.score || 1;
  return {
    question,
    answer: scored.length
      ? `I found ${scored.length} ${scored.length === 1 ? "entry" : "entries"} related to your question (Sandbox keyword search; AI answers need the live portal).`
      : "I couldn't find any entries that relate to that question. Try different words.",
    answer_source: "summary",
    search_mode: "sandbox",
    entries_searched: entries.length,
    time_window: null,
    support: null,
    sources: scored.map(({ e, score }) => ({
      id: e.id,
      entry_date: e.entryDate || e.date || null,
      excerpt: e.text.length > 280 ? `${e.text.slice(0, 280)}…` : e.text,
      primary_emotion: e.detectedEmotion || e.mood || null,
      input_source: e.inputSource || "text",
      relevance: Math.round((score / max) * 100) / 100,
      cited: false
    }))
  };
}

export async function askPast(question) {
  if (!isRealFirebaseConfigured) {
    await new Promise((r) => setTimeout(r, 400));
    return sandboxAsk(question);
  }
  const { data } = await api.post("/journal-entries/ask", { question });
  return data;
}

export const PAST_SUGGESTIONS = [
  "When did I last feel anxious, and what helped?",
  "What tends to make me happy?",
  "How was my mood last week?",
  "What have I written about work?",
  "When did I feel lonely?"
];
