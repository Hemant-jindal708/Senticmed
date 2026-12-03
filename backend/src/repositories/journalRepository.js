const { db, Timestamp, COLLECTIONS } = require('../config/firebase/firestore');
const { fromDoc } = require('../utils/docNormalizer');
const { pagedQuery } = require('./indexedQuery');

class JournalRepository {
  constructor() {
    this.collection = db.collection(COLLECTIONS.JOURNAL_ENTRIES);
  }

  async create(userId, data) {
    const now = Timestamp.now();
    const entryDate = data.entry_date || new Date().toISOString().split('T')[0];

    const entry = {
      user_id: userId,
      masked_content: data.masked_content || '',
      entry_type: data.entry_type || 'daily_journal',
      input_source: data.input_source || 'text',
      audio_transcript_confidence: data.audio_transcript_confidence !== undefined ? data.audio_transcript_confidence : null,
      extracted_themes: data.extracted_themes || [],
      entry_date: entryDate,
      created_at: now,
      visibility: data.visibility === 'shared' ? 'shared' : 'private',
      detected_emotions: {
        primary_state: data.detected_emotions?.primary_state || 'neutral',
        confidence: data.detected_emotions?.confidence ?? 0.5,
        sentiment_score: data.detected_emotions?.sentiment_score ?? 0.0,
        all_28_states: data.detected_emotions?.all_28_states || {},
        // Emotions above the model's per-label threshold, strongest first: [{ label, score }]
        fine_grained_emotions: Array.isArray(data.detected_emotions?.fine_grained_emotions)
          ? data.detected_emotions.fine_grained_emotions.slice(0, 10)
          : [],
        // Text model collapsed to the 6 core (Ekman) emotions, if the model service returned them
        ekman_scores: data.detected_emotions?.ekman_scores || null,
        vocal_prosody: data.detected_emotions?.vocal_prosody || null,
        // Voice entries only: how the voice model and text model were combined
        voice_analysis: data.detected_emotions?.voice_analysis || null,
        provenance: data.detected_emotions?.provenance || null,
        corrected_emotion: data.detected_emotions?.corrected_emotion || null,
        correction_reason: data.detected_emotions?.correction_reason || null,
        user_correction_timestamp: data.detected_emotions?.user_correction_timestamp || null
      },
      intent_object: {
        intent: data.intent_object?.intent || 'general_reflection',
        clarified_to: data.intent_object?.clarified_to || '',
        triggers: data.intent_object?.triggers || [],
        coping_attempts: data.intent_object?.coping_attempts || []
      },
      reflection_prompt: {
        prompt_text: data.reflection_prompt?.prompt_text || '',
        prompt_type: data.reflection_prompt?.prompt_type || 'cbt_clarification',
        generated_at: data.reflection_prompt?.generated_at || now,
        user_response: data.reflection_prompt?.user_response || null,
        user_response_timestamp: data.reflection_prompt?.user_response_timestamp || null,
        was_helpful: data.reflection_prompt?.was_helpful ?? null
      },
      biometrics: data.biometrics
        ? {
            resting_hr: data.biometrics.resting_hr ?? null,
            hr_variability: data.biometrics.hr_variability ?? null,
            sleep_hours: data.biometrics.sleep_hours ?? null,
            sleep_quality_score: data.biometrics.sleep_quality_score ?? null,
            steps: data.biometrics.steps ?? null,
            stress_level: data.biometrics.stress_level ?? null,
            sync_timestamp: data.biometrics.sync_timestamp || now
          }
        : null,
      safety_flags: {
        severity_flag: data.safety_flags?.severity_flag || 'normal',
        red_zone_triggered: data.safety_flags?.red_zone_triggered || false,
        crisis_language_detected: data.safety_flags?.crisis_language_detected || false
      },
      // SoulScribe pipeline: where the entry sits, how it scored, its summary and the reflection
      session_id: data.session_id || null,
      thread_id: data.thread_id || null,
      emotion_score: data.emotion_score || null,
      summary: data.summary || null,
      soul_reflection: data.soul_reflection || null
    };

    const docRef = await this.collection.add(entry);
    return { id: docRef.id, ...entry };
  }

