# SentiMed: running the demo live (Windows) and backup plan

## Demo accounts (live Firebase project `sentience-6f40e`)

| Role | Email |
|---|---|
| Patient (Maya Sharma, 4 weeks of entries) | `demo.patient@sentimed-demo.example.com` |
| Doctor (Dr. Ananya Rao, has Maya's consent) | `demo.doctor@sentimed-demo.example.com` |
| Admin | `demo.admin@sentimed-demo.example.com` |

All three use the password in `DEMO_ACCOUNT_PASSWORD` in `backend/.env`. It is kept out of the
repository on purpose (these are real accounts on the live project); ask the team for it.
`npm run demo:seed` and `demo/record-demo.js` read it from there.

On the login page pick the matching tab (Patient / Doctor / Admin) before signing in.

## 1. Start everything (about 1–2 minutes)

Open PowerShell in `D:\Capstone\Capstone`:

```powershell
powershell -ExecutionPolicy Bypass -File .\start-all.ps1
```

It opens three windows (AI models :8000, backend :5001, frontend :5173), waits until each is healthy, and ends with:

```
AI: live on cuda - voice:True text:True (soulscribe-v8) whisper:True llm:True search:True
Open http://localhost:5173
```

The backend port comes from `PORT` in `backend\.env` (5001 here). Keep `VITE_DEV_API_PROXY_TARGET` in
`frontend\.env.local` on the same port. Close a window to stop that service.

Manual equivalent (three terminals), if the script cannot open windows:

```powershell
cd model_service; .\.venv\Scripts\python -m uvicorn server:app --port 8000
cd backend;       npm start          # not "npm run dev": its file watcher restarts the server
cd frontend;      npm run dev
```

**Warm up before the evaluator watches** (the first request after start-up loads GPU kernels):
sign in as Maya, write one short entry and ask one question in *Chat with Your Past*, or simply run
`cd e2e; node demo/record-demo.js --only 01` (records one short clip and warms every model first).

**GPU memory note:** all five models fit in the 8 GB laptop GPU only because Whisper runs in float16 and
the search model on the CPU (the defaults now). Close other GPU-heavy apps (games, video editors) before
the demo; if voice analysis suddenly takes ~30 s instead of ~1 s, the GPU ran out of memory: restart
the model service window.

## 2. Reset the demo account (before every demo / recording)

Every demo adds entries and resolves the doctor's alert. To get the exact starting state back:

```powershell
cd backend
npm run demo:reset -- --apply      # deletes ONLY the three demo accounts and their data, then seeds again
```

Needs the backend and model service running (entries go through the real models). Takes ~2–5 minutes.
Without `--apply` it only prints what it would do. It refuses to delete any account that was not
created by the seed script (`demo_account: true`). `npm run demo:remove -- --apply` deletes the demo
accounts without re-seeding.

## 3. Live demo flow (same as the video)

1. Patient: Dashboard → Journal & Diary: choose *Anxious*, type
   *"I'm really nervous about my job interview on Monday. I keep thinking I will forget everything they ask me."* → Save → *Show model scores*.
2. Journal → *Speak*: the evaluator can speak themselves (any microphone). For a guaranteed fusion
   "conflict", play `e2e\demo\clips\demo-voice-conflict-sad-words-angry-voice.wav` from a phone speaker near the mic.
   If no microphone works, show the seeded voice entry (11 days ago) in the journal list instead.
3. Mood & Insights → Chat with Your Past: *"When was I anxious about exams?"*, *"What helped me feel better?"*
4. AI Companion: *"I've been feeling overwhelmed with work and studies this week."*
5. Sign out → Doctor tab: Doctor Safety Center → *Mark Reviewed* → Shared Journals.
6. Sign out → Admin tab: dashboard (AI Model Service card) → Users & Roles → Audit & Security Logs.

Sentences that are known to come out correctly: `docs/ml/soulscribe-sentence-check.md` (avoid the three ❌ ones).

## 4. If something goes wrong

| Problem | What you see | What to do |
|---|---|---|
| Model service slow | Spinner for > 10 s on save, or voice "Transcribing & analysing…" for > 20 s | Wait once (first call warms up). If it stays slow: close GPU-heavy apps, restart the *AI models* window. |
| Model service down | Header badge on the Journal page no longer says "AI models live"; voice says the service is unavailable | Typed entries still save: the backend falls back to built-in rules (marked as rule-based). Voice and Chat-with-your-past AI answers need the service; Chat with your past falls back to keyword search. Restart the model service window. |
| Backend down / 502 errors | Lists fail to load, "temporarily unavailable" | Restart the *Backend* window (`npm start`). |
| No internet / Firebase unreachable | Sign-in fails | Use **Sandbox mode**: on the login page click *Switch Mode* (top right). Offline demo with sample data stored in the browser: journal, dashboard, insights, keyword Chat with your past, doctor and admin demo portals. No real AI in Sandbox. Say so clearly. |
| Everything fails | — | Play the recorded video: `e2e\artifacts\demo\sentimed-demo-full.mp4` (or the per-section clips). |

## 5. Re-recording the video

```powershell
cd backend; npm run demo:reset -- --apply
cd ..\e2e;  node demo\record-demo.js                 # all sections, ~6 minutes
node demo\record-demo.js --only 03,05                # selected sections (reset first if they change data)
```

Output: `e2e\artifacts\demo\NN-section.mp4` (+ `.webm`), `sections.json`, and `sentimed-demo-full.mp4`
when all eight sections are present. Requires ffmpeg on PATH and Playwright's ffmpeg
(`npx playwright-core install ffmpeg`, already installed on this machine).
