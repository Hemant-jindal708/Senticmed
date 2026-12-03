/**
 * AI Companion chat answered by the local LLM (model service POST /api/analysis/chat).
 * Used when the RAG chatbot is offline, so the chat still gets a real conversational reply
 * (with the chat history and the user's related journal entries) instead of a single
 * reflection question.
 *
 * Everything runs server-side: the message is PII-scrubbed, the safety check is the backend's
 * own, and journal entries are only ever the signed-in user's.
 */
const modelService = require('./modelService');
const ragService = require('./ragService');
const journalRepository = require('../repositories/journalRepository');
const { cleanHistory } = require('./ragChatService');
const { scrubPII } = require('./journalService');
const { scoreEntry } = require('./emotionScoring');

const MAX_LABELS = 5;
const MAX_SUMMARY_CHARS = 580; // model service limit is 600

class CompanionChatService {
  /**
   * Returns { message, source: 'local_llm', model, related_entry_ids } or null when the local
   * LLM is unavailable (the client then uses its last fallback).
   */
  async reply(userId, { query, history }) {
    const message = scrubPII(String(query).trim());
    const turns = cleanHistory(history);

    const [emotions, queryVector, entries] = await Promise.all([
      modelService.analyzeEmotions(message),
      ragService.embed(message),
      journalRepository.listForAnalysis(userId, { limit: 500 })
    ]);
    const [safety, related] = await Promise.all([
      modelService.analyzeSafety(message, emotions, null),
      ragService.findRelated(userId, queryVector, entries)
    ]);

    const result = await modelService.companionChat({
      message,
      history: turns,
      related: related.map((r) => ({
        date: r.date_label,
        summary: String(r.summary || '').slice(0, MAX_SUMMARY_CHARS),
        emotions: r.emotions
      })),
      emotions: scoreEntry(emotions).labels.slice(0, MAX_LABELS).map((l) => ({ label: l.label, polarity: l.polarity })),
      crisis: Boolean(safety.crisis_language_detected || safety.severity_flag === 'high')
    });
    if (!result) return null;

    return {
      message: result.message,
      source: 'local_llm',
      model: result.provenance?.model || null,
      related_entry_ids: related.map((r) => r.entry_id)
    };
  }
}

module.exports = new CompanionChatService();
