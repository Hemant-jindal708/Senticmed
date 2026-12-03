# SentiMed / Sentience — Capstone

AI-assisted emotional well-being platform with patient, doctor and admin portals.

```
React + Vite (frontend/)
  │  Firebase Authentication in the browser (email/password, Google)
  │  every request: Authorization: Bearer <Firebase ID token>
  ▼
Express API (backend/)  ── verifies the token, reads the role from the custom claim,
  │                        enforces ownership + patient consent, validates input (Zod),
  │                        scrubs PII and runs the safety/emotion model adapter
  ▼
Cloud Firestore (project sentience-6f40e) via the Firebase Admin SDK
```

Browsers never read or write Firestore directly (`backend/firestore.rules` denies all client
access). The Python FastAPI skeleton in `app/` is kept for future AI/NLP work and is not used
at runtime; the Express backend can call such a service through `MODEL_API_BASE_URL`.

| Folder | Contents |
|---|---|
| `frontend/` | React 19 + Vite app. Live mode (Firebase + API) or offline Sandbox demo |
| `backend/` | Express API, Firestore repositories, security rules, index definitions, operational scripts, Jest tests |
| `e2e/` | End-to-end tests (Firebase emulators + real backend + Chrome). Never touches the live project |
| `app/` | Python FastAPI skeleton (unused) |
| `research/`, `reports/` | Capstone documents |

## Fresh clone: what you get and what you need

Some things are deliberately **not in git**, so a clone runs in one of three modes:

| Mode | What works | You need |
|---|---|---|
| **Sandbox** (no setup) | The whole patient UI offline with demo data (journal, insights, Chat with your past by keyword). No backend, no real AI | Node.js 22+. Leave `VITE_FIREBASE_API_KEY` empty: `cd frontend && npm ci && npm run dev` |
| **Live, built-in rules** | Real accounts, the patient, doctor and admin portals, Firestore, consent, safety alerts. Emotions come from built-in rules | Node.js 22+, plus the two **private config files** below |
| **Live + AI models** | Everything, incl. SoulScribe text emotion, voice journal (Whisper + WavLM), local LLM, semantic search | The above, plus Python 3.12, ffmpeg, the model service venv and the **model weights** (GPU with ≥ 8 GB recommended; CPU works but is slow) |

**Not in the repository (get them from the team, privately):**

| File | Where it goes | Why it is not in git |
|---|---|---|
| Firebase service-account key (`*-firebase-adminsdk-*.json`) | `backend/`, path set in `FIREBASE_SERVICE_ACCOUNT_PATH` in `backend/.env` | Secret: full admin access to the database |
| Firebase web config (`VITE_FIREBASE_API_KEY`, `..._APP_ID`, `..._MESSAGING_SENDER_ID`) | `frontend/.env.local` (copy `frontend/.env.example`) | Project-specific |
| `model_weights_text_model.pt` (1.4 GB), `wavlm_best_weights.pt` (1.3 GB) | `Sentic Med AI_ML/` | Too large for GitHub (100 MB limit). Download steps below |

### Required: download the AI model weights

The trained models are **not in this repository**. Without them, the app runs, but the real AI
(SoulScribe text emotion and the voice model) is missing. Do this once after cloning:

1. **Open the model folder on Google Drive:**
   https://drive.google.com/drive/folders/1nuWY6Zp5C8g2B4YFvhNmdc0KE-lBidN7?usp=sharing
   and download its contents. "Download" on the folder gives you a zip; on a single file it gives the file itself.
2. **Extract** the zip, if you downloaded one. You need these two files:
   - `model_weights_text_model.pt` (≈ 1.4 GB): SoulScribe V8 text emotion model
   - `wavlm_best_weights.pt` (≈ 1.3 GB): WavLM voice emotion model
3. **Paste both files into the `Sentic Med AI_ML` folder** at the root of the project. Put the
   files themselves there, not a sub-folder from the zip. The folder must then look like this:

   ```
   Capstone/
   └── Sentic Med AI_ML/
       ├── model_weights_text_model.pt      ← from the zip
       ├── wavlm_best_weights.pt            ← from the zip
       ├── fusion_pipeline.py               (already in the repo)
       ├── wavlm_attentive_emotion_pipeline.py
       ├── label_list.json
       ├── thresholds.json
       └── label_encoder_classes.npy
   ```

   Keep the file names exactly as shown. Git ignores `.pt` files, so they are never committed by accident.
4. **Check:** start the model service (or `start-all`) and open http://localhost:8000/health. It
   should show `"text_model": "soulscribe-v8"` and `"audio_wavlm": true`.
   - `"text_model": "roberta-base-go_emotions"` means the text file was not found, so a fallback model is used.
   - `"audio_wavlm": false` means the voice file was not found, so voice journaling is switched off.

   In both cases, check that the file is directly inside `Sentic Med AI_ML/` and its name matches exactly.

If Google Drive splits the download into several zips, extract them all and copy the two `.pt`
files into the folder the same way.

Missing pieces never crash the app. Without `backend/.env`, `start-all` creates one from
`backend/.env.example`. Without Firebase credentials the backend starts and reports Firestore as
"degraded". Without the text weights the model service uses a published GoEmotions model instead.
Without the voice weights it starts with voice journaling switched off. If the model service is not
running, the backend uses its built-in rules.

The first start of the model service downloads about 6 GB from Hugging Face (RoBERTa-large, Whisper-small,
Qwen2.5-1.5B, MiniLM), so allow time and disk space.

## Running locally

**One command** (after the one-time setup below): opens a window each for the AI model service
(:8000), the backend (:5000) and the frontend (:5173), waits until each is healthy, and reports
which AI models are live. Services that are already running are left alone.

