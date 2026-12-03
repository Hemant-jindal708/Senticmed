const SimpleRepository = require('./simpleRepository');
const { db, COLLECTIONS } = require('../config/firebase/firestore');
const { fromDoc } = require('../utils/docNormalizer');

const { tsMs: ms } = require('../utils/time');

/**
 * Red-zone check-in responses (SoulScribe's user_red_zone_logs).
 * { user_id, session_id, user_session_number, did_contact, did_activity, did_grounding,
 *   activity_label, contact_id, escalation_sent, escalated_at, created_at }
 */
class RedZoneRepository extends SimpleRepository {
  constructor() {
    super(COLLECTIONS.RED_ZONE_LOGS);
  }

  /** Newest first. */
  async listForUser(userId) {
    const rows = await this.listWhere({ user_id: userId }, 1000);
    return rows.sort((a, b) => ms(b.offered_at || b.created_at) - ms(a.offered_at || a.created_at));
  }

  async markEscalated(ids, at) {
    const batch = db.batch();
    ids.forEach((id) => batch.update(this.collection.doc(id), { escalation_sent: true, escalated_at: at, updated_at: at }));
    await batch.commit();
  }
}

/** Trusted contacts + coping activities. doc id = user uid. */
class SupportPlanRepository {
  constructor() {
    this.collection = db.collection(COLLECTIONS.SUPPORT_PLANS);
  }

  async get(userId) {
    const doc = await this.collection.doc(userId).get();
    return doc.exists ? fromDoc(doc) : null;
  }

  async set(userId, plan, now) {
    await this.collection.doc(userId).set({ ...plan, user_id: userId, updated_at: now }, { merge: false });
    return this.get(userId);
  }
}

module.exports = new RedZoneRepository();
module.exports.supportPlans = new SupportPlanRepository();
module.exports.ms = ms;
