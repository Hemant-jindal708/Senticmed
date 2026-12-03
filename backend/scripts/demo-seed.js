#!/usr/bin/env node
/**
 * Demo accounts for the project evaluation: a patient with ~4 weeks of journal history, a doctor
 * with consent to that patient, and an admin. Everything except account creation goes through
 * the running backend API, exactly like the app, so every entry is analysed by the real models
 * (SoulScribe text emotion, the local LLM for intent/CBT prompt/memories, WavLM + Whisper for the
 * voice entry, embeddings for "Chat with your past"). Emotions are never hard-coded here.
 *
 * Only the three demo accounts below are ever created or deleted. Each is marked
 * `demo_account: true` in its users document; --reset refuses to delete an account without it.
 *
 *   npm run demo:seed  -- --apply           # create the demo accounts (fails if they exist)
 *   npm run demo:reset -- --apply           # delete the demo accounts + their data, then seed again
 *   node scripts/demo-seed.js --remove --apply   # delete only
 *
 * Requirements: the backend API running against the same Firebase project (default
 * http://localhost:$PORT), and the model service for real analysis (warns if it is not live).
 * Options: --api <url>, --web-api-key <key> (default: frontend/.env.local VITE_FIREBASE_API_KEY).
 * Dry run (no --apply) only prints the plan. Works against the emulators when
 * FIRESTORE_EMULATOR_HOST / FIREBASE_AUTH_EMULATOR_HOST are set.
 */
const fs = require('fs');
const path = require('path');
const { parseArgs, loadFirebase, banner } = require('./lib/common');

// The demo password is never in the repository: set DEMO_ACCOUNT_PASSWORD in backend/.env (git-ignored).
// Only the local emulators have a built-in default.
require('dotenv').config({ path: path.resolve(__dirname, '..', '.env') });
const PASSWORD = process.env.DEMO_ACCOUNT_PASSWORD || (process.env.FIREBASE_AUTH_EMULATOR_HOST ? 'emulator-demo-password' : '');
const ACCOUNTS = {
  patient: { email: 'demo.patient@sentimed-demo.example.com', name: 'Maya Sharma' },
  doctor: { email: 'demo.doctor@sentimed-demo.example.com', name: 'Dr. Ananya Rao' },
  admin: { email: 'demo.admin@sentimed-demo.example.com', name: 'SentiMed Admin' }
};
const DEMO_EMAILS = new Set(Object.values(ACCOUNTS).map((a) => a.email));

// Collections holding per-user data keyed by these fields (same list as account deletion + care data)
const USER_FIELDS = {
  journal_entries: ['user_id'],
  journal_embeddings: ['user_id'],
  memories: ['user_id'],
  reflection_prompts_and_responses: ['user_id'],
  red_flag_alert_logs: ['user_id', 'therapist_id'],
  therapist_bridges: ['user_id', 'therapist_id'],
  consent_audit_logs: ['user_id'],
  biometric_sync_logs: ['user_id'],
  memory_feedback: ['user_id'],
  appointments: ['patient_id', 'doctor_id'],
  care_instructions: ['patient_id', 'doctor_id'],
  messages: ['patient_id', 'doctor_id'],
  admin_audit_logs: ['actor_id', 'target_id']
};

/*
 * ~4 weeks of a student's journal: exam stress -> a bad day -> a good trip -> recovery.
 * [days ago, time, text, { shared, tags }]. Emotions come from the models, not from here.
 */