```powershell
powershell -ExecutionPolicy Bypass -File .\start-all.ps1     # Windows; then open http://localhost:5173
```
```bash
./start-all.sh                                               # macOS / Linux; logs in ./logs, Ctrl+C stops
```

**macOS:** port 5000 belongs to AirPlay Receiver, so set `PORT=5001` in `backend/.env` and
`VITE_DEV_API_PROXY_TARGET=http://localhost:5001` in `frontend/.env.local` (or turn AirPlay Receiver off).
The model service venv on macOS is `model_service/.venv-mac` (Python 3.12).

AI features end to end: text emotion (27 fine-grained + 6 core), voice journal (Whisper + WavLM over
the whole recording, fused with the words), and a local LLM for intent, CBT reflection prompts and
memories, plus "Chat with your past" (semantic search over your own journal with sentence embeddings,
answered by the local LLM from the matching entries). They appear in Journal, Mood & Insights (Emotion
Scoreboard), AI Companion, Chat with Your Past, the doctor's Shared Journals, and the admin dashboard's
AI Model Service card.

One-time setup for the AI models (GPU recommended; see `model_service/README.md`):

```powershell
cd model_service
python -m venv .venv
.venv\Scripts\pip install torch --index-url https://download.pytorch.org/whl/cu124
.venv\Scripts\pip install -r requirements.txt     # also needs ffmpeg on PATH
```

The model weights are not in git: download the zip and paste the two `.pt` files into
`Sentic Med AI_ML/` (see [Required: download the AI model weights](#required-download-the-ai-model-weights)).
`backend/.env` needs `USE_MOCK_MODELS=false` and `MODEL_API_BASE_URL=http://localhost:8000`,
and, for Google Fit, `GOOGLE_FIT_CLIENT_ID/SECRET` + `TOKEN_ENCRYPTION_KEY`
(see `backend/docs/GOOGLE_FIT_AND_SECURITY.md`).

### 1. Backend
```bash
cd backend
npm ci
cp .env.example .env          # set FIREBASE_SERVICE_ACCOUNT_PATH to your key file (git-ignored)
npm test                      # unit/integration tests (in-memory Firebase mock)
npm run dev                   # http://localhost:5000  (health: /api/health, /api/health/firebase)
```

### 2. Frontend
```bash
cd frontend
npm ci
cp .env.example .env.local    # Live mode: VITE_FIREBASE_* web config (already generated locally); empty API key = Sandbox
npm run dev                   # http://localhost:5173  ("/api" is proxied to the backend)
npm run lint && npm run build
```

### 3. End-to-end tests (local emulators only)
```bash
cd e2e
npm ci
npm run emulators             # terminal 1: Auth + Firestore emulators, project "demo-sentience"
npm test                      # terminal 2: API, UI, multi-role UI and Sandbox suites (uses installed Chrome)
```

## Security model (summary)

- **Roles** — `patient` | `doctor` | `admin`, stored only as a Firebase custom claim. Legacy
  claims `user`/`therapist` are mapped in one place (`backend/src/config/roles.js`). Missing or
  unknown roles mean `patient`. Only admins (API) or the owner's bootstrap script
  (`npm run auth:set-role`) can grant roles; sessions are revoked when a role changes.
- **Journal privacy** — entries are `private` by default. A doctor sees an entry only if it is
  `shared` **and** the patient has an active consent bridge to that doctor; `longitudinal_summary_only`
  consent returns trends without text, `emergency_only` returns no journal data.
- **Server-side safety** — masking, emotion/intent/safety analysis and CBT prompts are computed
  by the backend; clients cannot submit or overwrite them. High-severity entries alert consented
  doctors, or the admin triage queue when there is none.
- **Consent** — only to existing doctor accounts, never to yourself; every grant/revoke is audited.

Teammate handoff (AI service contract, supporting-feature interfaces): `backend/docs/INTEGRATION_HANDOFF.md`.

Details: `backend/docs/security-remediation-plan.md`, `backend/SCHEMA.md`,
`backend/docs/data-reconciliation-plan.md`.

## Operational scripts (backend/, dry-run by default)

| Command | Purpose | Writes |
|---|---|---|
| `npm run db:backup -- --out <file outside repo>` | Typed JSON export of every document | none (read-only) |
| `npm run db:reconcile` | Repairs malformed legacy fields (plan R3) | only with `--apply --backup <file>` |
| `npm run auth:set-role -- --uid <uid> --role admin` | Bootstrap the first admin | only with `--apply` |
| `npm run auth:demo-accounts` | Auth accounts for existing demo personas (plan R2) | only with `--apply` |
| `npm run db:reanalyze` | Re-scores entries analysed by the built-in rules with the real models (never touches safety flags, voice entries or user corrections) | only with `--apply --backup <file>` |

| `npm run smoke:live -- --apply` | Live check with a temporary account (real ID token, journal CRUD), always cleaned up | temporary data only |

## Live Firebase status (2026-10-15)

- **Security rules:** deployed — `backend/firestore.rules` (deny all direct client access).
- **Composite indexes:** **not yet deployed** (the service-account key lacks index permissions).
  Until they are, list screens (journal list, alerts, memories, consent history, …) return
  "temporarily unavailable" on the live project. Deploy with your own Google login:
  ```bash
  cd e2e
  npx firebase login
  npx firebase deploy --only firestore:indexes --project sentience-6f40e --config ../backend/firebase.json
  ```
  Building takes a few minutes; then run `cd backend && npm run smoke:live -- --apply` (with the API running)
  to confirm the list step passes.
- **First admin:** sign up in the app, then `cd backend && npm run auth:set-role -- --email <you> --role admin --apply`.
