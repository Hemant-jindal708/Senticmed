/**
 * Writes the two texts of the SoulScribe pipeline:
 *   summarize(): a short summary + themes of one journal entry (what the RAG search compares)
 *   reflect():   the reflective message shown to the user after an entry
 *
 * Order of attempts, so an entry never waits long and never fails:
 *   1. Gemini (fast, about 1-3 s) when GEMINI_API_KEY is set: primary model, then the fallback model
 *   2. the local LLM in the model service (private, slower)
 *   3. a plain template built from the detected emotions
 * Only PII-masked journal text is ever sent.
 */
const config = require('../config/env');
const modelService = require('./modelService');
const logger = require('../utils/logger');

const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/models';
const MAX_ENTRY_CHARS = 4000;

const SUMMARY_SYSTEM = `You summarise private wellbeing journal entries so similar entries can be found later.
Reply with ONE JSON object and nothing else: {"summary": string, "themes": string[]}.
- "summary": 1-2 plain sentences (max 45 words) on what the writer is going through: the situation, the people or
  events involved, and how they feel about it. Write about "the writer". No advice, no judgement, no names of people,
  places, phone numbers or emails (say "a friend", "their manager").
- "themes": 2-4 short lowercase phrases (1-3 words each) naming the life areas and inner struggles, e.g.
  "work deadlines", "self-doubt", "family conflict", "sleep". Not bare emotion words.`;

const REFLECT_SYSTEM = `You are SoulScribe, a warm, emotionally intelligent journaling companion in a CBT-informed wellbeing app.
You are not a therapist: never diagnose, never prescribe, never lecture.
Write the reflective message the writer reads right after their journal entry:
- Ground it ENTIRELY in the detected emotions and the themes of the entry. Name the feelings gently, in everyday words.
- If an earlier entry is clearly about the same situation or feeling, you may connect to it in ONE short clause
  (e.g. "like the exam week you wrote about on 3 Nov"). Only when it truly helps; never list past entries,
  never invent details that are not given.
- If this is a follow-up in an ongoing conversation, continue naturally from it.
- 3-5 sentences, second person, calm and specific, no bullet points, no headings, no emojis.
- End with ONE open, gentle question that invites the writer to keep reflecting.`;

const CRISIS_NOTE = 'The entry contains language suggesting the writer may be unsafe. Acknowledge their pain with care, '
  + 'and clearly encourage them to reach out now to someone they trust, their care team or a local crisis line '
  + '(or emergency services if in immediate danger). Keep the rest short.';

