/**
 * SoulScribe pipeline: emotion scoring (+1/0/-1), summary, RAG over past summaries, reflective
 * message, sessions (one per login), threads, emotional arc, red zone + escalation, support plan.
 */
const request = require('supertest');
const { mockDb, mockAuth } = require('./mocks/firebaseAdminMock');

jest.mock('../src/config/firebase/admin', () => ({ firebaseApp: {}, auth: mockAuth, db: mockDb }));
jest.mock('../src/config/firebase/firestore', () => require('./mocks/firestoreModuleMock'));

const app = require('../src/app');
const modelService = require('../src/services/modelService');
const scoring = require('../src/services/emotionScoring');
const { _internals: llm } = require('../src/services/llmService');
const safetyService = require('../src/services/safetyService');
const mailService = require('../src/services/mailService');

const ME = 'Bearer token_user_soul_me';
const OTHER = 'Bearer token_user_soul_other';
const DOCTOR = 'Bearer doctor_token_soul_doc';

const write = async (token, content, extra = {}) => {
  const res = await request(app).post('/api/journal-entries').set('Authorization', token).send({ content, ...extra });
  expect(res.status).toBe(201);
  return res.body.data;
};
const get = (token, path) => request(app).get(`/api${path}`).set('Authorization', token);
const post = (token, path, body) => request(app).post(`/api${path}`).set('Authorization', token).send(body);
const startSession = (token) => post(token, '/journal-sessions/start');

describe('emotion scoring', () => {
  it('scores positive +1, negative -1, neutral 0', () => {
    expect(scoring.scoreLabel('joy')).toBe(1);
    expect(scoring.scoreLabel('nervousness')).toBe(-1);
    expect(scoring.scoreLabel('surprise')).toBe(0);
    expect(scoring.scoreLabel('realization')).toBe(0);
    expect(scoring.scoreLabel('something-else')).toBe(0);
  });

  it('scores an entry on its fine-grained emotions, or on the user correction', () => {
    const detected = { primary_state: 'fear', fine_grained_emotions: [{ label: 'fear' }, { label: 'pride' }, { label: 'nervousness' }] };
    expect(scoring.scoreEntry(detected)).toMatchObject({ score: -1, positive: 1, negative: 2, neutral: 0 });
    expect(scoring.scoreEntry({ ...detected, corrected_emotion: 'Joy' }).score).toBe(1);
    expect(scoring.scoreEntry({ primary_state: 'sadness' }).score).toBe(-1);
  });

  it('builds the 60/40 session arc', () => {
    expect(scoring.arcType([['sadness'], ['fear'], ['anger'], ['joy'], ['relief']])).toBe('Negative → Positive');
    expect(scoring.arcType([['joy']])).toBe('Neutral → Positive');
  });
});

describe('LLM output handling', () => {
  it('parses JSON wrapped in fences or text', () => {
    expect(llm.parseJsonObject('```json\n{"summary":"a b c d e f","themes":["x"]}\n```').themes).toEqual(['x']);
    expect(() => llm.parseJsonObject('no json here')).toThrow();
  });

  it('rejects empty summaries and cleans reflections', () => {
    expect(() => llm.cleanSummary({ summary: 'hi' })).toThrow();
    expect(llm.cleanSummary({ summary: 'The writer is anxious about exams.', themes: ['Exams', 'Sleep', 'x', 'work', 'family', 'money'] }).themes).toEqual(['exams', 'sleep', 'work', 'family']);
    expect(llm.cleanMessage('SoulScribe: "It sounds like a hard day. What helped?"')).toBe('It sounds like a hard day. What helped?');
  });

  it('the template reflection names the emotions and points to help on crisis', () => {
    const labels = [{ label: 'sadness', polarity: 'negative' }];
    expect(llm.templateReflection({ labels, themes: ['work'], related: [], crisis: false })).toMatch(/sadness/);
    expect(llm.templateReflection({ labels, themes: [], related: [], crisis: true })).toMatch(/crisis line/);
  });

  it('the reflection prompt carries emotions, themes, related entries and the thread', () => {
    const p = llm.reflectPrompt({
      text: 'Exam tomorrow', labels: [{ label: 'fear', polarity: 'negative' }], summary: 'Worried about an exam.', themes: ['exams'],
      related: [{ date_label: '3 Nov 2026', summary: 'Earlier exam stress.', emotions: ['nervousness'] }],
      history: [{ text: 'first entry', reply: 'first reply' }], crisis: false
    });
    expect(p).toMatch(/fear \(negative\)/);
    expect(p).toMatch(/Themes: exams/);
    expect(p).toMatch(/3 Nov 2026: Earlier exam stress/);
    expect(p).toMatch(/Writer: first entry[\s\S]*SoulScribe: first reply/);
  });
});

