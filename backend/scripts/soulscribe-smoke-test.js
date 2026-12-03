#!/usr/bin/env node
/**
 * End-to-end check of the SoulScribe journal pipeline against the running API, using a TEMPORARY
 * account (same approach as live-smoke-test.js):
 *
 *   node scripts/soulscribe-smoke-test.js            # prints the plan, does nothing
 *   node scripts/soulscribe-smoke-test.js --apply    # runs it (API on SMOKE_API_URL, default http://localhost:5001/api)
 *
 * Checks: session per login, emotions scored +1/0/-1, summary, RAG over past summaries, the
 * reflective message, thread continuation, threads timeline, emotional arc, red-zone status,
 * support plan, session closed at logout. Prints timings. ALWAYS deletes the account and every
 * document it created, then verifies nothing is left. Prints no tokens or credentials.
 */
const crypto = require('crypto');
const { parseArgs, loadFirebase, banner } = require('./lib/common');

const API = process.env.SMOKE_API_URL || `http://localhost:${process.env.PORT || 5001}/api`;
const EMAIL = `soulscribe-smoke-${Date.now()}@sentience.invalid`;
const OWNED_COLLECTIONS = [
  'journal_entries', 'journal_embeddings', 'journal_summary_embeddings', 'journal_sessions', 'journal_threads',
  'red_zone_logs', 'reflection_prompts_and_responses', 'memories', 'red_flag_alert_logs', 'memory_feedback'
];

const ENTRIES = [
  'My chemistry final is on Friday and I keep thinking I am going to fail. I studied all evening but nothing sticks and my chest feels tight.',
  'Had a lovely walk with my sister today. We laughed about old family trips and I felt grateful and calm for the first time this week.',
  'Exams again. I froze during the maths mock test this morning and now I am scared the real one will go the same way.'
];

async function webApiKey(projectId) {
  const { GoogleAuth } = require('google-auth-library');
  const { firebase } = require('../src/config/env');
  const client = await new GoogleAuth({ keyFile: firebase.serviceAccountPath, scopes: ['https://www.googleapis.com/auth/cloud-platform'] }).getClient();
  const apps = (await client.request({ url: `https://firebase.googleapis.com/v1beta1/projects/${projectId}/webApps` })).data.apps || [];
  const cfg = (await client.request({ url: `https://firebase.googleapis.com/v1beta1/projects/${projectId}/webApps/${apps[0].appId}/config` })).data;
  return cfg.apiKey;
}

async function call(method, path, token, body) {
  const started = Date.now();
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: res.status, body: await res.json().catch(() => null), ms: Date.now() - started };
}