const clip = (s, n) => {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/** First JSON object in a model reply (tolerates ```json fences and leading text). */
function parseJsonObject(text) {
  const s = String(text || '');
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('no JSON object in reply');
  return JSON.parse(s.slice(start, end + 1));
}

function cleanSummary(obj) {
  const summary = clip(obj?.summary, 400);
  if (summary.length < 10) throw new Error('summary too short');
  const themes = (Array.isArray(obj?.themes) ? obj.themes : [])
    .map((t) => clip(String(t).toLowerCase(), 40))
    .filter((t) => t.length > 1)
    .slice(0, 4);
  return { summary, themes };
}

function cleanMessage(text) {
  const t = String(text || '')
    .replace(/^\s*(soulscribe|assistant)\s*:\s*/i, '')
    .replace(/^["'\s]+|["'\s]+$/g, '')
    .trim();
  if (t.length < 20) throw new Error('reflection too short');
  return t.slice(0, 1500);
}

async function gemini(model, system, user, { json = false, maxTokens = 512, temperature = 0.7 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.gemini.timeoutMs);
  try {
    const res = await fetch(`${GEMINI_URL}/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': config.gemini.apiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: [{ text: user }] }],
        generationConfig: {
          temperature,
          maxOutputTokens: maxTokens,
          ...(json ? { responseMimeType: 'application/json' } : {})
        }
      }),
      signal: controller.signal
    });
    if (!res.ok) {
      const detail = (await res.text().catch(() => '')).slice(0, 200);
      throw new Error(`Gemini ${model} HTTP ${res.status} ${detail}`);
    }
    const body = await res.json();
    const text = (body.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('').trim();
    if (!text) throw new Error(`Gemini ${model} returned no text (${body.candidates?.[0]?.finishReason || 'no candidate'})`);
    return text;
  } finally {
    clearTimeout(timer);
  }
}

/** Tries each Gemini model in turn; returns { value, model } or null. */
async function tryGemini(models, system, user, opts, parse) {
  if (!config.gemini.apiKey) return null;
  for (const model of [...new Set(models.filter(Boolean))]) {
    try {
      const started = Date.now();
      const value = parse(await gemini(model, system, user, opts));
      logger.info('Gemini call ok', { model, ms: Date.now() - started });
      return { value, model };
    } catch (err) {
      logger.warn('Gemini call failed', { model, error: err.name === 'AbortError' ? 'timeout' : err.message });
    }
  }
  return null;
}

const describeEmotions = (labels) => (labels.length
  ? labels.map((l) => `${l.label} (${l.polarity})`).join(', ')
  : 'none clearly detected');

function reflectPrompt({ text, labels, summary, themes, related, history, crisis }) {
  const parts = [];
  if (history.length) {
    parts.push('--- Earlier in this conversation (oldest first) ---');
    for (const h of history) {
      parts.push(`Writer: ${clip(h.text, 600)}`);
      if (h.reply) parts.push(`SoulScribe: ${clip(h.reply, 500)}`);
    }
    parts.push('');
  }
  if (related.length) {
    parts.push('--- Earlier journal entries with similar themes (use only if relevant) ---');
    for (const r of related) {
      parts.push(`- ${r.date_label}: ${clip(r.summary, 300)} (felt: ${r.emotions.join(', ') || 'unclear'})`);
    }
    parts.push('');
  }
  parts.push('--- Current entry ---');
  parts.push(`"${clip(text, MAX_ENTRY_CHARS)}"`);
  parts.push(`Detected emotions: ${describeEmotions(labels)}`);
  if (summary) parts.push(`Summary: ${summary}`);
  if (themes.length) parts.push(`Themes: ${themes.join(', ')}`);
  if (crisis) parts.push(`\nIMPORTANT: ${CRISIS_NOTE}`);
  parts.push('\nWrite the reflective message now.');
  return parts.join('\n');
}

/** Template used only when no LLM is reachable. */
function templateReflection({ labels, themes, related, crisis }) {
  const neg = labels.filter((l) => l.polarity === 'negative').map((l) => l.label);
  const pos = labels.filter((l) => l.polarity === 'positive').map((l) => l.label);
  const named = (arr) => arr.slice(0, 2).join(' and ');
  let msg;
  if (crisis) {
    msg = 'It sounds like you are carrying something really heavy right now, and I am glad you wrote it down. '
      + 'Please reach out to someone you trust, your care team, or a local crisis line now; if you are in immediate danger, call your local emergency number. ';
  } else if (neg.length && pos.length) {
    msg = `There is a mix in what you wrote: some ${named(neg)}, alongside ${named(pos)}. Both can be true at the same time. `;
  } else if (neg.length) {
    msg = `I can hear ${named(neg)} in what you wrote${themes[0] ? `, especially around ${themes[0]}` : ''}. That is a lot to hold, and it makes sense to feel this way. `;
  } else if (pos.length) {
    msg = `There is real ${named(pos)} in this entry${themes[0] ? `, around ${themes[0]}` : ''}. It is worth pausing to notice what made this moment feel good. `;
  } else {
    msg = 'Thank you for taking a moment to put this into words. ';
  }
  if (related[0] && !crisis) msg += `You wrote about something similar on ${related[0].date_label}. `;
  msg += 'What feels most important to you about this right now?';
  return msg;
}

class LlmService {
  /** { summary, themes, source, model } — never throws. */
  async summarize(text, labels = []) {
    const user = `Journal entry:\n"""\n${clip(text, MAX_ENTRY_CHARS)}\n"""\nDetected emotions: ${labels.map((l) => l.label).join(', ') || 'unknown'}`;
    const g = await tryGemini(
      [config.gemini.summaryModel, config.gemini.model],
      SUMMARY_SYSTEM, user, { json: true, maxTokens: 400, temperature: 0.2 },
      (t) => cleanSummary(parseJsonObject(t))
    );
    if (g) return { ...g.value, source: 'gemini', model: g.model };

    const local = await modelService.summarizeEntry(clip(text, MAX_ENTRY_CHARS), labels.map((l) => l.label));
    if (local) {
      try {
        return { ...cleanSummary(local), source: 'local_llm', model: local.provenance?.model || null };
      } catch { /* fall through */ }
    }

    // Last resort: the first sentence(s) of the entry itself
    const firstSentences = clip(String(text).split(/(?<=[.!?])\s+/).slice(0, 2).join(' '), 300);
    return { summary: firstSentences, themes: [], source: 'extract', model: null };
  }

  /**
   * { message, source, model } — never throws.
   * ctx: { text, labels:[{label,polarity}], summary, themes, related:[{date_label,summary,emotions}],
   *        history:[{text, reply}], crisis }
   */
  async reflect(ctx) {
    const c = { themes: [], related: [], history: [], crisis: false, ...ctx };
    const g = await tryGemini(
      [config.gemini.model, config.gemini.fallbackModel],
      REFLECT_SYSTEM, reflectPrompt(c), { maxTokens: 600, temperature: 0.7 },
      cleanMessage
    );
    if (g) return { message: g.value, source: 'gemini', model: g.model };

    const local = await modelService.companionReflection({
      content: clip(c.text, MAX_ENTRY_CHARS),
      emotions: c.labels.map((l) => ({ label: l.label, polarity: l.polarity })),
      summary: c.summary || '',
      themes: c.themes,
      related: c.related.map((r) => ({ date: r.date_label, summary: clip(r.summary, 300), emotions: r.emotions })),
      history: c.history.map((h) => ({ text: clip(h.text, 600), reply: clip(h.reply, 500) })),
      crisis: Boolean(c.crisis)
    });
    if (local?.message) {
      try {
        return { message: cleanMessage(local.message), source: 'local_llm', model: local.provenance?.model || null };
      } catch { /* fall through */ }
    }
    return { message: templateReflection(c), source: 'template', model: null };
  }

  get geminiConfigured() {
    return Boolean(config.gemini.apiKey);
  }
}

module.exports = new LlmService();
module.exports._internals = { parseJsonObject, cleanSummary, cleanMessage, reflectPrompt, templateReflection };
