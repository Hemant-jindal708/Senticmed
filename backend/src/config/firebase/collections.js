/**
 * Firestore collection names. Kept dependency-free so tests can import it without
 * initializing the Firebase Admin SDK.
 */
const COLLECTIONS = Object.freeze({
  USERS: 'users',
  THERAPIST_BRIDGES: 'therapist_bridges',
  MEMORIES: 'memories',
  JOURNAL_ENTRIES: 'journal_entries',
  // doc id = journal entry id; sentence embedding of the entry for "Chat with your past"
  JOURNAL_EMBEDDINGS: 'journal_embeddings',
  // doc id = journal entry id; sentence embedding of the entry's SUMMARY (RAG over past entries)
  JOURNAL_SUMMARY_EMBEDDINGS: 'journal_summary_embeddings',
  // One journaling session per login (opened at sign-in, closed at sign-out)
  JOURNAL_SESSIONS: 'journal_sessions',
  // A conversation inside a session: an entry, the reflection, and the follow-ups
  JOURNAL_THREADS: 'journal_threads',
  // Red-zone check-in responses (contact / activity / ignored) and escalations
  RED_ZONE_LOGS: 'red_zone_logs',
  // doc id = user uid; trusted contacts + coping activities for the red-zone check-in
  SUPPORT_PLANS: 'support_plans',
  REFLECTION_PROMPTS: 'reflection_prompts_and_responses',
  RED_FLAG_ALERTS: 'red_flag_alert_logs',
  CONSENT_AUDIT: 'consent_audit_logs',
  BIOMETRIC_SYNC: 'biometric_sync_logs',
  MEMORY_FEEDBACK: 'memory_feedback',
  ADMIN_AUDIT: 'admin_audit_logs',
  APPOINTMENTS: 'appointments',
  CARE_INSTRUCTIONS: 'care_instructions',
  MESSAGES: 'messages',
  CLINICS: 'clinics',
  // doc id = user uid; holds the ENCRYPTED Google refresh token + connection status
  FITNESS_CONNECTIONS: 'fitness_connections',
  // doc id = `${uid}_${YYYY-MM-DD}`; one row of daily metrics per user per day
  FITNESS_DAILY_METRICS: 'fitness_daily_metrics'
});

module.exports = { COLLECTIONS };
