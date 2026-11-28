/**
 * "Chat with your past": answers a patient's natural-language question about their own journal.
 *
 *   1. Retrieval. Semantic when the model service has its embedding model: every entry is embedded
 *      once (cached in journal_embeddings, refreshed when the text changes) and ranked by cosine
 *      similarity to the question. Otherwise a keyword (TF-IDF) ranking is used, so search keeps
 *      working without the model service. Both get a small boost when the question names a feeling
 *      the entry was tagged with ("when did I feel anxious").
 *   2. Answer. The local LLM writes a short answer from the retrieved entries only, citing them.
 *      Without the LLM, a plain summary of the best matches is returned instead.
 *
 * Only the owner's own entries are ever searched. The question is PII-scrubbed like journal text
 * and is never stored or logged.
 */
const crypto = require('crypto');
const journalRepository = require('../repositories/journalRepository');
const embeddingRepository = require('../repositories/embeddingRepository');
const modelService = require('./modelService');
const logger = require('../utils/logger');

const MAX_ENTRIES = 500;           // entries searched per question
const EMBED_BATCH = 32;            // texts per embedding call
const MAX_BACKFILL = 200;          // entries embedded on the fly per question (the rest next time)
const TOP_K = 5;
const MIN_SEMANTIC_SCORE = 0.2;    // all-MiniLM cosine below this is unrelated text
const EMOTION_BOOST = 0.12;
const TOPIC_BOOST = 0.1;           // question word matches the entry's intent / triggers / tags
const RELATIVE_CUTOFF = 0.55;      // semantic: drop matches far weaker than the best one
const EXCERPT_CHARS = 280;

/* Everyday feeling words -> the model's emotion labels (27 GoEmotions + 7 voice labels). */
const FEELING_WORDS = {
  anxious: ['nervousness', 'fear'], anxiety: ['nervousness', 'fear'], nervous: ['nervousness'],
  worried: ['nervousness', 'fear'], worry: ['nervousness', 'fear'], stressed: ['nervousness', 'annoyance'],
  stress: ['nervousness', 'annoyance'], scared: ['fear'], afraid: ['fear'], panic: ['fear', 'nervousness'],
  sad: ['sadness', 'grief', 'disappointment'], down: ['sadness', 'disappointment'], low: ['sadness'],
  depressed: ['sadness', 'grief'], lonely: ['sadness'], hurt: ['sadness', 'disappointment'],
  grief: ['grief', 'sadness'], grieving: ['grief', 'sadness'], disappointed: ['disappointment'],
  happy: ['joy', 'amusement', 'excitement'], happiest: ['joy', 'excitement'], joy: ['joy'],
  excited: ['excitement'], grateful: ['gratitude'], thankful: ['gratitude'], proud: ['pride'],
  calm: ['relief', 'approval'], relieved: ['relief'], hopeful: ['optimism'], loved: ['love'],
  angry: ['anger', 'annoyance'], mad: ['anger', 'annoyance'], annoyed: ['annoyance'],
  frustrated: ['annoyance', 'anger', 'disappointment'], irritated: ['annoyance'],
  ashamed: ['embarrassment', 'remorse'], embarrassed: ['embarrassment'], guilty: ['remorse'],
  confused: ['confusion'], surprised: ['surprise']
};

const STOPWORDS = new Set(('a about above after again all am an and any are as at be because been before being '
  + 'below between both but by can could did do does doing during each few for from further had has have having he '
  + 'her here hers herself him himself his how i if in into is it its itself just me more most my myself no nor not '
  + 'now of off on once only or other our ours out over own same she should so some such than that the their them '
  + 'then there these they this those through to too under until up very was we were what when where which while '
  + 'who whom why will with would you your yours yourself last time times ever felt feel feeling feelings day days '
  + 'tell show find remember past journal entries entry wrote write week weeks month months year').split(' '));

