const { db, Timestamp, COLLECTIONS } = require('../config/firebase/firestore');

const MAX_PER_USER = 2000;

/**
 * Sentence embeddings of journal entries ("Chat with your past"). One document per entry
 * (doc id = entry id). Only the owner's searches read them; they are never sent to clients.
 * `content_hash` detects edited entries; `model` detects a changed embedding model.
 */
class EmbeddingRepository {
  constructor(collectionName = COLLECTIONS.JOURNAL_EMBEDDINGS) {
    this.collection = db.collection(collectionName);
  }

  /** Map entryId -> { model, content_hash, vector } for one user. Equality filter only (no composite index). */
  async mapForUser(userId) {
    const snap = await this.collection.where('user_id', '==', userId).limit(MAX_PER_USER).get();
    const out = new Map();
    snap.docs.forEach((doc) => {
      const d = doc.data();
      if (Array.isArray(d.vector)) out.set(doc.id, { model: d.model, content_hash: d.content_hash, vector: d.vector });
    });
    return out;
  }

  async upsert(entryId, userId, { model, contentHash, vector }) {
    await this.collection.doc(entryId).set({
      user_id: userId,
      entry_id: entryId,
      model,
      dim: vector.length,
      content_hash: contentHash,
      vector,
      updated_at: Timestamp.now()
    });
  }

  async delete(entryId) {
    await this.collection.doc(entryId).delete();
  }
}

module.exports = new EmbeddingRepository();
// Same storage for the entry SUMMARIES that the SoulScribe RAG search compares
module.exports.summaries = new EmbeddingRepository(COLLECTIONS.JOURNAL_SUMMARY_EMBEDDINGS);