const ENTRIES = [
  [27, '21:10', 'First week of the new semester. Classes look interesting but the workload already feels heavy. I made a study timetable and stuck to it today, which felt good.', { tags: ['study'] }],
  [26, '22:30', "Couldn't fall asleep until 2am again. My mind kept running through everything I have to finish before the midterms.", { tags: ['sleep'] }],
  [24, '20:05', "I'm really nervous about my chemistry midterm next week. I keep thinking I will fail and disappoint my parents.", { tags: ['exams'], shared: true }],
  [23, '19:40', 'Studied with Priya in the library for four hours. Explaining reactions to each other actually helped, and I feel a little more prepared.', { tags: ['exams', 'friends'] }],
  [22, '23:15', 'I keep panicking about the exam. My heart races every time I open the textbook and I cannot concentrate at all.', { tags: ['exams'], shared: true }],
  [21, '18:20', 'Called my sister and told her how stressed I am. She reminded me to take breaks, so I went for a short walk and did some breathing exercises. It helped a bit.', { tags: ['family', 'coping'] }],
  [20, '21:45', 'The chemistry exam was today. I blanked on two questions and walked out feeling awful.', { tags: ['exams'] }],
  [19, '22:50', "Worst day in a long time. Got the mock results back, I failed, and then I argued with my roommate over nothing. I feel so alone today and nothing seems to matter. Honestly some nights it feels like there's no reason to live.", { tags: ['exams', 'roommate'], shared: true }],
  [18, '20:30', 'Talked to my counsellor about yesterday. Saying it out loud made it feel less heavy. I apologised to my roommate and we are okay now.', { tags: ['coping', 'roommate'], shared: true }],
  [17, '19:00', "I'm so grateful for my friends who checked on me today. Priya brought food and we watched a silly movie together.", { tags: ['friends'] }],
  [15, '09:30', "Packing for the weekend trip to the hills with Priya and Rohan. I'm excited to get away from campus for a few days.", { tags: ['trip'] }],
  [14, '21:00', 'Our trip to the mountains was wonderful and so much fun. We hiked to the waterfall, laughed the whole way and ate maggi at the top.', { tags: ['trip', 'friends'], shared: true }],
  [13, '20:15', 'Spent the whole afternoon by the lake and it was perfect. I feel calm and content for the first time in weeks.', { tags: ['trip'] }],
  [12, '22:00', "Back on campus. A bit tired from travelling but I feel lighter. Planning to keep the walks going.", { tags: ['coping'] }],
  [10, '18:45', 'My manager at the cafe blamed me for his scheduling mistake in front of everyone. I am so angry about how unfair that was.', { tags: ['work'] }],
  [9, '21:20', 'Went for a run after my shift and it cleared my head. I decided to talk to my manager calmly tomorrow.', { tags: ['work', 'coping'] }],
  [8, '19:30', 'Talked to my manager and he apologised. Relieved that I spoke up instead of bottling it in.', { tags: ['work'], shared: true }],
  [6, '20:40', 'Got my midterm results back: I passed! Not a great grade, but I passed and I am really proud of how I pulled myself together.', { tags: ['exams'], shared: true }],
  [5, '22:10', 'Started the sleep routine my doctor suggested: no phone after 11 and some reading. Slept seven hours for the first time this month.', { tags: ['sleep'] }],
  [4, '19:15', "A little anxious about the presentation on Friday, but I've practised twice and I think I'll be fine.", { tags: ['study'] }],
  [3, '21:30', "I'm really proud of how well my presentation went. My professor said it was one of the clearest in the class.", { tags: ['study'], shared: true }],
  [1, '20:00', 'Today was a really good day, everything just went right. Morning walk, good classes and dinner with friends. Thank you to everyone who stuck with me this month.', { tags: ['friends'] }]
];
// One voice entry (real Whisper + WavLM + fusion), recorded with a built-in Windows voice
const VOICE_ENTRY = { daysAgo: 11, time: '21:40', file: path.resolve(__dirname, '..', '..', 'e2e', 'demo', 'clips', 'seed-voice-calm.wav') };

const args = parseArgs();
const apply = Boolean(args.apply);
const mode = args.remove ? 'remove' : args.reset ? 'reset' : 'seed';

