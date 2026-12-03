const SimpleRepository = require('./simpleRepository');
const { COLLECTIONS } = require('../config/firebase/firestore');

const { tsMs: ms } = require('../utils/time');

/**
 * Journal threads: a conversation inside a session (an entry, SoulScribe's reflection, follow-ups).
 * { user_id, session_id, user_thread_number, title, created_at, updated_at }
 */
class JournalThreadRepository extends SimpleRepository {
  constructor() {
    super(COLLECTIONS.JOURNAL_THREADS);
  }

  async listForUser(userId) {
    const rows = await this.listWhere({ user_id: userId }, 5000);
    return rows.sort((a, b) => ms(a.created_at) - ms(b.created_at));
  }
}

module.exports = new JournalThreadRepository();
