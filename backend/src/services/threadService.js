/**
 * Journal threads (SoulScribe): inside a session, a thread is one conversation — the first entry,
 * SoulScribe's reflective message, and every follow-up the user writes in reply. "New thread"
 * starts another conversation in the same session.
 */
const threadRepository = require('../repositories/journalThreadRepository');
const sessionRepository = require('../repositories/journalSessionRepository');
const journalRepository = require('../repositories/journalRepository');
const { toApi: sessionToApi, iso } = require('./journalSessionService');
const { httpError } = require('./accessPolicy');

const { tsMs: ms } = require('../utils/time');
const HISTORY_TURNS = 2; // like SoulScribe: the last two exchanges word for word

/** Public shape of an entry inside a thread / timeline (owner only). */
function entryToTurn(e) {
  return {
    id: e.id,
    created_at: iso(e.created_at),
    entry_date: e.entry_date || null,
    input_source: e.input_source || 'text',
    text: e.masked_content || '',
    emotions: e.emotion_score?.labels || [],
    emotion_score: typeof e.emotion_score?.score === 'number' ? e.emotion_score.score : null,
    summary: e.summary?.text || null,
    themes: e.summary?.themes || [],
    reflection: e.soul_reflection?.message || null,
    reflection_source: e.soul_reflection?.source || null,
    related: e.soul_reflection?.related || [],
    severity: e.safety_flags?.severity_flag || 'normal'
  };
}

class ThreadService {
  /**
   * The thread a new entry goes into: the requested one if it belongs to the user and to the
   * current session, otherwise a new thread in the current session.
   */
  async resolveForEntry(userId, session, threadId) {
    if (threadId) {
      const t = await threadRepository.getById(threadId);
      if (!t || t.user_id !== userId) throw httpError(404, 'THREAD_NOT_FOUND', 'Journal thread not found');
      if (t.session_id === session.id) return { thread: t, created: false };
    }
    const all = await threadRepository.listForUser(userId);
    const number = all.reduce((m, x) => Math.max(m, x.user_thread_number || 0), 0) + 1;
    const thread = await threadRepository.create({
      user_id: userId,
      session_id: session.id,
      user_thread_number: number,
      title: null
    });
    return { thread, created: true };
  }

  /** Earlier turns of a thread (oldest first) for the LLM: [{ id, text, reply }]. */
  history(entries, threadId) {
    return entries
      .filter((e) => e.thread_id === threadId)
      .sort((a, b) => ms(a.created_at) - ms(b.created_at))
      .slice(-HISTORY_TURNS)
      .map((e) => ({ id: e.id, text: e.masked_content || '', reply: e.soul_reflection?.message || '' }));
  }

  async touch(thread, { title } = {}) {
    const fields = {};
    if (!thread.title && title) fields.title = String(title).slice(0, 140);
    await threadRepository.update(thread.id, fields);
  }

  /** Sessions -> threads -> turns, newest session first (the Threads page). */
  async timeline(userId) {
    const [sessions, threads, entries] = await Promise.all([
      sessionRepository.listForUser(userId),
      threadRepository.listForUser(userId),
      journalRepository.listForAnalysis(userId, { limit: 1000 })
    ]);
    const byThread = new Map();
    for (const e of entries) {
      if (!e.thread_id) continue;
      if (!byThread.has(e.thread_id)) byThread.set(e.thread_id, []);
      byThread.get(e.thread_id).push(e);
    }
    const bySession = new Map();
    for (const t of threads) {
      const turns = (byThread.get(t.id) || []).sort((a, b) => ms(a.created_at) - ms(b.created_at));
      if (!turns.length) continue;
      if (!bySession.has(t.session_id)) bySession.set(t.session_id, []);
      bySession.get(t.session_id).push({
        id: t.id,
        user_thread_number: t.user_thread_number,
        title: t.title || null,
        created_at: iso(t.created_at),
        net_score: turns.reduce((s, e) => s + (e.emotion_score?.score || 0), 0),
        turns: turns.map(entryToTurn)
      });
    }
    return sessions
      .filter((s) => bySession.has(s.id))
      .reverse()
      .map((s) => {
        const ts = bySession.get(s.id);
        return {
          ...sessionToApi(s),
          net_score: ts.reduce((sum, t) => sum + t.net_score, 0),
          threads: ts
        };
      });
  }

  async getThread(userId, threadId) {
    const t = await threadRepository.getById(threadId);
    if (!t || t.user_id !== userId) throw httpError(404, 'THREAD_NOT_FOUND', 'Journal thread not found');
    const [session, entries] = await Promise.all([
      sessionRepository.getById(t.session_id),
      journalRepository.listForAnalysis(userId, { limit: 1000 })
    ]);
    const turns = entries.filter((e) => e.thread_id === t.id).sort((a, b) => ms(a.created_at) - ms(b.created_at));
    return {
      id: t.id,
      user_thread_number: t.user_thread_number,
      title: t.title || null,
      session: sessionToApi(session),
      is_current_session: session?.status === 'open',
      net_score: turns.reduce((s, e) => s + (e.emotion_score?.score || 0), 0),
      turns: turns.map(entryToTurn)
    };
  }
}

module.exports = new ThreadService();
module.exports.entryToTurn = entryToTurn;