describe('journal pipeline, sessions and threads', () => {
  beforeEach(() => mockDb.reset());

  it('saves each entry with session, thread, score, summary and reflection', async () => {
    const start = await startSession(ME);
    expect(start.status).toBe(201);
    const e = await write(ME, 'I feel so sad and lonely tonight.');
    expect(e.session_id).toBe(start.body.data.id);
    expect(e.thread_id).toBeTruthy();
    expect(e.emotion_score).toMatchObject({ score: -1, negative: 1 });
    expect(e.summary.text.length).toBeGreaterThan(5);
    expect(e.soul_reflection.message).toMatch(/\?/);
    expect(e.soul_reflection.source).toBe('template');
  });

  it('opens a session on the first entry when none is open, and logout closes it', async () => {
    const e = await write(ME, 'A good walk today.');
    expect(e.session_id).toBeTruthy();
    expect((await get(ME, '/journal-sessions/current')).body.data.id).toBe(e.session_id);
    await post(ME, '/users/me/logout'); // also revokes the token
    const doc = await mockDb.collection('journal_sessions').doc(e.session_id).get();
    expect(doc.data()).toMatchObject({ status: 'closed', end_reason: 'logout' });
  });

  it('a new login closes a session left open and numbers sessions in order', async () => {
    const s1 = (await startSession(ME)).body.data;
    const s2 = (await startSession(ME)).body.data;
    expect([s1.user_session_number, s2.user_session_number]).toEqual([1, 2]);
    expect((await get(ME, '/journal-sessions/current')).body.data.id).toBe(s2.id);
  });

  it('continues a thread, and starts a new one when the thread is from another session', async () => {
    await startSession(ME);
    const a = await write(ME, 'Stressful deadline today.');
    const b = await write(ME, 'Still thinking about it.', { thread_id: a.thread_id });
    expect(b.thread_id).toBe(a.thread_id);

    await startSession(ME); // signed in again
    const c = await write(ME, 'Following up on that.', { thread_id: a.thread_id });
    expect(c.thread_id).not.toBe(a.thread_id);
  });

  it('rejects another user\'s thread and invalid thread ids', async () => {
    const mine = await write(ME, 'Quiet day.');
    const res = await post(OTHER, '/journal-entries', { content: 'Hello', thread_id: mine.thread_id });
    expect(res.status).toBe(404);
    expect((await post(ME, '/journal-entries', { content: 'Hello', thread_id: 'bad/id' })).status).toBe(400);
    expect((await get(OTHER, `/threads/${mine.thread_id}`)).status).toBe(404);
  });

  it('threads timeline groups entries by session and thread with net scores', async () => {
    await startSession(ME);
    const a = await write(ME, 'Sad and lonely.');
    await write(ME, 'Still sad.', { thread_id: a.thread_id });
    await write(ME, 'Happy walk later.');
    const t = (await get(ME, '/threads')).body.data;
    expect(t).toHaveLength(1);
    expect(t[0].threads).toHaveLength(2);
    expect(t[0].net_score).toBe(-1);
    const first = t[0].threads.find((x) => x.id === a.thread_id);
    expect(first.turns).toHaveLength(2);
    expect(first.turns[0].reflection).toBeTruthy();
  });

  it('is for patients only', async () => {
    expect((await get(DOCTOR, '/threads')).status).toBe(403);
    expect((await get(DOCTOR, '/wellbeing/arc')).status).toBe(403);
    expect((await request(app).get('/api/wellbeing/arc')).status).toBe(401);
  });
});

