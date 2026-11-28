/**
 * "Chat with your past": POST /api/journal-entries/ask
 * Keyword mode (no model service), semantic mode + LLM answer (fake model adapter),
 * ownership, time windows, crisis support, and embedding cleanup.
 */
const request = require('supertest');
const { mockDb, mockAuth } = require('./mocks/firebaseAdminMock');

jest.mock('../src/config/firebase/admin', () => ({ firebaseApp: {}, auth: mockAuth, db: mockDb }));
jest.mock('../src/config/firebase/firestore', () => require('./mocks/firestoreModuleMock'));

const app = require('../src/app');
const modelService = require('../src/services/modelService');
const { _internals } = require('../src/services/pastService');

const ME = 'Bearer token_user_past_me';
const OTHER = 'Bearer token_user_past_other';
const flush = () => new Promise((r) => setImmediate(r));

async function write(token, content, extra = {}) {
  const res = await request(app).post('/api/journal-entries').set('Authorization', token).send({ content, ...extra });
  expect(res.status).toBe(201);
  return res.body.data;
}
const ask = (token, question) => request(app).post('/api/journal-entries/ask').set('Authorization', token).send({ question });

/* Deterministic stand-in for the embedding model: hashed bag of words, unit length. */
const DIM = 64;
function fakeVector(text) {
  const v = new Array(DIM).fill(0);
  for (const w of _internals.tokens(text)) {
    const stem = w.slice(0, 5);
    let h = 0;
    for (const c of stem) h = (h * 31 + c.charCodeAt(0)) % DIM;
    v[h] += 1;
  }
  const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / n);
}

