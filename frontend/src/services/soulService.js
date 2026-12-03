/**
 * SoulScribe features: journal threads, emotional arc, session scoreboard, red-zone check-in and
 * the support plan (trusted contacts + coping activities). Live mode only; sandbox mode returns
 * empty data so the pages still render.
 */
import { api } from "./apiClient";
import { isRealFirebaseConfigured } from "./firebase";

/** Emotion polarity, same lists as the backend (services/emotionScoring.js). */
const POSITIVE = new Set(["admiration", "amusement", "approval", "caring", "curiosity", "excitement",
  "gratitude", "joy", "love", "optimism", "pride", "relief"]);
const NEGATIVE = new Set(["anger", "annoyance", "confusion", "disappointment", "disapproval", "disgust",
  "embarrassment", "fear", "grief", "nervousness", "remorse", "sadness"]);

export const polarityOf = (label) => {
  const l = String(label || "").toLowerCase();
  if (POSITIVE.has(l)) return "positive";
  if (NEGATIVE.has(l)) return "negative";
  return "neutral";
};
export const scoreOf = (label) => ({ positive: 1, negative: -1, neutral: 0 }[polarityOf(label)]);
export const formatScore = (n) => (typeof n !== "number" ? "—" : n > 0 ? `+${n}` : String(n));

/** The open journaling session (one per login), or null. */
export async function getCurrentSession() {
  if (!isRealFirebaseConfigured) return null;
  try {
    const { data } = await api.get("/journal-sessions/current", undefined, { timeoutMs: 5000 });
    return data || null;
  } catch {
    return null;
  }
}

export async function getThreadsTimeline() {
  if (!isRealFirebaseConfigured) return [];
  const { data } = await api.get("/threads");
  return data || [];
}

export async function getThread(threadId) {
  const { data } = await api.get(`/threads/${encodeURIComponent(threadId)}`);
  return data;
}

export async function getEmotionalArc() {
  if (!isRealFirebaseConfigured) return { sessions: [], status: { status: "insufficient_data", show_checkin: false } };
  const { data } = await api.get("/wellbeing/arc");
  return data;
}

export async function submitRedZoneCheckIn({ choice, contactId, activityLabel }) {
  const body = { choice };
  if (contactId) body.contact_id = contactId;
  if (activityLabel) body.activity_label = activityLabel;
  const { data } = await api.post("/wellbeing/check-in", body);
  return data;
}

export async function getSupportPlan() {
  if (!isRealFirebaseConfigured) return { contacts: [], coping_activities: [] };
  const { data } = await api.get("/wellbeing/support-plan");
  return data;
}

export async function saveSupportPlan(plan) {
  const { data } = await api.put("/wellbeing/support-plan", plan);
  return data;
}
