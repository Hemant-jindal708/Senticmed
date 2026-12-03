const express = require('express');
const companionController = require('../controllers/companionController');
const authenticate = require('../middleware/authenticate');
const validate = require('../middleware/validate');
const { analysisLimiter } = require('../middleware/rateLimiter');
const { chatStreamSchema, chatLocalSchema } = require('../schemas/companion.schema');

const router = express.Router();

router.use(authenticate);

router.post('/chat/stream', analysisLimiter, validate(chatStreamSchema, 'body'), companionController.chatStream);
// Local-LLM reply while the RAG chatbot is offline
router.post('/chat/local', analysisLimiter, validate(chatLocalSchema, 'body'), companionController.chatLocal);

module.exports = router;