describe('Chat with your past', () => {
  const originalAdapter = modelService.adapter;

  beforeEach(() => {
    mockDb.reset();
    modelService.adapter = originalAdapter;
  });
  afterAll(() => {
    modelService.adapter = originalAdapter;
  });

  it('validates the question', async () => {
    expect((await ask(ME, '')).status).toBe(400);
    expect((await ask(ME, 'x'.repeat(501))).status).toBe(400);
    const extra = await request(app).post('/api/journal-entries/ask').set('Authorization', ME).send({ question: 'hello there', user_id: 'x' });
    expect(extra.status).toBe(400);
    expect((await request(app).post('/api/journal-entries/ask').send({ question: 'hello there' })).status).toBe(401);
  });

  it('says so when there are no entries yet', async () => {
    const res = await ask(ME, 'When was I happy?');
    expect(res.status).toBe(200);
    expect(res.body.data.sources).toEqual([]);
    expect(res.body.data.search_mode).toBe('none');
    expect(res.body.data.answer).toMatch(/not written any journal entries/i);
  });

  it('keyword mode: finds matching entries of the caller only, best first', async () => {
    await write(ME, 'Long hike in the hills with friends, felt wonderful and free.');
    await write(ME, 'Chemistry exam tomorrow and I cannot stop worrying about failing the exam.');
    await write(ME, 'Quiet day at home, made pasta.');
    await write(OTHER, 'My exam went badly and I am worried about the exam results.');

    const res = await ask(ME, 'What did I write about my exams?');
    expect(res.status).toBe(200);
    const d = res.body.data;
    expect(d.search_mode).toBe('keyword');
    expect(d.answer_source).toBe('summary');
    expect(d.entries_searched).toBe(3);
    expect(d.sources[0].excerpt).toMatch(/Chemistry exam/);
    expect(d.sources.every((s) => !/went badly/.test(s.excerpt))).toBe(true);
  });

  it('keyword mode: a feeling word matches entries tagged with that emotion', async () => {
    await write(ME, 'I am so happy and grateful, best day in a long while!');
    await write(ME, 'Paid the electricity bill and cleaned the kitchen.');
    const res = await ask(ME, 'When did I feel happy?');
    expect(res.body.data.sources.length).toBeGreaterThan(0);
    expect(res.body.data.sources[0].excerpt).toMatch(/happy and grateful/);
  });

  it('reports when nothing matches', async () => {
    await write(ME, 'Went grocery shopping.');
    const res = await ask(ME, 'Tell me about volcanoes');
    expect(res.body.data.sources).toEqual([]);
    expect(res.body.data.answer).toMatch(/couldn't find/i);
  });

  it('scrubs PII from the question and adds support text for crisis language', async () => {
    await write(ME, 'Rough week at work.');
    const res = await ask(ME, 'I want to die, email me at someone@example.com');
    expect(res.body.data.question).not.toMatch(/someone@example\.com/);
    expect(res.body.data.support).toMatch(/crisis line/i);
  });

  it('applies a time window named in the question', () => {
    const now = Date.parse('2026-11-28T12:00:00Z');
    expect(_internals.timeWindow('how was last week?', now)).toMatchObject({ from: '2026-11-21', to: '2026-11-28' });
    expect(_internals.timeWindow('what happened yesterday', now)).toMatchObject({ from: '2026-11-27', to: '2026-11-27' });
    expect(_internals.timeWindow('when was I calm', now)).toBeNull();
  });

  describe('with the model service (semantic search + LLM answer)', () => {
    let embedCalls;
    let askPayload;

    beforeEach(() => {
      embedCalls = 0;
      askPayload = null;
      modelService.adapter = {
        embedTexts: async (texts) => {
          embedCalls += 1;
          return { model: 'fake-mini', dim: DIM, embeddings: texts.map(fakeVector) };
        },
        answerFromPast: async (question, entries) => {
          askPayload = { question, entries };
          return { answer: `You wrote about this on ${entries[0].date} [1].`, cited_entry_ids: [entries[0].id] };
        },
        // journal analysis calls: invalid -> built-in fallback, which is fine here
        analyzeEmotions: async () => ({}),
        analyzeIntent: async () => ({}),
        analyzeSafety: async () => ({}),
        generateReflection: async () => ({}),
        extractMemories: async () => []
      };
    });

    it('embeds entries once, ranks semantically and returns a cited LLM answer', async () => {
      const hike = await write(ME, 'Long hike in the mountains with friends, the views made me feel alive.');
      await write(ME, 'Spreadsheet deadlines at the office all afternoon.');
      await flush();
      expect(Object.keys(mockDb.store.journal_embeddings || {})).toHaveLength(2);

      const res = await ask(ME, 'When did I go hiking in the mountains?');
      expect(res.status).toBe(200);
      const d = res.body.data;
      expect(d.search_mode).toBe('semantic');
      expect(d.answer_source).toBe('llm');
      expect(d.sources[0].id).toBe(hike.id);
      expect(d.sources[0].cited).toBe(true);
      expect(askPayload.entries[0].text).toMatch(/hike/);
      // only the question needed embedding: entries were indexed when written
      const before = embedCalls;
      await ask(ME, 'mountains');
      expect(embedCalls - before).toBe(1);
    });

    it('backfills entries that have no embedding yet, and re-embeds edited ones', async () => {
      modelService.adapter.embedTexts = async () => null; // service down while writing
      const e = await write(ME, 'Played guitar by the lake.');
      await flush();
      expect(mockDb.store.journal_embeddings).toBeUndefined();

      modelService.adapter.embedTexts = async (texts) => ({ model: 'fake-mini', dim: DIM, embeddings: texts.map(fakeVector) });
      const res = await ask(ME, 'guitar lake');
      expect(res.body.data.search_mode).toBe('semantic');
      expect(mockDb.store.journal_embeddings[e.id]).toBeDefined();

      const oldHash = mockDb.store.journal_embeddings[e.id].content_hash;
      await request(app).patch(`/api/journal-entries/${e.id}`).set('Authorization', ME).send({ content: 'Played piano at home.' });
      await flush();
      expect(mockDb.store.journal_embeddings[e.id].content_hash).not.toBe(oldHash);
    });

    it('falls back to a plain summary when the LLM is unavailable', async () => {
      modelService.adapter.answerFromPast = async () => {
        throw new Error('503');
      };
      await write(ME, 'Long hike in the mountains with friends.');
      await flush();
      const res = await ask(ME, 'hiking in the mountains');
      expect(res.body.data.answer_source).toBe('summary');
      expect(res.body.data.answer).toMatch(/I found 1 entry/);
    });

    it('deleting an entry removes its embedding', async () => {
      const e = await write(ME, 'A walk on the beach at sunset.');
      await flush();
      expect(mockDb.store.journal_embeddings[e.id]).toBeDefined();
      await request(app).delete(`/api/journal-entries/${e.id}`).set('Authorization', ME);
      expect(mockDb.store.journal_embeddings[e.id]).toBeUndefined();
    });
  });
});