function webApiKey() {
  if (args['web-api-key']) return args['web-api-key'];
  if (process.env.FIREBASE_AUTH_EMULATOR_HOST) return 'demo-api-key';
  const envFile = path.resolve(__dirname, '..', '..', 'frontend', '.env.local');
  const line = fs.existsSync(envFile) && fs.readFileSync(envFile, 'utf8').split(/\r?\n/).find((l) => l.startsWith('VITE_FIREBASE_API_KEY='));
  const key = line && line.split('=')[1].trim();
  if (!key) throw new Error('No web API key: pass --web-api-key or set VITE_FIREBASE_API_KEY in frontend/.env.local');
  return key;
}

async function signIn(email) {
  const host = process.env.FIREBASE_AUTH_EMULATOR_HOST
    ? `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com`
    : 'https://identitytoolkit.googleapis.com';
  const res = await fetch(`${host}/v1/accounts:signInWithPassword?key=${encodeURIComponent(webApiKey())}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD, returnSecureToken: true })
  });
  const body = await res.json();
  if (!res.ok) throw new Error(`Sign-in failed for ${email}: ${body.error?.message || res.status}`);
  return body.idToken;
}

function apiClient(base, token) {
  const call = async (method, p, body, { raw, contentType } = {}) => {
    const res = await fetch(`${base}/api${p}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': contentType || 'application/json' } : {}) },
      body: body ? (raw ? body : JSON.stringify(body)) : undefined
    });
    const json = await res.json().catch(() => null);
    if (!res.ok) throw new Error(`${method} ${p} -> ${res.status} ${json?.error?.code || ''} ${json?.error?.message || ''}`);
    return json.data;
  };
  return { get: (p) => call('GET', p), post: (p, b, o) => call('POST', p, b, o), put: (p, b) => call('PUT', p, b), patch: (p, b) => call('PATCH', p, b) };
}

const dayIso = (daysAgo) => new Date(Date.now() - daysAgo * 86400000).toISOString().slice(0, 10);
const atTime = (daysAgo, hhmm) => {
  const d = new Date(Date.now() - daysAgo * 86400000);
  const [h, m] = hhmm.split(':').map(Number);
  d.setHours(h, m, 0, 0);
  return d;
};

async function findDemoUsers(auth) {
  const found = {};
  for (const [role, a] of Object.entries(ACCOUNTS)) {
    try {
      found[role] = await auth.getUserByEmail(a.email);
    } catch (err) {
      if (err.code !== 'auth/user-not-found') throw err;
    }
  }
  return found;
}

async function removeDemo({ db, auth }) {
  const users = await findDemoUsers(auth);
  const uids = Object.values(users).map((u) => u.uid);
  if (!uids.length) {
    console.log('No demo accounts found.');
    return;
  }
  for (const u of Object.values(users)) {
    if (!DEMO_EMAILS.has(u.email)) throw new Error(`Refusing to delete ${u.email}: not a demo account email`);
    const doc = await db.collection('users').doc(u.uid).get();
    if (doc.exists && doc.data().demo_account !== true) {
      throw new Error(`Refusing to delete ${u.email}: its users document is not marked demo_account (not created by this script)`);
    }
  }
  let deleted = 0;
  for (const [coll, fields] of Object.entries(USER_FIELDS)) {
    for (const field of fields) {
      for (const uid of uids) {
        const snap = await db.collection(coll).where(field, '==', uid).get();
        if (!snap.size) continue;
        if (apply) {
          const batch = db.batch();
          snap.docs.forEach((d) => batch.delete(d.ref));
          await batch.commit();
        }
        deleted += snap.size;
      }
    }
  }
  for (const u of Object.values(users)) {
    if (apply) {
      await db.collection('users').doc(u.uid).delete();
      await auth.deleteUser(u.uid);
    }
    console.log(`${apply ? 'Deleted' : 'Would delete'} ${u.email} (${u.uid})`);
  }
  console.log(`${apply ? 'Deleted' : 'Would delete'} ${deleted} related documents.`);
}

