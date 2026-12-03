const { z } = require('zod');

// Long or numerous history items are accepted and trimmed by ragChatService (last 12, 4000 chars).
const chatStreamSchema = z
  .object({
    chatId: z.string().trim().min(1, 'chatId is required').max(128),
    query: z.string().trim().min(1, 'Write a message first').max(4000),
    history: z
      .array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().max(20000) }))
      .max(100)
      .default([])
  })
  .strict();

// Same body; chatId is optional because the local reply does not need the RAG's chat id
const chatLocalSchema = chatStreamSchema.extend({
  chatId: z.string().trim().min(1).max(128).optional()
});

module.exports = { chatStreamSchema, chatLocalSchema };