(async () => {
  const args = parseArgs();
  banner('SoulScribe pipeline smoke test (temporary account)', Boolean(args.apply));
  if (!args.apply) {
    console.log(`Would create ${EMAIL}, write ${ENTRIES.length + 1} journal entries through ${API}, check the pipeline, then delete the account and its documents.`);
    process.exit(0);
  }
  const { db, auth } = loadFirebase();
  const projectId = require('../src/config/env').firebase.projectId;
  const results = [];
  const check = (name, ok, detail = '') => {
    results.push({ name, ok });
    console.log(`  ${ok ? '✔' : '✘'} ${name}${detail ? ` — ${detail}` : ''}`);
  };
  let uid;
  try {
    const password = crypto.randomBytes(18).toString('base64url');
    uid = (await auth.createUser({ email: EMAIL, password, displayName: 'SoulScribe Smoke' })).uid;
    const key = await webApiKey(projectId);
    const signIn = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${key}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: EMAIL, password, returnSecureToken: true })
    }).then((r) => r.json());
    const token = signIn.idToken;
    check('temporary account signed in', Boolean(token));
    await call('GET', '/users/me', token);

    const start = await call('POST', '/journal-sessions/start', token);
    check('login opens session #1', start.status === 201 && start.body.data.user_session_number === 1);

    const created = [];
    for (const content of ENTRIES) {
      const r = await call('POST', '/journal-entries', token, { content, visibility: 'private' });
      created.push(r);
      const d = r.body?.data || {};
      console.log(`\n  ▸ "${content.slice(0, 60)}…"  (${(r.ms / 1000).toFixed(1)} s)`);
      console.log(`    emotions: ${(d.emotion_score?.labels || []).map((l) => `${l.label} ${l.score > 0 ? '+1' : l.score < 0 ? '-1' : '0'}`).join(', ')}  → entry score ${d.emotion_score?.score}`);
      console.log(`    summary (${d.summary?.source}): ${d.summary?.text}`);
      console.log(`    themes: ${(d.summary?.themes || []).join(', ')}`);
      console.log(`    related: ${(d.soul_reflection?.related || []).map((x) => `${x.date_label} sim ${x.similarity}`).join('; ') || 'none'}`);
      console.log(`    reflection (${d.soul_reflection?.source}${d.soul_reflection?.model ? `, ${d.soul_reflection.model}` : ''}):\n      ${d.soul_reflection?.message}\n`);
    }
    check('entries saved', created.every((r) => r.status === 201), created.map((r) => r.status).join(','));
    const [a, b, c] = created.map((r) => r.body.data);
    check('every entry has a summary, a score and a reflection', [a, b, c].every((e) => e.summary?.text && typeof e.emotion_score?.score === 'number' && e.soul_reflection?.message));
    check('emotions scored +1 / 0 / -1', [a, b, c].every((e) => e.emotion_score.labels.every((l) => [1, 0, -1].includes(l.score))));
    check('anxious exam entry scores negative', a.emotion_score.score < 0, String(a.emotion_score.score));
    check('grateful walk entry scores positive', b.emotion_score.score > 0, String(b.emotion_score.score));
    check('RAG: second exam entry retrieves the first exam entry', (c.soul_reflection.related || []).some((x) => x.entry_id === a.id),
      (c.soul_reflection.related || []).map((x) => x.entry_id === a.id ? 'exam#1' : x.entry_id === b.id ? 'walk' : x.entry_id).join(','));
    check('RAG: unrelated walk entry is not retrieved for the exam entry', !(c.soul_reflection.related || []).some((x) => x.entry_id === b.id));
    check('each new entry starts its own thread in the session', new Set([a, b, c].map((e) => e.thread_id)).size === 3 && [a, b, c].every((e) => e.session_id === a.session_id));

    const follow = await call('POST', '/journal-entries', token, { content: 'Thanks. Honestly I think I am most afraid of letting my parents down.', thread_id: c.thread_id });
    const f = follow.body?.data || {};
    console.log(`  ▸ follow-up in thread (${(follow.ms / 1000).toFixed(1)} s): ${f.soul_reflection?.message}\n`);
    check('follow-up continues the same thread', follow.status === 201 && f.thread_id === c.thread_id);

    const timeline = await call('GET', '/threads', token);
    const s1 = timeline.body?.data?.[0];
    check('threads timeline: 1 session, 3 threads, follow-up in thread 3', timeline.status === 200 && s1?.threads?.length === 3
      && s1.threads.find((t) => t.id === c.thread_id)?.turns.length === 2);

    const arc = await call('GET', '/wellbeing/arc', token);
    const sess = arc.body?.data?.sessions?.[0];
    const expected = [a, b, c, f].reduce((s, e) => s + (e.emotion_score?.score || 0), 0);
    check('emotional arc: session net score = sum of entry scores', arc.status === 200 && sess?.net_score === expected, `${sess?.net_score} (arc ${sess?.arc_type})`);
    check('red-zone status needs 5 sessions', arc.body?.data?.status?.status === 'insufficient_data');

    const plan = await call('PUT', '/wellbeing/support-plan', token, {
      contacts: [{ name: 'Test Contact', relationship: 'friend', email: 'contact@sentience.invalid', ok_to_notify: true }],
      coping_activities: ['Go for a walk', 'Box breathing']
    });
    check('support plan saved', plan.status === 200 && plan.body.data.contacts[0].id && plan.body.data.coping_activities.length === 2);

    await call('POST', '/users/me/logout', token);
    const sessions = await db.collection('journal_sessions').where('user_id', '==', uid).get();
    check('logout closes the session', sessions.docs.every((d) => d.data().status === 'closed'));
    const times = [...created, follow].map((r) => r.ms / 1000);
    console.log(`\n  entry latency: avg ${(times.reduce((s, t) => s + t, 0) / times.length).toFixed(1)} s, max ${Math.max(...times).toFixed(1)} s`);
  } catch (err) {
    check('unexpected error', false, err.message.split('\n')[0]);
  } finally {
    if (uid) {
      // Background analysis (intent / CBT prompt / memories) writes after the response, up to ~25 s
      // later per entry: wait until every entry has its CBT prompt (or 3 min) before cleaning up
      const entryCount = (await db.collection('journal_entries').where('user_id', '==', uid).get()).size;
      const deadline = Date.now() + 180000;
      process.stdout.write('  waiting for background analysis before cleanup');
      while (Date.now() < deadline) {
        const prompts = (await db.collection('reflection_prompts_and_responses').where('user_id', '==', uid).get()).size;
        if (prompts >= entryCount) break;
        process.stdout.write('.');
        await new Promise((r) => setTimeout(r, 5000));
      }
      await new Promise((r) => setTimeout(r, 5000)); // memories are written just after the prompt
      console.log('');
      const leftovers = [];
      for (const coll of OWNED_COLLECTIONS) {
        const snap = await db.collection(coll).where('user_id', '==', uid).get();
        for (const doc of snap.docs) await doc.ref.delete();
      }
      await db.collection('support_plans').doc(uid).delete();
      await db.collection('users').doc(uid).delete();
      await auth.deleteUser(uid).catch(() => {});
      for (const coll of OWNED_COLLECTIONS) {
        if (!(await db.collection(coll).where('user_id', '==', uid).get()).empty) leftovers.push(coll);
      }
      check('cleanup: account and all test documents deleted', leftovers.length === 0, leftovers.join(', '));
    }
    const failed = results.filter((r) => !r.ok).length;
    console.log(`\nSoulScribe smoke test: ${results.length - failed}/${results.length} passed`);
    process.exit(failed ? 1 : 0);
  }
})();
