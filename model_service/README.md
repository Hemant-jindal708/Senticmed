# SentiMed model service

A local FastAPI wrapper around the ML team's models in `../Sentic Med AI_ML/`. `server.py` re-points
their hard-coded `/workspace/...` paths. Two small changes were made in `fusion_pipeline.py`: the
weights load with `weights_only=True`, and `clean_text` strips URLs like the training `clean()` does.

| Model | File | Output | Status |
|---|---|---|---|
| WavLM-large + attentive pooling (voice emotion, MELD) | `wavlm_best_weights.pt` + `label_encoder_classes.npy` | 7 emotions: anger, disgust, fear, joy, neutral, sadness, surprise | ✅ shipped |
| SoulScribe V8 (RoBERTa-large + BiGRU + attention, GoEmotions) | `model_weights_text_model.pt` (state_dict, 1.44 GB) + `label_list.json` (27 labels, no neutral) + `thresholds.json` (27 per-label thresholds, same order) | 27 fine-grained emotions (multi-label) | ✅ shipped |
| Whisper small (speech-to-text) | downloaded from Hugging Face on first run | transcript | ✅ auto |
| Fusion rule (`fusion_pipeline.py`) | n/a | 6 shared emotions; text 70% / voice 30%; text alone if the voice is neutral | ✅ fixed rule, no calibration file needed |
| Local LLM (`llm_backend.py`), default `Qwen/Qwen2.5-1.5B-Instruct` (Apache-2.0) | downloaded from Hugging Face on first run (~3 GB) | intent + triggers + coping, one CBT reflection question, up to 2 memories | ✅ auto (`LOAD_LLM=false` to disable) |
| Sentence embeddings (`embed_backend.py`), default `sentence-transformers/all-MiniLM-L6-v2` (Apache-2.0) | downloaded on first run (~90 MB) | 384-dim vectors for "Chat with your past" (semantic journal search) | ✅ auto (`LOAD_EMBEDDER=false` to disable) |

**Fallback text model:** if the SoulScribe files are missing, the service uses
`SamLowe/roberta-base-go_emotions` (MIT; RoBERTa-base trained on GoEmotions) through
`text_backend.py`, which has the same 27-label interface, so fusion runs unchanged. Its thresholds were
tuned on GoEmotions dev (`calibrate_text_model.py`); held-out test: macro-F1 0.514, top shared emotion
correct 82.8% (`text_model_pretrained/metrics.json`). Set `TEXT_FALLBACK_MODEL=""` to disable it.

## Run

macOS / Linux (Python 3.12; 3.14 is too new for some ML wheels):

```bash
cd model_service
uv venv --python 3.12 .venv-mac            # or: python3.12 -m venv .venv-mac
uv pip install --python .venv-mac/bin/python torch -r requirements.txt
.venv-mac/bin/python -m uvicorn server:app --port 8000     # or ../start-all.sh for the whole stack
```

Windows:

```powershell
cd model_service
python -m venv .venv
.venv\Scripts\pip install torch --index-url https://download.pytorch.org/whl/cu124   # or plain `torch` for CPU
.venv\Scripts\pip install -r requirements.txt
.\start.ps1            # = .venv\Scripts\python -m uvicorn server:app --port 8000
```

Needs `ffmpeg` on PATH (or `FFMPEG_PATH`). The first start downloads Whisper-small (~1 GB) and
the WavLM config. The WavLM *weights* come from the fine-tuned checkpoint, so the 1.2 GB base
model is never downloaded.

The text model files (`model_weights_text_model.pt`, `label_list.json`, `thresholds.json`) go in the
root of `Sentic Med AI_ML/` (from the ML team's Drive; download the files one by one, since Drive splits
large folder downloads into numbered zips). Set `SENTIMED_TEXT_MODEL_DIR` to use another folder; the older
`text_model/soulscribe_v8.pt` layout is also accepted. RoBERTa-large (~1.4 GB, tokenizer + base
architecture) is downloaded on first load.

