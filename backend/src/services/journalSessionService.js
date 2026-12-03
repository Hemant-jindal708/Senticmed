/**
 * Journaling sessions (SoulScribe semantics, adapted to this app's sign-in):
 *   - a session starts when the user signs in and ends when they sign out
 *   - refreshing the page or being inactive does not end it
 *   - signing in again without having signed out closes the old session and opens a new one
 *   - an entry written while no session is open (e.g. signed in before this feature existed)
 *     opens one, so every entry belongs to a session
 */
const sessionRepository = require('../repositories/journalSessionRepository');
const logger = require('../utils/logger');

const { tsIso: iso } = require('../utils/time');

const toApi = (s) => (s
  ? {
      id: s.id,
      user_session_number: s.user_session_number,
      status: s.status,
      started_at: iso(s.started_at),
      ended_at: iso(s.ended_at)
    }
  : null);

class JournalSessionService {
  async _nextNumber(userId) {
    const all = await sessionRepository.listForUser(userId);
    return all.reduce((m, s) => Math.max(m, s.user_session_number || 0), 0) + 1;
  }

  async _open(userId) {
    return sessionRepository.openNew(userId, await this._nextNumber(userId));
  }

  /** Sign-in: closes any session left open (no sign-out) and opens a new one. */
  async start(userId) {
    const all = await sessionRepository.listForUser(userId);
    await Promise.all(all.filter((s) => s.status === 'open').map((s) => sessionRepository.close(s.id, 'new_login')));
    const number = all.reduce((m, s) => Math.max(m, s.user_session_number || 0), 0) + 1;
    return toApi(await sessionRepository.openNew(userId, number));
  }

  /** Sign-out. Best effort: never throws, so sign-out always completes. */
  async end(userId) {
    try {
      const open = await sessionRepository.listWhere({ user_id: userId, status: 'open' }, 50);
      await Promise.all(open.map((s) => sessionRepository.close(s.id, 'logout')));
      return { closed: open.length };
    } catch (err) {
      logger.warn('Could not close journal session at sign-out', { error: err.message });
      return { closed: 0 };
    }
  }

  async current(userId) {
    return toApi(await sessionRepository.findOpen(userId));
  }

  /** The open session (raw document), opening one if needed. */
  async ensureOpen(userId) {
    return (await sessionRepository.findOpen(userId)) || this._open(userId);
  }
}

module.exports = new JournalSessionService();
module.exports.toApi = toApi;
module.exports.iso = iso;