const tokens = (text) => (String(text || '').toLowerCase().match(/[a-z']+/g) || [])
  .map((t) => t.replace(/'s$|'/g, ''))
  .filter((t) => t.length > 2 && !STOPWORDS.has(t));

/** Light suffix stemming so "exams"/"exam", "worrying"/"worried"/"worry" and "hiking"/"hike" meet. */
const stem = (w) => {
  if (w.length <= 3) return w;
  const s = w.replace(/(ingly|edly|ing|ied|ies|ed|es|s)$/, '').replace(/[eyi]$/, '');
  return s.length >= 3 ? s : w;
};

const hashText = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 32);
const dot = (a, b) => a.reduce((s, v, i) => s + v * (b[i] || 0), 0);
const DAY = 86400000;
const niceDay = (iso) => (/^\d{4}-\d{2}-\d{2}$/.test(iso || '')
  ? new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
  : 'an undated day');
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);

/** The emotion labels an entry was tagged with (primary, self-reported, fine-grained). */
function entryEmotions(e) {
  const d = e.detected_emotions || {};
  const set = new Set([d.primary_state, d.corrected_emotion].filter(Boolean));
  (d.fine_grained_emotions || []).slice(0, 3).forEach((f) => f?.label && set.add(f.label));
  return set;
}

/** Stemmed words of the entry's analysed topic: intent, clarified intent, triggers, coping, user tags. */
function entryTopics(e) {
  const io = e.intent_object || {};
  const words = [io.intent, io.clarified_to, ...(io.triggers || []), ...(io.coping_attempts || []), ...(e.extracted_themes || [])]
    .filter((x) => typeof x === 'string')
    .join(' ')
    .replace(/_/g, ' ');
  return new Set(tokens(words).map(stem));
}

const displayEmotion = (e) => e.detected_emotions?.corrected_emotion || e.detected_emotions?.primary_state || null;

/** Feelings the question asks about, as model labels. */
function askedEmotions(question) {
  const out = new Set();
  for (const t of String(question).toLowerCase().match(/[a-z]+/g) || []) (FEELING_WORDS[t] || []).forEach((l) => out.add(l));
  return out;
}

/** Optional time window named in the question: { from, to, label } as YYYY-MM-DD, or null. */
function timeWindow(question, now = Date.now()) {
  const q = String(question).toLowerCase();
  const win = (days, label) => ({ from: isoDay(now - days * DAY), to: isoDay(now), label });
  if (/\b(today)\b/.test(q)) return win(0, 'today');
  if (/\byesterday\b/.test(q)) return { from: isoDay(now - DAY), to: isoDay(now - DAY), label: 'yesterday' };
  if (/\b(this|past|last) week\b|\blast 7 days\b/.test(q)) return win(7, 'the last 7 days');
  if (/\b(this|past|last) month\b|\blast 30 days\b/.test(q)) return win(31, 'the last month');
  if (/\b(this|past|last) year\b/.test(q)) return win(366, 'the last year');
  return null;
}

/** Keyword ranking (TF-IDF over the user's own entries), scores scaled to 0..1. */
function keywordScores(entries, question) {
  const qTerms = [...new Set(tokens(question).map(stem))];
  const docs = entries.map((e) => tokens(e.masked_content).map(stem));
  const df = new Map();
  docs.forEach((d) => new Set(d).forEach((t) => df.set(t, (df.get(t) || 0) + 1)));
  const n = docs.length;
  const raw = docs.map((d) => {
    if (!qTerms.length || !d.length) return 0;
    let s = 0;
    for (const t of qTerms) {
      // stems compared exactly, plus prefix match so "stress" finds "stressful"
      const tf = d.filter((w) => w === t || (t.length >= 4 && w.startsWith(t))).length;
      if (tf) s += (1 + Math.log(tf)) * Math.log(1 + n / (df.get(t) || 1));
    }
    return s / Math.sqrt(d.length);
  });
  const max = Math.max(0, ...raw);
  return raw.map((s) => (max > 0 ? s / max : 0));
}

class PastService {
  /** Embeds one saved entry for later searches. Best effort: never throws. */
  async indexEntry(entry) {
    try {
      const text = entry?.masked_content || '';
      if (!entry?.id || !text.trim()) return;
      const res = await modelService.embedTexts([text]);
      if (!res) return;
      await embeddingRepository.upsert(entry.id, entry.user_id, { model: res.model, contentHash: hashText(text), vector: res.embeddings[0] });
    } catch (err) {
      logger.warn('Could not index journal entry for search', { error: err.message });
    }
  }

  async removeEntry(entryId) {
    try {
      await embeddingRepository.delete(entryId);
    } catch (err) {
      logger.warn('Could not remove journal entry embedding', { error: err.message });
    }
  }

  /**
   * Vectors for the given entries (cached, missing ones embedded now) plus the question's vector,
   * or null when the embedding model is not available.
   */
  async _semanticVectors(userId, entries, question) {
    const q = await modelService.embedTexts([question]);
    if (!q) return null;
    const cached = await embeddingRepository.mapForUser(userId);
    const vectors = new Map();
    const stale = [];
    for (const e of entries) {
      const c = cached.get(e.id);
      if (c && c.model === q.model && c.content_hash === hashText(e.masked_content)) vectors.set(e.id, c.vector);
      else stale.push(e);
    }
    for (let i = 0; i < Math.min(stale.length, MAX_BACKFILL); i += EMBED_BATCH) {
      const batch = stale.slice(i, i + EMBED_BATCH);
      const res = await modelService.embedTexts(batch.map((e) => e.masked_content));
      if (!res) break;
      await Promise.all(batch.map((e, j) => {
        vectors.set(e.id, res.embeddings[j]);
        return embeddingRepository
          .upsert(e.id, userId, { model: res.model, contentHash: hashText(e.masked_content), vector: res.embeddings[j] })
          .catch((err) => logger.warn('Could not cache journal embedding', { error: err.message }));
      }));
    }
    return { question: q.embeddings[0], vectors };
  }

  async ask(userId, rawQuestion, { scrub = (t) => t } = {}) {
    const question = scrub(String(rawQuestion || '').trim()).slice(0, 500);
    const safety = await modelService.fallback.analyzeSafety(question, null, null);
    const support = safety.crisis_language_detected
      ? 'It sounds like you might be going through something really hard right now. You do not have to face it alone: please reach out to someone you trust, your care team, or a local crisis line. If you are in immediate danger, call your local emergency number.'
      : null;

    let entries = (await journalRepository.listForAnalysis(userId, { limit: MAX_ENTRIES }))
      .filter((e) => (e.masked_content || '').trim());
    const window = timeWindow(question);
    if (window) entries = entries.filter((e) => e.entry_date >= window.from && e.entry_date <= window.to);

    const base = { question, support, time_window: window ? window.label : null, entries_searched: entries.length };
    if (!entries.length) {
      return {
        ...base,
        answer: window
          ? `You have no journal entries from ${window.label}, so there is nothing to look back on yet.`
          : 'You have not written any journal entries yet. Once you do, you can ask questions about them here.',
        answer_source: 'summary',
        search_mode: 'none',
        sources: []
      };
    }

    const feelings = askedEmotions(question);
    const qStems = new Set(tokens(question).map(stem));
    const boost = (e) => {
      let b = 0;
      if (feelings.size && [...entryEmotions(e)].some((l) => feelings.has(l))) b += EMOTION_BOOST;
      if (qStems.size && [...entryTopics(e)].some((t) => qStems.has(t))) b += TOPIC_BOOST;
      return b;
    };

    let mode = 'keyword';
    let scored;
    const sem = await this._semanticVectors(userId, entries, question);
    if (sem) {
      mode = 'semantic';
      scored = entries
        .filter((e) => sem.vectors.has(e.id))
        .map((e) => ({ e, score: dot(sem.question, sem.vectors.get(e.id)) + boost(e) }))
        .filter((s) => s.score >= MIN_SEMANTIC_SCORE);
      const best = Math.max(0, ...scored.map((x) => x.score));
      scored = scored.filter((x) => x.score >= best * RELATIVE_CUTOFF);
    } else {
      const kw = keywordScores(entries, question);
      scored = entries.map((e, i) => ({ e, score: kw[i] * 0.8 + boost(e) * 2 })).filter((s) => s.score > 0);
    }
    scored.sort((a, b) => b.score - a.score || String(b.e.entry_date).localeCompare(String(a.e.entry_date)));
    const top = scored.slice(0, TOP_K);

    if (!top.length) {
      return {
        ...base,
        answer: "I couldn't find any entries that relate to that question. Try different words, or ask about a feeling, a person or an event you wrote about.",
        answer_source: 'summary',
        search_mode: mode,
        sources: []
      };
    }

    const llm = await modelService.answerFromPast(
      question,
      top.map(({ e }) => ({ id: e.id, date: e.entry_date || null, text: e.masked_content.slice(0, 2000), emotion: displayEmotion(e) }))
    );
    const cited = new Set(llm?.cited_entry_ids || []);
    const sources = top.map(({ e, score }) => ({
      id: e.id,
      entry_date: e.entry_date || null,
      excerpt: e.masked_content.length > EXCERPT_CHARS ? `${e.masked_content.slice(0, EXCERPT_CHARS).trimEnd()}…` : e.masked_content,
      primary_emotion: displayEmotion(e),
      input_source: e.input_source || 'text',
      relevance: Math.round(Math.min(1, Math.max(0, score)) * 100) / 100,
      cited: cited.has(e.id)
    }));

    return {
      ...base,
      answer: llm ? llm.answer : this._summary(top.map((t) => t.e), window),
      answer_source: llm ? 'llm' : 'summary',
      search_mode: mode,
      sources
    };
  }

  /** Plain answer from the best matches when the local LLM is not available. */
  _summary(entries, window) {
    const best = entries[0];
    const emo = displayEmotion(best);
    const n = entries.length;
    const where = window ? ` from ${window.label}` : '';
    return `I found ${n} ${n === 1 ? 'entry' : 'entries'}${where} related to your question. `
      + `The closest one is from ${niceDay(best.entry_date)}${emo ? `, when you were feeling ${String(emo).toLowerCase()}` : ''}. `
      + 'You can read the matching passages below.';
  }
}

module.exports = new PastService();
module.exports._internals = { keywordScores, timeWindow, askedEmotions, tokens, stem, entryTopics };