describe('RAG over past summaries', () => {
  const originalAdapter = modelService.adapter;
  const topicVector = (text) => {
    const t = text.toLowerCase();
    const v = [/exam|test|study/.test(t) ? 1 : 0, /walk|sister|family/.test(t) ? 1 : 0, /money|rent/.test(t) ? 1 : 0, 0.05];
    const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
    return v.map((x) => x / n);
  };

  beforeEach(() => {
    mockDb.reset();
    const fallback = modelService.fallback;
    modelService.adapter = {
      analyzeEmotions: (...a) => fallback.analyzeEmotions(...a),
      analyzeIntent: (...a) => fallback.analyzeIntent(...a),
      analyzeSafety: (...a) => fallback.analyzeSafety(...a),
      generateReflection: (...a) => fallback.generateReflection(...a),
      extractMemories: (...a) => fallback.extractMemories(...a),
      embedTexts: async (texts) => ({ model: 'fake', dim: 4, embeddings: texts.map(topicVector) }),
      summarizeEntry: async (content) => ({ summary: `Summary: ${content}`, themes: ['theme'] }),
      companionReflection: async (p) => ({ message: `Reflecting on ${p.emotions.map((e) => e.label).join(', ')} with ${p.related.length} related. How does that feel?` })
    };
  });
  afterAll(() => { modelService.adapter = originalAdapter; });

  it('retrieves similar past entries (not unrelated ones, not other users\') and passes them to the reflection', async () => {
    const exam1 = await write(ME, 'Anxious about my chemistry exam on Friday.');
    await write(ME, 'Lovely walk with my sister.');
    await write(OTHER, 'My exam went badly.');
    const exam2 = await write(ME, 'Another exam tomorrow and I am anxious again.');

    const related = exam2.soul_reflection.related;
    expect(related.map((r) => r.entry_id)).toEqual([exam1.id]);
    expect(related[0].summary).toMatch(/chemistry exam/);
    expect(exam2.soul_reflection.source).toBe('local_llm');
    expect(exam2.soul_reflection.message).toMatch(/with 1 related/);
    expect(exam2.summary.source).toBe('local_llm');
  });

  it('does not retrieve entries of the same thread (they are the conversation history)', async () => {
    const a = await write(ME, 'Exam stress again.');
    const b = await write(ME, 'More exam worries.', { thread_id: a.thread_id });
    expect(b.soul_reflection.related).toEqual([]);
  });

  it('removes the summary embedding when an entry is deleted', async () => {
    const a = await write(ME, 'Exam stress again.');
    expect((await mockDb.collection('journal_summary_embeddings').doc(a.id).get()).exists).toBe(true);
    await request(app).delete(`/api/journal-entries/${a.id}`).set('Authorization', ME);
    expect((await mockDb.collection('journal_summary_embeddings').doc(a.id).get()).exists).toBe(false);
  });
});

