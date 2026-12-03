/**
 * RAG retrieval for the SoulScribe pipeline: finds the user's earlier entries whose SUMMARIES are
 * closest to the new entry's summary (sentence embeddings, cosine similarity), so the reflective
 * message can refer back to similar past situations.
 *
 * Each entry's summary is embedded once when it is saved (journal_summary_embeddings). Older
 * entries that have no summary yet are compared through their full-text embedding instead
 * (journal_embeddings, kept by "Chat with your past"), so history before this feature still counts.
 * Only the owner's own entries are ever searched. Never throws: no model service -> no matches.
 */
const crypto = require('crypto');
const embeddingRepository = require('../repositories/embeddingRepository');
const modelService = require('./modelService');
const { entryEmotionLabels } = require('./emotionScoring');
const logger = require('../utils/logger');

const summaryRepository = embeddingRepository.summaries;

const TOP_K = 3;
const MIN_SIMILARITY = 0.38;      // all-MiniLM cosine: below this the topics are unrelated
const RELATIVE_CUTOFF = 0.8;      // drop matches much weaker than the best one
const MAX_CANDIDATES = 500;

const hashText = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 32);
const dot = (a, b) => a.reduce((s, v, i) => s + v * (b[i] || 0), 0);

const niceDate = (iso) => (/^\d{4}-\d{2}-\d{2}$/.test(iso || '')
  ? new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
  : 'an earlier day');

class RagService {
  /** { model, vector } for one summary, or null. */
  async embed(text) {
    if (!text || !text.trim()) return null;
    const res = await modelService.embedTexts([text]);
    return res ? { model: res.model, vector: res.embeddings[0] } : null;
  }

  /** Stores an entry's summary vector. Best effort. */
  async indexSummary(entry, embedded) {
    try {
      const text = entry?.summary?.text || '';
      if (!entry?.id || !text) return;
      const e = embedded || (await this.embed(text));
      if (!e) return;
      await summaryRepository.upsert(entry.id, entry.user_id, { model: e.model, contentHash: hashText(text), vector: e.vector });
    } catch (err) {
      logger.warn('Could not index journal summary', { error: err.message });
    }
  }

  async removeEntry(entryId) {
    try {
      await summaryRepository.delete(entryId);
    } catch (err) {
      logger.warn('Could not remove journal summary embedding', { error: err.message });
    }
  }

  /**
   * Earlier entries most similar to `query` (the new entry's summary vector).
   * entries: the user's entries (metadata source); exclude: Set of entry ids to skip
   * (the entry itself and the rest of its thread, which the LLM already sees as conversation).
   * Returns [{ entry_id, entry_date, date_label, summary, emotions, similarity }], best first.
   */
  async findRelated(userId, query, entries, exclude = new Set()) {
    if (!query) return [];
    try {
      const [summaries, contents] = await Promise.all([
        summaryRepository.mapForUser(userId),
        embeddingRepository.mapForUser(userId)
      ]);
      const scored = [];
      for (const e of entries.slice(0, MAX_CANDIDATES)) {
        if (exclude.has(e.id) || !(e.masked_content || '').trim()) continue;
        const s = summaries.get(e.id);
        const c = contents.get(e.id);
        let vec = null;
        if (s && s.model === query.model) vec = s.vector;
        else if (c && c.model === query.model && c.content_hash === hashText(e.masked_content)) vec = c.vector;
        if (!vec) continue;
        scored.push({ e, sim: dot(query.vector, vec) });
      }
      scored.sort((a, b) => b.sim - a.sim);
      const best = scored[0]?.sim || 0;
      return scored
        .filter((x) => x.sim >= MIN_SIMILARITY && x.sim >= best * RELATIVE_CUTOFF)
        .slice(0, TOP_K)
        .map(({ e, sim }) => ({
          entry_id: e.id,
          entry_date: e.entry_date || null,
          date_label: niceDate(e.entry_date),
          summary: e.summary?.text || String(e.masked_content).slice(0, 280),
          emotions: entryEmotionLabels(e.detected_emotions).slice(0, 3),
          similarity: Math.round(sim * 100) / 100
        }));
    } catch (err) {
      logger.warn('RAG retrieval failed; reflecting without past entries', { error: err.message });
      return [];
    }
  }
}

module.exports = new RagService();
module.exports._internals = { MIN_SIMILARITY, RELATIVE_CUTOFF, TOP_K, hashText };
