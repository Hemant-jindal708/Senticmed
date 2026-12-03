const ragChatService = require('../services/ragChatService');
const companionChatService = require('../services/companionChatService');
const { success, error } = require('../utils/apiResponse');
const logger = require('../utils/logger');

/**
 * POST /api/companion/chat/stream  { chatId, query, history }
 * Streams the RAG answer as plain text chunks. Before the first chunk, failures are a normal JSON
 * error (code RAG_UNAVAILABLE) so the client can fall back; after it, the stream just ends.
 */
async function chatStream(req, res) {
  const abort = new AbortController();
  // The browser left (closed tab, new chat): stop the upstream generation too
  res.on('close', () => abort.abort());

  let upstream;
  try {
    upstream = await ragChatService.openStream(req.user.uid, req.body, { signal: abort.signal });
  } catch (err) {
    if (abort.signal.aborted && res.writableEnded) return;
    logger.warn('RAG chat unavailable', { error: err.message });
    return error(res, 'RAG_UNAVAILABLE', 'The companion chatbot is offline right now.', err.status || 502);
  }

  res.status(200);
  res.set({
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Accel-Buffering': 'no'
  });
  res.flushHeaders();

  upstream.on('data', (chunk) => res.write(chunk));
  upstream.on('end', () => res.end());
  upstream.on('error', (err) => {
    if (!abort.signal.aborted) logger.warn('RAG chat stream interrupted', { error: err.message });
    res.end();
  });
}

/**
 * POST /api/companion/chat/local  { chatId?, query, history }
 * Reply from the local LLM, for when the RAG chatbot is offline. 503 LOCAL_COMPANION_UNAVAILABLE
 * when the local LLM cannot answer either (the client then shows a reflection question).
 */
async function chatLocal(req, res, next) {
  try {
    const reply = await companionChatService.reply(req.user.uid, req.body);
    if (!reply) return error(res, 'LOCAL_COMPANION_UNAVAILABLE', 'The local companion model is not available right now.', 503);
    return success(res, reply);
  } catch (err) {
    next(err);
  }
}

module.exports = { chatStream, chatLocal };
