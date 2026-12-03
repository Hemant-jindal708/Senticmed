/**
 * AI Companion while the RAG chatbot is offline:
 *  - an unreachable RAG fails fast (TCP check) and is skipped for a while afterwards
 *  - POST /api/companion/chat/local answers with the local LLM (history, safety flag, PII scrubbed)
 */
const net = require('net');
const request = require('supertest');
const { mockDb, mockAuth } = require('./mocks/firebaseAdminMock');

jest.mock('../src/config/firebase/admin', () => ({ firebaseApp: {}, auth: mockAuth, db: mockDb }));
jest.mock('../src/config/firebase/firestore', () => require('./mocks/firestoreModuleMock'));

const app = require('../src/app');
const config = require('../src/config/env');
const ragChatService = require('../src/services/ragChatService');
const modelService = require('../src/services/modelService');

const token = 'Bearer valid_user_token';
const validEmotions = { primary_state: 'nervousness', confidence: 0.8, sentiment_score: -0.6, all_28_states: { nervousness: 0.8 } };

describe('RAG chatbot reachability', () => {
  const saved = { ...config.rag };
  afterEach(() => {
    Object.assign(config.rag, saved);
    ragChatService._resetReachability();
  });

  it('fails fast when nothing listens on the RAG address, then skips it without retrying', async () => {
    // A port that was just free: connection refused immediately
    const probe = net.createServer();
    await new Promise((r) => probe.listen(0, '127.0.0.1', r));
    const { port } = probe.address();
    await new Promise((r) => probe.close(r));
    Object.assign(config.rag, { baseUrl: `http://127.0.0.1:${port}`, connectTimeoutMs: 1000, retryAfterMs: 60000 });

    const t = Date.now();
    await expect(ragChatService.openStream('u1', { chatId: 'c', query: 'hi', history: [] })).rejects.toMatchObject({
      name: 'RagUnavailableError'
    });
    expect(Date.now() - t).toBeLessThan(1500);

    const spy = jest.spyOn(net, 'connect');
    await expect(ragChatService.openStream('u1', { chatId: 'c', query: 'hi', history: [] })).rejects.toThrow(/recently offline/);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('gives up after the connect timeout when the host does not answer', async () => {
    Object.assign(config.rag, { baseUrl: 'http://10.255.255.1:8000', connectTimeoutMs: 300, retryAfterMs: 60000 });
    const t = Date.now();
    await expect(ragChatService.openStream('u1', { chatId: 'c', query: 'hi', history: [] })).rejects.toMatchObject({
      name: 'RagUnavailableError'
    });
    expect(Date.now() - t).toBeLessThan(2000);
  });
});

describe('POST /api/companion/chat/local', () => {
  const realAdapter = modelService.adapter;
  afterEach(() => {
    modelService.adapter = realAdapter;
  });

  it('returns 503 when there is no local LLM (built-in rules only)', async () => {
    const res = await request(app).post('/api/companion/chat/local').set('Authorization', token).send({ query: 'Any tips to sleep better?' });
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('LOCAL_COMPANION_UNAVAILABLE');
  });

  it('answers with the local LLM, passing scrubbed text, chat history and the safety flag', async () => {
    let sent;
    modelService.adapter = {
      healthCheck: async () => ({ status: 'healthy' }),
      analyzeEmotions: async () => validEmotions,
      companionChat: async (payload) => {
        sent = payload;
        return { message: 'Try keeping the same bedtime each night.', provenance: { model: 'qwen-test' } };
      }
    };

    const res = await request(app)
      .post('/api/companion/chat/local')
      .set('Authorization', token)
      .send({
        chatId: 'chat-1',
        query: 'Any tips to sleep better? Email me at someone@example.com',
        history: [
          { role: 'user', content: 'I have been sleeping badly' },
          { role: 'assistant', content: 'That sounds tiring.' }
        ]
      });

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ message: 'Try keeping the same bedtime each night.', source: 'local_llm', model: 'qwen-test' });
    expect(sent.message).not.toContain('someone@example.com');
    expect(sent.history).toEqual([
      { role: 'user', content: 'I have been sleeping badly' },
      { role: 'assistant', content: 'That sounds tiring.' }
    ]);
    expect(sent.crisis).toBe(false);
    expect(sent.emotions[0]).toMatchObject({ label: expect.any(String), polarity: expect.any(String) });
  });

  it('flags crisis language to the local LLM', async () => {
    let sent;
    modelService.adapter = {
      healthCheck: async () => ({ status: 'healthy' }),
      analyzeEmotions: async () => validEmotions,
      companionChat: async (payload) => {
        sent = payload;
        return { message: 'Please reach out to someone you trust right now.' };
      }
    };
    const res = await request(app).post('/api/companion/chat/local').set('Authorization', token).send({ query: 'I want to end my life' });
    expect(res.status).toBe(200);
    expect(sent.crisis).toBe(true);
  });

  it('rejects an empty message', async () => {
    const res = await request(app).post('/api/companion/chat/local').set('Authorization', token).send({ query: '  ' });
    expect(res.status).toBe(400);
  });
});