Backend `.env`: `USE_MOCK_MODELS=false`, `MODEL_API_BASE_URL=http://localhost:8000`.

## Endpoints

- `GET /health`: which models are loaded, device
- `POST /api/analysis/emotions` `{content}`: text emotion (backend contract; 503 without the text model)
- `POST /api/analysis/audio` multipart `file`: `{transcript, emotion, decision, text_says, voice_says, voice_raw, voice_scores, fused_scores, fine_grained_emotions, voice_seconds_analysed, voice_windows, detected_emotions}`
- `POST /api/analysis/intent` `{content}`: `{intent, clarified_to, triggers, coping_attempts}` (local LLM)
- `POST /api/analysis/reflection` `{content, primary_emotion?}`: `{prompt_text, prompt_type, cbt_technique_used}` (local LLM)
- `POST /api/analysis/memories` `{content}`: `[{text, type, score}]` (local LLM)
- `POST /api/analysis/embed` `{texts: [..≤64]}`: `{model, dim, embeddings}` (unit-length vectors; cosine = dot product)
- `POST /api/analysis/ask` `{question, entries: [{id, date, text, emotion}]}`: `{answer, cited_entry_ids}` (local LLM answers only from the given entries)
- `POST /api/analysis/summary` `{content, emotions}`: `{summary, themes}` (local LLM; used when the backend has no Gemini key)
- `POST /api/analysis/companion` `{content, emotions, summary, themes, related, history, crisis}`: `{message}` (reflective message after a journal entry)
- `POST /api/analysis/chat` `{message, history, related, emotions, crisis}`: `{message}` (AI Companion chat reply while the RAG chatbot is offline)

**Missing weights:** without `wavlm_best_weights.pt` the service still starts; `/health` shows
`audio_wavlm: false` and `/api/analysis/audio` answers 503 (the app shows "voice analysis unavailable").
Without the SoulScribe text weights the fallback text model below is used.

The three LLM routes share one generation per text (cached), so a journal entry costs a single
LLM call. The model must answer with JSON whose labels are on fixed lists (`llm_backend.py`); an
unusable answer returns 503 and the backend uses its built-in rules for that call.
**Safety is not an LLM task here:** crisis detection stays rule-based in the backend, and that
crisis-language floor always applies.

## Environment variables

| Var | Default |
|---|---|
| `SENTIMED_MODEL_DIR` | `../Sentic Med AI_ML` |
| `SENTIMED_TEXT_MODEL_DIR` | `<model dir>` (folder with `model_weights_text_model.pt`) |
| `WHISPER_MODEL` | `openai/whisper-small` |
| `LOAD_WHISPER` | `true` |
| `MODEL_API_KEY` | empty (if set, requires `Authorization: Bearer <key>`; set the same in backend `.env`) |
| `FFMPEG_PATH` | from PATH |
| `LOAD_LLM` | `true` |
| `LLM_MODEL` | `Qwen/Qwen2.5-1.5B-Instruct` (any Hugging Face chat model; larger = better prompts, slower) |
| `LLM_DEVICE` | auto: `cuda` > `mps` (Apple GPU) > `cpu` |
| `LOAD_EMBEDDER` | `true` |
| `EMBED_MODEL` | `sentence-transformers/all-MiniLM-L6-v2` |
| `VOICE_MAX_WINDOWS` | `15` (12 s windows scored per recording, i.e. up to 3 min) |

## Known model limits

- The voice model was trained on 12 s clips. `server.py` scores long recordings in consecutive 12 s
  windows (a last piece under 3 s is dropped) and averages them, so the whole recording counts;
  `voice_seconds_analysed` reports how much was used. Clips of 12 s or less behave exactly as in training.
- Voice model was trained on MELD (acted TV dialogue, English); real journal speech differs.
- Fusion is the fixed rule in `fuse_predictions()` (0.7 text + 0.3 voice; text alone when the voice is neutral).