async function seedDemo({ db, auth, firestore }) {
  const base = (args.api || `http://localhost:${process.env.PORT || 5000}`).replace(/\/$/, '');
  const health = await fetch(`${base}/api/health/model`).then((r) => r.json()).catch(() => null);
  if (!health) throw new Error(`Backend not reachable at ${base}. Start it first (npm run dev) or pass --api.`);
  const models = health.data?.upstream?.models || health.data?.model?.upstream?.models || null;
  console.log('Model service:', models ? JSON.stringify(models) : JSON.stringify(health.data).slice(0, 200));
  if (!models?.text_soulscribe) console.warn('WARNING: the model service does not report a live text model; entries would use the built-in rules.');

  const existing = await findDemoUsers(auth);
  // (a reset dry run has not deleted them yet)
  if (Object.keys(existing).length && !(mode === 'reset' && !apply)) throw new Error('Demo accounts already exist. Use npm run demo:reset -- --apply.');
  console.log(`Plan: 3 accounts, ${ENTRIES.length} text entries + 1 voice entry over ${ENTRIES[0][0]} days, consent, appointment, care instruction, messages.`);
  if (!apply) return;

  const uid = {};
  for (const [role, a] of Object.entries(ACCOUNTS)) {
    const rec = await auth.createUser({ email: a.email, password: PASSWORD, displayName: a.name, emailVerified: true });
    uid[role] = rec.uid;
  }
  const markDemo = (u) => db.collection('users').doc(u).set({ demo_account: true }, { merge: true });

  // Admin: bootstrap like scripts/set-role.js
  const { setUserRole } = require('../src/services/roleService');
  await setUserRole({ uid: 'demo-seed-script', role: 'system' }, uid.admin, 'admin');
  await markDemo(uid.admin);
  const admin = apiClient(base, await signIn(ACCOUNTS.admin.email));
  await admin.patch('/users/me', { full_name: ACCOUNTS.admin.name }).catch(() => admin.get('/users/me'));

  // Doctor: signs up, then the admin promotes them through the admin API (audited)
  let doctorApi = apiClient(base, await signIn(ACCOUNTS.doctor.email));
  await doctorApi.get('/users/me');
  await markDemo(uid.doctor);
  await admin.post('/admin/doctors', { email: ACCOUNTS.doctor.email, specialization: 'Clinical Psychology', clinic_name: 'SentiMed Wellness Clinic' });
  doctorApi = apiClient(base, await signIn(ACCOUNTS.doctor.email)); // new token carries the doctor role
  await doctorApi.patch('/users/me', { full_name: ACCOUNTS.doctor.name }).catch(() => {});

  // Patient: onboarding through the API
  const patient = apiClient(base, await signIn(ACCOUNTS.patient.email));
  await patient.get('/users/me');
  await markDemo(uid.patient);
  await patient.put('/users/me/onboarding', {
    basic_info: { full_name: ACCOUNTS.patient.name, phone: '+91 98765 43210', language: 'English' },
    emergency_contact: { name: 'Neha Sharma', relation: 'Sister', phone: '+91 98765 12345' },
    wellness_answers: { mood: 'Stressed', anxiety: 'mild', sleep: 'moderate', energy: 'Low' },
    safety_answers: { crisis_thoughts: 'none', immediate_risk: 'no' },
    privacy_consent: true
  });
  await patient.post('/consent/therapist', { therapist_id: uid.doctor, access_level: 'full_reflection_access', red_flag_alerts_enabled: true });
  console.log('Accounts, onboarding and consent done. Writing journal entries through the models...');

  const backdate = async (entryId, daysAgo, hhmm) => {
    const ts = firestore.Timestamp.fromDate(atTime(daysAgo, hhmm));
    await db.collection('journal_entries').doc(entryId).update({ created_at: ts, entry_date: dayIso(daysAgo) });
    // a red-flag alert raised by this entry carries the entry's id in its reason
    const alerts = await db.collection('red_flag_alert_logs').where('user_id', '==', uid.patient).get();
    await Promise.all(alerts.docs.filter((d) => String(d.data().trigger_reason || '').includes(entryId))
      .map((d) => d.ref.update({ triggered_at: ts })));
    for (const coll of ['memories', 'reflection_prompts_and_responses']) {
      const field = coll === 'memories' ? 'metadata.associated_entry_id' : 'entry_id';
      const snap = await db.collection(coll).where(field, '==', entryId).get();
      await Promise.all(snap.docs.map((d) => d.ref.update({ created_at: ts })));
    }
  };

  for (const [daysAgo, time, content, opt] of ENTRIES) {
    const t0 = Date.now();
    const e = await patient.post('/journal-entries', {
      content,
      entry_date: dayIso(daysAgo),
      visibility: opt.shared ? 'shared' : 'private',
      extracted_themes: opt.tags || []
    });
    await backdate(e.id, daysAgo, time);
    const de = e.detected_emotions || {};
    console.log(`  ${dayIso(daysAgo)}  ${String(de.primary_state).padEnd(14)} ${(de.confidence ?? 0).toFixed(2)}  ${(de.provenance?.model || de.provenance?.adapter || '?').padEnd(14)} ${e.safety_flags?.severity_flag === 'high' ? 'HIGH ' : ''}${Date.now() - t0}ms  ${content.slice(0, 50)}`);
  }

  if (fs.existsSync(VOICE_ENTRY.file)) {
    const audio = fs.readFileSync(VOICE_ENTRY.file);
    const v = await patient.post('/journal-entries/audio?visibility=private&tags=voice', audio, { raw: true, contentType: 'audio/wav' });
    await backdate(v.id, VOICE_ENTRY.daysAgo, VOICE_ENTRY.time);
    const va = v.detected_emotions?.voice_analysis || {};
    console.log(`  voice entry: ${v.detected_emotions?.primary_state} (${va.decision}; words ${va.text_says}, voice ${va.voice_says}) "${(v.masked_content || '').slice(0, 50)}"`);
  } else {
    console.warn(`  (voice entry skipped: ${VOICE_ENTRY.file} not found)`);
  }

  // Care: confirmed upcoming video consultation, a care instruction, and a short message exchange
  const appt = await patient.post('/appointments', {
    doctor_id: uid.doctor, date: dayIso(-3), time: '11:00 AM', type: 'Video Consultation',
    reason: 'Follow-up on exam stress and sleep routine'
  });
  await doctorApi.post(`/appointments/${appt.id}/actions`, { action: 'confirm', note: 'See you then, Maya.' });
  await doctorApi.post('/care-instructions', {
    patient_id: uid.patient, type: 'Sleep Hygiene', schedule: 'Every night: no screens after 11 PM, 10 minutes of reading',
    start_date: dayIso(5), notes: 'Keep a short note in your journal about how you slept.'
  });
  await doctorApi.post('/messages', { to: uid.patient, text: 'Hi Maya, I read your shared entries. Great job on the presentation! How is the new sleep routine going?' });
  await patient.post('/messages', { to: uid.doctor, text: 'Thank you! Much better, I slept seven hours twice this week.' });

  console.log('\nDemo accounts ready (password for all three: DEMO_ACCOUNT_PASSWORD in backend/.env)');
  for (const [role, a] of Object.entries(ACCOUNTS)) console.log(`  ${role.padEnd(8)} ${a.email}`);
}

(async () => {
  try {
    if (!PASSWORD && mode !== 'remove') {
      throw new Error('Set DEMO_ACCOUNT_PASSWORD in backend/.env (at least 12 characters) before seeding the demo accounts.');
    }
    const fb = loadFirebase();
    banner(`Demo accounts (${mode})`, apply);
    if (mode === 'remove' || mode === 'reset') await removeDemo(fb);
    if (mode === 'seed' || mode === 'reset') await seedDemo(fb);
    if (!apply) console.log('\nDry run only. Re-run with --apply.');
    process.exit(0);
  } catch (err) {
    console.error('ERROR:', err.message);
    process.exit(1);
  }
})();
