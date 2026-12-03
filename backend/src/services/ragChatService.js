/**
 * AI Companion chat through the RAG chatbot service (POST {RAG_API_BASE_URL}/api/v1/chat/stream).
 *
 * The RAG request is { user_id, chat_id, query, history }:
 *   - user_id comes from the verified Firebase token, never from the browser, so a user can only
 *     ever chat over their own journal.
 *   - history is the recent turns of this chat (oldest first, without the current query), cleaned
 *     to what the RAG accepts: roles user/assistant, 1..4000 chars each, at most 12 messages.
 * Query and history are PII-scrubbed before they leave this machine. Nothing is stored here.
 */
const net = require('net');
const { Readable } = require('stream');
const config = require('../config/env');
const { scrubPII } = require('./journalService');

const MAX_HISTORY = 12;
const MAX_CONTENT = 4000;

class RagUnavailableError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.name = 'RagUnavailableError';
    this.status = status;
  }
}

function cleanHistory(history) {
  return (Array.isArray(history) ? history : [])
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    .map((m) => ({ role: m.role, content: scrubPII(m.content.trim()).slice(0, MAX_CONTENT) }))
    .filter((m) => m.content.length > 0)
    .slice(-MAX_HISTORY);
}

function buildRequest(userId, { chatId, query, history }) {
  return {
    user_id: userId,
    chat_id: String(chatId).trim(),
    query: scrubPII(String(query).trim()),
    history: cleanHistory(history)
  };
}

const isConfigured = () => Boolean(config.rag.baseUrl);

// The RAG usually runs on another laptop. When that machine is off or its address changed, a
// fetch only fails after the OS connect timeout (~10 s), and every chat message would wait that
// long before the local fallback. A short TCP check fails fast, and a failure is remembered for
// config.rag.retryAfterMs so the next messages fall back at once.
let unreachableUntil = 0;

function canConnect(baseUrl, timeoutMs) {
  return new Promise((resolve) => {
    let url;
    try {
      url = new URL(baseUrl);
    } catch {
      resolve(false);
      return;
    }
    const port = Number(url.port) || (url.protocol === 'https:' ? 443 : 80);
    const socket = net.connect({ host: url.hostname, port });
    const done = (ok) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

async function ensureReachable() {
  if (Date.now() < unreachableUntil) throw new RagUnavailableError('Cannot reach the RAG chatbot (recently offline).', 503);
  if (!(await canConnect(config.rag.baseUrl, config.rag.connectTimeoutMs))) {
    unreachableUntil = Date.now() + config.rag.retryAfterMs;
    throw new RagUnavailableError('Cannot reach the RAG chatbot.', 503);
  }
}

/**
 * Opens the RAG stream. Resolves to a Node Readable of the answer text once the RAG has accepted
 * the request (HTTP 200), or throws RagUnavailableError. `signal` aborts the upstream call.
 */
async function openStream(userId, input, { signal } = {}) {
  if (!isConfigured()) throw new RagUnavailableError('The RAG chatbot is not configured (RAG_API_BASE_URL).', 503);
  await ensureReachable();

  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  const firstByte = setTimeout(abort, config.rag.firstByteTimeoutMs);
  const total = setTimeout(abort, config.rag.totalTimeoutMs);
  const cleanup = () => {
    clearTimeout(firstByte);
    clearTimeout(total);
    signal?.removeEventListener('abort', abort);
  };

  let response;
  try {
    response = await fetch(`${config.rag.baseUrl}/api/v1/chat/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/plain, application/json' },
      body: JSON.stringify(buildRequest(userId, input)),
      signal: controller.signal
    });
  } catch (err) {
    cleanup();
    if (err.name !== 'AbortError') unreachableUntil = Date.now() + config.rag.retryAfterMs;
    throw new RagUnavailableError(err.name === 'AbortError' ? 'The RAG chatbot took too long to respond.' : 'Cannot reach the RAG chatbot.');
  }
  clearTimeout(firstByte);

  if (!response.ok || !response.body) {
    cleanup();
    let detail = '';
    try {
      detail = (await response.text()).slice(0, 300);
    } catch { /* ignore */ }
    throw new RagUnavailableError(`The RAG chatbot returned HTTP ${response.status}${detail ? `: ${detail}` : ''}`);
  }

  const stream = Readable.fromWeb(response.body);
  stream.once('close', cleanup);
  stream.once('error', cleanup);
  return stream;
}

module.exports = {
  openStream,
  isConfigured,
  buildRequest,
  cleanHistory,
  RagUnavailableError,
  MAX_HISTORY,
  _resetReachability: () => { unreachableUntil = 0; }
};
