const SimpleRepository = require('./simpleRepository');
const { COLLECTIONS, Timestamp } = require('../config/firebase/firestore');

const { tsMs: ms } = require('../utils/time');

/**
 * Journaling sessions: one per login, closed at logout.
 * { user_id, user_session_number, status: 'open'|'closed', started_at, ended_at, end_reason }
 * Equality queries only (no composite index); sorting happens in memory.
 */
class JournalSessionRepository extends SimpleRepository {
  constructor() {
    super(COLLECTIONS.JOURNAL_SESSIONS);
  }

  /** All of a user's sessions, oldest first. */
  async listForUser(userId) {
    const rows = await this.listWhere({ user_id: userId }, 2000);
    return rows.sort((a, b) => ms(a.started_at) - ms(b.started_at));
  }

  /** The newest open session, or null. */
  async findOpen(userId) {
    const open = await this.listWhere({ user_id: userId, status: 'open' }, 50);
    return open.sort((a, b) => ms(b.started_at) - ms(a.started_at))[0] || null;
  }

  async close(id, reason) {
    return this.update(id, { status: 'closed', ended_at: Timestamp.now(), end_reason: reason });
  }

  async openNew(userId, number) {
    return this.create({
      user_id: userId,
      user_session_number: number,
      status: 'open',
      started_at: Timestamp.now(),
      ended_at: null,
      end_reason: null
    });
  }
}

module.exports = new JournalSessionRepository();
module.exports.ms = ms;
