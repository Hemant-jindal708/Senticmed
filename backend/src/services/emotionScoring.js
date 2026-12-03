/**
 * SoulScribe emotion scoring.
 *
 * Every emotion detected in an entry is positive (+1), negative (-1) or neutral (0). An entry's
 * score is the sum over its emotions; a session's net score is the sum over its entries. The
 * emotional arc, the session scoreboard and the red zone are all built on these numbers.
 *
 * Labels are the 27 GoEmotions labels of the text model, plus the voice model's 7 classes
 * (anger, disgust, fear, joy, neutral, sadness, surprise), which are a subset of them.
 */
const POSITIVE = new Set([
  'admiration', 'amusement', 'approval', 'caring', 'curiosity', 'excitement',
  'gratitude', 'joy', 'love', 'optimism', 'pride', 'relief'
]);
const NEGATIVE = new Set([
  'anger', 'annoyance', 'confusion', 'disappointment', 'disapproval', 'disgust',
  'embarrassment', 'fear', 'grief', 'nervousness', 'remorse', 'sadness'
]);
// Everything else (desire, realization, surprise, neutral, unknown) counts 0.

const MAX_LABELS = 5;

const norm = (label) => String(label || '').trim().toLowerCase();

/** 'positive' | 'negative' | 'neutral' */
function polarity(label) {
  const l = norm(label);
  if (POSITIVE.has(l)) return 'positive';
  if (NEGATIVE.has(l)) return 'negative';
  return 'neutral';
}

/** +1 / -1 / 0 */
function scoreLabel(label) {
  const p = polarity(label);
  return p === 'positive' ? 1 : p === 'negative' ? -1 : 0;
}

/**
 * The emotions an entry is scored on, strongest first: the model's fine-grained emotions
 * (thresholded, topped up to 3 like SoulScribe's predict_emotions). If the user corrected the
 * emotion, their label replaces the model's. Built-in (mock) analysis has only a primary state.
 */
function entryEmotionLabels(detected) {
  const d = detected || {};
  if (d.corrected_emotion) return [norm(d.corrected_emotion)];
  const fine = (Array.isArray(d.fine_grained_emotions) ? d.fine_grained_emotions : [])
    .map((f) => norm(f?.label))
    .filter(Boolean);
  const labels = fine.length ? fine : [norm(d.primary_state)].filter(Boolean);
  return [...new Set(labels)].slice(0, MAX_LABELS);
}

/** { labels: [{ label, polarity, score }], score, positive, negative, neutral } */
function scoreEntry(detected) {
  const labels = entryEmotionLabels(detected).map((label) => ({
    label,
    polarity: polarity(label),
    score: scoreLabel(label)
  }));
  const count = (p) => labels.filter((l) => l.polarity === p).length;
  return {
    labels,
    score: labels.reduce((s, l) => s + l.score, 0),
    positive: count('positive'),
    negative: count('negative'),
    neutral: count('neutral')
  };
}

/** 'Positive' | 'Negative' | 'Neutral' for a flat list of labels (majority of +/-). */
function classifyGroup(labels) {
  let pos = 0;
  let neg = 0;
  for (const l of labels) {
    const s = scoreLabel(l);
    if (s > 0) pos += 1;
    else if (s < 0) neg += 1;
  }
  if (pos > neg) return 'Positive';
  if (neg > pos) return 'Negative';
  return 'Neutral';
}

/**
 * SoulScribe's session arc: the first 60% of the session's entries vs the rest,
 * e.g. "Negative → Positive". entriesLabels: one label list per entry, in time order.
 */
function arcType(entriesLabels) {
  if (!entriesLabels.length) return null;
  const split = Math.floor(entriesLabels.length * 0.6);
  const first = entriesLabels.slice(0, split).flat();
  const second = entriesLabels.slice(split).flat();
  return `${classifyGroup(first)} → ${classifyGroup(second)}`;
}

module.exports = { POSITIVE, NEGATIVE, polarity, scoreLabel, entryEmotionLabels, scoreEntry, classifyGroup, arcType };