describe('emotional arc and red zone', () => {
  let alertSpy;
  let mailSpy;
  beforeEach(() => {
    mockDb.reset();
    alertSpy = jest.spyOn(safetyService, 'raiseAlert').mockResolvedValue([{ id: 'alert1' }]);
    mailSpy = jest.spyOn(mailService, 'send').mockResolvedValue({ sent: true });
  });
  afterEach(() => jest.restoreAllMocks());

  const sessions = async (texts) => {
    for (const t of texts) {
      await startSession(ME);
      await write(ME, t);
    }
  };
  const status = async () => (await get(ME, '/wellbeing/status')).body.data;
  // Moves every check-in offer one more day into the past (newest offer = 25 h ago, the next 50 h, ...)
  const backdateOffers = async () => {
    const logs = await require('../src/repositories/redZoneRepository').listForUser('user_soul_me');
    for (const [i, l] of logs.entries()) {
      const t = Date.now() - 25 * 3600 * 1000 * (1 + i);
      await mockDb.collection('red_zone_logs').doc(l.id).update({ offered_at: { seconds: Math.floor(t / 1000), nanoseconds: 0 } });
    }
  };
  const checkIn = (body) => post(ME, '/wellbeing/check-in', body);

  it('needs at least 5 sessions before judging', async () => {
    await sessions(['sad', 'sad', 'sad', 'sad']);
    expect((await status()).status).toBe('insufficient_data');
  });

  it('stable below 60% negative sessions, red zone at 60% or more', async () => {
    await sessions(['sad', 'sad', 'happy', 'happy', 'happy']);
    expect((await status()).status).toBe('stable');
    await sessions(['sad', 'sad']); // 4 of 7 = 57%
    expect((await status()).status).toBe('stable');
    await sessions(['sad']); // 5 of 8 = 62.5%
    const s = await status();
    expect(s).toMatchObject({ status: 'red_zone', show_checkin: true, negative_sessions: 5, sessions_considered: 8 });
  });

  it('arc: per-session net scores, arc type and balance counts', async () => {
    await startSession(ME);
    await write(ME, 'I feel sad.');
    await write(ME, 'Still sad.');
    await write(ME, 'A happy walk helped.');
    await write(ME, 'Good day overall.');
    await write(ME, 'Happy again.');
    const arc = (await get(ME, '/wellbeing/arc')).body.data;
    expect(arc.sessions).toHaveLength(1);
    expect(arc.sessions[0]).toMatchObject({ net_score: 1, negative: 2, positive: 3, arc_type: 'Negative → Positive', session_number: 1 });
    expect(arc.sessions[0].entries.map((e) => e.score)).toEqual([-1, -1, 1, 1, 1]);
  });

  it('one check-in a day; three skipped check-ins escalate to the care team and consenting contacts, then cool-off', async () => {
    await sessions(['sad', 'sad', 'sad', 'sad', 'sad']);
    await request(app).put('/api/wellbeing/support-plan').set('Authorization', ME).send({
      contacts: [
        { name: 'Neha', email: 'neha@example.com', ok_to_notify: true },
        { name: 'Ravi', email: 'ravi@example.com', ok_to_notify: false }
      ],
      coping_activities: ['Walk']
    }).expect(200);

    const first = await checkIn({ choice: 'ignore' });
    expect(first.body.data).toMatchObject({ logged: true, escalated: false, ignored_streak: 1 });
    expect((await checkIn({ choice: 'ignore' })).body.data.logged).toBe(false); // once a day
    expect((await status()).show_checkin).toBe(false);

    // Simulate the next days by back-dating the logs
    const backdate = backdateOffers;
    await backdate();
    expect((await checkIn({ choice: 'ignore' })).body.data.ignored_streak).toBe(2);
    await backdate();
    const third = await checkIn({ choice: 'ignore' });
    expect(third.body.data.escalated).toBe(true);
    expect(alertSpy).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ severity: 'high', alertType: 'red_zone_escalation' }));
    expect(mailSpy).toHaveBeenCalledTimes(1);
    expect(mailSpy.mock.calls[0][0].to).toBe('neha@example.com');
    expect(JSON.stringify(mailSpy.mock.calls[0][0])).not.toMatch(/sad/); // no journal text
    expect((await status()).status).toBe('cool_off');
  });

  it('a check-in left unanswered for a day counts as ignored; three such days escalate without the user opening the app', async () => {
    const wellbeingService = require('../src/services/wellbeingService');
    await sessions(['sad', 'sad', 'sad', 'sad', 'sad']);
    await request(app).put('/api/wellbeing/support-plan').set('Authorization', ME)
      .send({ contacts: [{ name: 'Neha', email: 'neha@example.com', ok_to_notify: true }] }).expect(200);
    expect((await status()).show_checkin).toBe(true); // day 1 check-in offered, never answered

    for (let day = 1; day <= 3; day += 1) {
      await backdateOffers();
      await wellbeingService.sweepMissedCheckIns(); // hourly job
    }
    expect(mailSpy).toHaveBeenCalledTimes(1);
    expect(alertSpy).toHaveBeenCalledTimes(1);
    const logs = (await mockDb.collection('red_zone_logs').get()).docs.map((d) => d.data());
    expect(logs.filter((l) => l.state === 'missed')).toHaveLength(3);
    expect(logs.filter((l) => l.state === 'pending')).toHaveLength(0);
    expect((await status()).status).toBe('cool_off');
  });

  it('a missed day and a "not right now" both count towards the three', async () => {
    await sessions(['sad', 'sad', 'sad', 'sad', 'sad']);
    await status(); // day 1 offered, missed
    await backdateOffers();
    expect((await status()).ignored_streak).toBe(1); // settled as missed, day 2 offered
    expect((await checkIn({ choice: 'ignore' })).body.data.ignored_streak).toBe(2);
  });

  it('leaving the red zone cancels an open check-in, which then never counts as missed', async () => {
    await sessions(['sad', 'sad', 'sad', 'sad', 'sad']);
    expect((await status()).show_checkin).toBe(true);
    await sessions(['happy', 'happy', 'happy', 'happy']); // 5 of 9 negative = 56%
    expect((await status()).status).toBe('stable');
    const logs = (await mockDb.collection('red_zone_logs').get()).docs.map((d) => d.data());
    expect(logs[0].state).toBe('cancelled');
  });

  it('contacting someone or trying an activity resets the skipped streak', async () => {
    await sessions(['sad', 'sad', 'sad', 'sad', 'sad']);
    const plan = await request(app).put('/api/wellbeing/support-plan').set('Authorization', ME)
      .send({ contacts: [{ name: 'Neha', email: 'neha@example.com' }], coping_activities: ['Walk'] });
    const contactId = plan.body.data.contacts[0].id;
    expect((await checkIn({ choice: 'contact', contact_id: 'nope' })).status).toBe(400);
    const r = await checkIn({ choice: 'contact', contact_id: contactId });
    expect(r.body.data).toMatchObject({ logged: true, ignored_streak: 0 });
  });

  it('the trusted contact from registration is offered in the check-in and emailed on escalation', async () => {
    await request(app).get('/api/users/me').set('Authorization', ME);
    await request(app).put('/api/users/me/onboarding').set('Authorization', ME).send({
      basic_info: { full_name: 'Asha Verma', phone: '+91 98765 43210' },
      emergency_contact: { name: 'Neha', relation: 'Sister', phone: '+91 98765 12345', email: 'neha@example.com' },
      wellness_answers: {},
      safety_answers: { crisis_thoughts: 'none' },
      privacy_consent: true
    }).expect(200);
    await sessions(['sad', 'sad', 'sad', 'sad', 'sad']);
    const s = await status();
    expect(s.support_contacts[0]).toMatchObject({ id: 'registration', name: 'Neha', email: 'neha@example.com', source: 'registration' });

    const backdate = backdateOffers;
    for (let day = 0; day < 3; day += 1) {
      if (day) await backdate();
      await checkIn({ choice: 'ignore' });
    }
    expect(mailSpy).toHaveBeenCalledTimes(1);
    expect(mailSpy.mock.calls[0][0].to).toBe('neha@example.com');
    expect(mailSpy.mock.calls[0][0].subject).toMatch(/Asha Verma/);
  });

  it('suggests coping activities that helped before, learned from the journal', async () => {
    await startSession(ME);
    await write(ME, 'A long walk today, felt good afterwards.'); // walking, positive entry
    await write(ME, 'Sad and lonely again.');
    await write(ME, 'Tried deep breathing but still sad and lonely.'); // breathing, negative, next entry not better
    await write(ME, 'Sad again tonight.');
    const plan = (await get(ME, '/wellbeing/support-plan')).body.data;
    expect(plan.helpful_activities.map((a) => a.label)).toEqual(['Walking']);
    expect(plan.helpful_activities[0]).toMatchObject({ times: 1, helped: 1 });
  });

  it('a new registration contact email can be added from the support plan', async () => {
    await request(app).get('/api/users/me').set('Authorization', ME);
    await request(app).put('/api/users/me/onboarding').set('Authorization', ME).send({
      basic_info: { full_name: 'Asha', phone: '+91 98765 43210' },
      emergency_contact: { name: 'Neha', relation: 'Sister', phone: '+91 98765 12345' },
      wellness_answers: {}, safety_answers: { crisis_thoughts: 'none' }, privacy_consent: true
    }).expect(200);
    expect((await get(ME, '/wellbeing/support-plan')).body.data.registration_contact.email).toBeNull();
    const saved = await request(app).put('/api/wellbeing/support-plan').set('Authorization', ME)
      .send({ registration_contact: { name: 'Neha', relationship: 'Sister', phone: '+91 98765 12345', email: 'neha@example.com' } });
    expect(saved.status).toBe(200);
    expect(saved.body.data.registration_contact).toMatchObject({ email: 'neha@example.com', relationship: 'Sister' });
  });

  it('validates the support plan', async () => {
    const bad = await request(app).put('/api/wellbeing/support-plan').set('Authorization', ME)
      .send({ contacts: [{ name: 'X', email: 'not-an-email' }] });
    expect(bad.status).toBe(400);
  });
});