  async getById(id) {
    const doc = await this.collection.doc(id).get();
    if (!doc.exists) {
      return null;
    }
    return fromDoc(doc);
  }

  /**
   * Recent entries for analysis (mood <-> fitness). Equality-only query, so it needs no composite
   * index; dates are filtered and sorted in memory by the caller.
   */
  async listForAnalysis(userId, { sharedOnly = false, limit = 500 } = {}) {
    let query = this.collection.where('user_id', '==', userId);
    if (sharedOnly) query = query.where('visibility', '==', 'shared');
    const snap = await query.limit(limit).get();
    return snap.docs.map(fromDoc);
  }

  async listByUser(userId, filters) {
    return this._list({ user_id: userId }, filters, 'journal_entries.listByUser');
  }

  /**
   * Entries a patient explicitly shared. Entries without `visibility` are private and never match.
   */
  async listSharedByUser(userId, filters) {
    return this._list({ user_id: userId, visibility: 'shared' }, filters, 'journal_entries.listSharedByUser');
  }

  async _list(equality, { page = 1, limit = 20, startDate, endDate, severity } = {}, label) {
    const { items: entries, hasMore } = await pagedQuery({
      collection: this.collection,
      equality: { ...equality, 'safety_flags.severity_flag': severity },
      ranges: [
        { field: 'entry_date', op: '>=', value: startDate },
        { field: 'entry_date', op: '<=', value: endDate }
      ],
      orderBy: { field: 'created_at', direction: 'desc' },
      page,
      limit,
      label
    });

    return {
      entries,
      pagination: {
        page,
        limit,
        hasMore,
        count: entries.length
      }
    };
  }

  async update(id, userId, updates) {
    const docRef = this.collection.doc(id);
    const existing = await docRef.get();

    if (!existing.exists) {
      return { notFound: true };
    }
    if (existing.data().user_id !== userId) {
      return { forbidden: true };
    }

    const payload = {};
    if (updates.extracted_themes !== undefined) payload.extracted_themes = updates.extracted_themes;
    if (updates.visibility !== undefined) payload.visibility = updates.visibility;
    // Text edits: only the service sets these, after server-side masking and re-analysis
    if (updates.masked_content !== undefined) payload.masked_content = updates.masked_content;
    if (updates.edited_at !== undefined) payload.edited_at = updates.edited_at;

    if (updates.detected_emotions) {
      const current = existing.data().detected_emotions || {};
      payload.detected_emotions = { ...current, ...updates.detected_emotions };
    }
    if (updates.intent_object) {
      const current = existing.data().intent_object || {};
      payload.intent_object = { ...current, ...updates.intent_object };
    }
    if (updates.reflection_prompt) {
      const current = existing.data().reflection_prompt || {};
      payload.reflection_prompt = { ...current, ...updates.reflection_prompt };
    }
    if (updates.biometrics) {
      const current = existing.data().biometrics || {};
      payload.biometrics = { ...current, ...updates.biometrics };
    }
    // Set only by the service (re-analysis after a text edit, background analysis)
    for (const field of ['emotion_score', 'summary', 'intent_object_replace', 'reflection_prompt_replace']) {
      if (updates[field] === undefined) continue;
      if (field === 'intent_object_replace') payload.intent_object = updates[field];
      else if (field === 'reflection_prompt_replace') {
        const current = existing.data().reflection_prompt || {};
        // keep what the user wrote; replace only the generated prompt
        payload.reflection_prompt = { ...updates[field], user_response: current.user_response ?? null,
          user_response_timestamp: current.user_response_timestamp ?? null, was_helpful: current.was_helpful ?? null };
      } else payload[field] = updates[field];
    }
    if (updates.safety_flags) {
      const current = existing.data().safety_flags || {};
      payload.safety_flags = { ...current, ...updates.safety_flags };
    }

    await docRef.update(payload);
    const updated = await docRef.get();
    return { data: fromDoc(updated) };
  }

  async delete(id, userId) {
    const docRef = this.collection.doc(id);
    const existing = await docRef.get();

    if (!existing.exists) {
      return { notFound: true };
    }
    if (existing.data().user_id !== userId) {
      return { forbidden: true };
    }

    await docRef.delete();
    return { success: true };
  }
}

module.exports = new JournalRepository();
