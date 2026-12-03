const path = require('path');
const dotenv = require('dotenv');

// Load environment variables from .env if present
dotenv.config({ path: path.resolve(process.cwd(), '.env') });

const config = {
  env: process.env.NODE_ENV || 'development',
  port: parseInt(process.env.PORT || '5000', 10),
  // Comma-separated list of allowed browser origins (used outside development)
  corsOrigins: (process.env.CORS_ORIGIN || 'http://localhost:5173,http://localhost:5000')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean),
  firebase: {
    projectId: process.env.FIREBASE_PROJECT_ID || 'sentience-6f40e',
    clientEmail: process.env.FIREBASE_CLIENT_EMAIL || '',
    privateKey: process.env.FIREBASE_PRIVATE_KEY
      ? process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n')
      : '',
    serviceAccountPath: process.env.FIREBASE_SERVICE_ACCOUNT_PATH || '',
    serviceAccountKeyJson: process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '',
    databaseLocation: process.env.FIREBASE_DATABASE_LOCATION || 'asia-south1',
    storageBucket: process.env.FIREBASE_STORAGE_BUCKET || 'sentience-6f40e.firebasestorage.app',
    authDomain: process.env.FIREBASE_AUTH_DOMAIN || 'sentience-6f40e.firebaseapp.com',
    webApiKey: process.env.FIREBASE_WEB_API_KEY || ''
  },
  modelApi: {
    baseUrl: process.env.MODEL_API_BASE_URL || '',
    apiKey: process.env.MODEL_API_KEY || '',
    timeoutMs: parseInt(process.env.MODEL_API_TIMEOUT_MS || '15000', 10),
    // Voice analysis runs Whisper + WavLM (+ text model); first calls on CPU can take a while
    audioTimeoutMs: parseInt(process.env.MODEL_API_AUDIO_TIMEOUT_MS || '120000', 10),
    useMock: process.env.USE_MOCK_MODELS === 'true' || !process.env.MODEL_API_BASE_URL
  },
  // RAG chatbot (AI Companion). Can run on another machine, e.g. http://172.17.134.80:8000
  rag: {
    baseUrl: (process.env.RAG_API_BASE_URL || '').replace(/\/$/, ''),
    // Quick TCP check before each chat: an unreachable RAG fails in this time instead of ~10 s
    connectTimeoutMs: parseInt(process.env.RAG_CONNECT_TIMEOUT_MS || '2500', 10),
    // After a failed connection, skip the RAG (instant fallback) for this long before trying again
    retryAfterMs: parseInt(process.env.RAG_RETRY_AFTER_MS || '30000', 10),
    // Time allowed until the RAG sends its first chunk (retrieval + model warm-up)
    firstByteTimeoutMs: parseInt(process.env.RAG_FIRST_BYTE_TIMEOUT_MS || '60000', 10),
    // Upper bound for a whole streamed answer
    totalTimeoutMs: parseInt(process.env.RAG_TOTAL_TIMEOUT_MS || '180000', 10)
  },
  // Journal summaries + reflective messages (SoulScribe pipeline). Gemini is fast (about 1-3 s);
  // without a key, or when it fails, the local LLM in the model service is used instead.
  gemini: {
    apiKey: process.env.GEMINI_API_KEY || '',
    model: process.env.GEMINI_MODEL || 'gemini-3.6-flash',
    fallbackModel: process.env.GEMINI_FALLBACK_MODEL || 'gemini-3.5-flash-lite',
    summaryModel: process.env.GEMINI_SUMMARY_MODEL || 'gemini-3.5-flash-lite',
    timeoutMs: parseInt(process.env.GEMINI_TIMEOUT_MS || '12000', 10)
  },
  // Red-zone escalation emails to trusted contacts (Gmail SMTP with an app password).
  // Without credentials the email is logged, not sent; the care-team alert still goes out.
  mail: {
    gmailUser: process.env.GMAIL_USER || '',
    gmailAppPassword: (process.env.GMAIL_APP_PASSWORD || '').replace(/\s+/g, ''),
    fromName: process.env.MAIL_FROM_NAME || 'SentiMed Support'
  },
  security: {
    // 32 random bytes, base64. Encrypts OAuth refresh tokens at rest (AES-256-GCM).
    tokenEncryptionKey: process.env.TOKEN_ENCRYPTION_KEY || ''
  },
  // Where the browser is sent back after the Google OAuth callback
  frontendUrl: (process.env.FRONTEND_URL || 'http://localhost:5173').replace(/\/$/, ''),
  googleFit: {
    clientId: process.env.GOOGLE_FIT_CLIENT_ID || '',
    clientSecret: process.env.GOOGLE_FIT_CLIENT_SECRET || '',
    // Must exactly match an "Authorized redirect URI" of the OAuth client in Google Cloud
    redirectUri: process.env.GOOGLE_FIT_REDIRECT_URI || 'http://localhost:5000/api/google-fit/oauth/callback'
  },
  rateLimit: {
    windowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS || '900000', 10), // 15 mins
    maxRequests: parseInt(process.env.RATE_LIMIT_MAX || '1000', 10)
  }
};

module.exports = config;
