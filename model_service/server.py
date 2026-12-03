"""
SentiMed local model service (FastAPI).

Wraps the ML team's pipeline in "Sentic Med AI_ML/" WITHOUT modifying it:
  - wavlm_attentive_emotion_pipeline.py  (audio: WavLM-large, 7 MELD emotions)
  - fusion_pipeline.py                   (Whisper -> SoulScribe text model + audio fusion)

Their scripts hard-code /workspace/... (the training box). This file re-points those
paths to local files before loading anything.

Implements the contract the Express backend's HttpModelAdapter already calls
(backend/docs/INTEGRATION_HANDOFF.md):
  GET  /health
  POST /api/analysis/emotions      (text; needs the SoulScribe text model)
plus one new endpoint for voice journals:
  POST /api/analysis/audio         (multipart "file"; any format ffmpeg can read)

plus, from a local LLM (llm_backend.py, default Qwen2.5-1.5B-Instruct; LOAD_LLM=false to disable):
  POST /api/analysis/intent        {content}
  POST /api/analysis/reflection    {content, primary_emotion?, ...}
  POST /api/analysis/memories      {content, primary_emotion?}
  POST /api/analysis/chat          {message, history?, related?, emotions?, crisis?}  (AI Companion, RAG offline)
Safety is deliberately NOT a route here: crisis detection stays rule-based in the backend.
Any route that cannot answer returns 503, so the backend uses its built-in rules for that call.

Run:  .venv\\Scripts\\python -m uvicorn server:app --port 8000
"""

import os
import re
import sys
import uuid
import shutil
import logging
import threading
import subprocess
from pathlib import Path

import numpy as np
import torch
from fastapi import FastAPI, File, HTTPException, UploadFile, Header
from pydantic import BaseModel, Field

log = logging.getLogger("sentimed.model")
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")

# --------------------------------------------------------------------------- config
HERE = Path(__file__).resolve().parent
MODEL_DIR = Path(os.getenv("SENTIMED_MODEL_DIR", HERE.parent / "Sentic Med AI_ML")).resolve()
# SoulScribe V8 text model: model_weights_text_model.pt + label_list.json + thresholds.json,
# shipped in the root of MODEL_DIR. SENTIMED_TEXT_MODEL_DIR overrides the folder.
TEXT_MODEL_DIR = Path(os.getenv("SENTIMED_TEXT_MODEL_DIR", MODEL_DIR)).resolve()
WAVLM_BASE = os.getenv("WAVLM_BASE", "microsoft/wavlm-large")      # config + feature extractor only
WHISPER_MODEL = os.getenv("WHISPER_MODEL", "openai/whisper-small")
LOAD_WHISPER = os.getenv("LOAD_WHISPER", "true").lower() == "true"
# Used only while SoulScribe V8 weights are absent; set TEXT_FALLBACK_MODEL="" to disable
TEXT_FALLBACK = os.getenv("TEXT_FALLBACK_MODEL", "SamLowe/roberta-base-go_emotions")
API_KEY = os.getenv("MODEL_API_KEY", "")                           # optional shared secret
LOAD_LLM = os.getenv("LOAD_LLM", "true").lower() == "true"
LLM_MODEL = os.getenv("LLM_MODEL", "Qwen/Qwen2.5-1.5B-Instruct")
LLM_DEVICE = os.getenv("LLM_DEVICE") or None                       # default: cuda > mps > cpu
# Sentence embeddings for "Chat with your past" (semantic journal search)
LOAD_EMBEDDER = os.getenv("LOAD_EMBEDDER", "true").lower() == "true"
EMBED_MODEL = os.getenv("EMBED_MODEL", "sentence-transformers/all-MiniLM-L6-v2")
# The small embedding model is fast on CPU; keeping it off the GPU leaves VRAM for the big models
EMBED_DEVICE = os.getenv("EMBED_DEVICE", "cpu")
# Whisper in float16 on CUDA halves its memory (~0.5 GB saved) with the same transcripts in practice.
# On an 8 GB laptop GPU, all five models in full precision overflow VRAM and the driver pages to
# system RAM, which made voice analysis ~10x slower.
WHISPER_FP16 = os.getenv("WHISPER_FP16", "true").lower() == "true"
FFMPEG = os.getenv("FFMPEG_PATH") or shutil.which("ffmpeg")
if FFMPEG:  # the Whisper pipeline also calls "ffmpeg" by name when given a file path
    os.environ["PATH"] = str(Path(FFMPEG).parent) + os.pathsep + os.environ.get("PATH", "")
TMP_DIR = HERE / "tmp"
TMP_DIR.mkdir(exist_ok=True)
MAX_UPLOAD_BYTES = 25 * 1024 * 1024

sys.path.insert(0, str(MODEL_DIR))
import wavlm_attentive_emotion_pipeline as audio_mod  # noqa: E402
from transformers import WavLMConfig, WavLMModel      # noqa: E402

# The fine-tuned checkpoint already contains every WavLM encoder weight, so only the
# architecture config is needed. Building from config skips a 1.2 GB base-weight download.
class _WavLMFromConfig(WavLMModel):
    @classmethod
    def from_pretrained(cls, path, **kwargs):
        return WavLMModel(WavLMConfig.from_pretrained(path, **kwargs))

audio_mod.WavLMModel = _WavLMFromConfig
audio_mod.MODEL_PATH = WAVLM_BASE
audio_mod.PROCESSOR_PATH = WAVLM_BASE
audio_mod.BEST_MODEL_PATH = str(MODEL_DIR / "wavlm_best_weights.pt")
audio_mod.LABEL_ENCODER_PATH = str(MODEL_DIR / "label_encoder_classes.npy")

import fusion_pipeline as fusion  # noqa: E402  (imports audio_mod; paths patched above)

fusion.AUDIO_WEIGHTS_PATH = audio_mod.BEST_MODEL_PATH
fusion.AUDIO_CLASSES_PATH = audio_mod.LABEL_ENCODER_PATH
fusion.WHISPER_MODEL = WHISPER_MODEL

def _text_model_files() -> tuple[Path, Path, Path]:
    """(weights, label_list.json, thresholds.json) of SoulScribe V8.

    The ML team ships model_weights_text_model.pt; the older layout text_model/soulscribe_v8.pt
    is still accepted. label_list.json and thresholds.json sit next to the weights."""
    for weights in (TEXT_MODEL_DIR / "model_weights_text_model.pt",
                    TEXT_MODEL_DIR / "text_model" / "soulscribe_v8.pt",
                    TEXT_MODEL_DIR / "soulscribe_v8.pt"):
        if weights.exists():
            break
    else:
        weights = TEXT_MODEL_DIR / "model_weights_text_model.pt"
    return weights, weights.parent / "label_list.json", weights.parent / "thresholds.json"


_tw, _tl, _tt = _text_model_files()
fusion.TEXT_WEIGHTS_PATH, fusion.TEXT_LABELS_PATH, fusion.TEXT_THRESHOLDS_PATH = str(_tw), str(_tl), str(_tt)
fusion.PARAMS_PATH = str(MODEL_DIR / "fusion_params.json")  # never shipped -> temperatures 1.0 (no change)

NEGATIVE = ("anger", "disgust", "fear", "sadness")

# analyse_recording() computes the voice model's 7-class output but returns only the fused result.
# Keep the last raw audio logits so the API can also report the voice model's own probabilities.
# The audio endpoint runs in FastAPI's thread pool; _AUDIO_LOCK keeps recordings one at a time,
# so this shared state belongs to the recording being analysed.
_AUDIO_LOCK = threading.Lock()
_last_audio = {"logits": None, "windows": 0, "seconds": 0.0}
_orig_audio_predict = fusion.audio_predict

# ---- Full-length voice analysis ---------------------------------------------------------------
# The voice model was trained on 12 s clips, and the team's load_audio() cuts every recording at
# 12 s. Here the whole recording is kept and scored in consecutive 12 s windows (same input shape
# as training); the windows' logits are averaged. Clips of 12 s or less behave exactly as before.
WINDOW = audio_mod.MAX_AUDIO_SAMPLES
MIN_TAIL = int(audio_mod.TARGET_SAMPLE_RATE * 3)          # a last window shorter than 3 s is dropped
MAX_WINDOWS = int(os.getenv("VOICE_MAX_WINDOWS", "15"))   # 15 x 12 s = 3 min


def _load_audio_full(path: str):
    """Like audio_mod.load_audio, but long recordings are NOT truncated (short ones are padded)."""
    import soundfile as sf
    import torch.nn.functional as F
    try:
        data, sr = sf.read(path, dtype="float32")
        if data.ndim > 1:
            data = data.mean(axis=1)
        wav = torch.from_numpy(data)
        if sr != audio_mod.TARGET_SAMPLE_RATE:
            wav = F.interpolate(wav.view(1, 1, -1), size=int(len(wav) * audio_mod.TARGET_SAMPLE_RATE / sr),
                                mode="linear", align_corners=False).squeeze()
        if wav.shape[0] < int(audio_mod.TARGET_SAMPLE_RATE * audio_mod.MIN_AUDIO_DURATION):
            return None
        _last_audio["raw_seconds"] = wav.shape[0] / audio_mod.TARGET_SAMPLE_RATE
        if wav.shape[0] < WINDOW:
            wav = F.pad(wav, (0, WINDOW - wav.shape[0]))
        return wav.float()
    except Exception as e:  # same contract as the original: None on unreadable audio
        log.warning("Audio load error %s: %s", path, e)
        return None


def _windows(wav):
    """Splits one waveform into 12 s training-shaped windows."""
    import torch.nn.functional as F
    if wav.shape[0] <= WINDOW:
        return [wav]
    out = []
    for start in range(0, wav.shape[0], WINDOW):
        chunk = wav[start:start + WINDOW]
        if chunk.shape[0] < WINDOW:
            if out and chunk.shape[0] < MIN_TAIL:
                break
            chunk = F.pad(chunk, (0, WINDOW - chunk.shape[0]))
        out.append(chunk)
        if len(out) >= MAX_WINDOWS:
            break
    return out


def _audio_predict_windowed(model, processor, waveforms):
    """Per recording: score every 12 s window, average the logits -> shape (N, 7) like the original."""
    rows, n_windows = [], 0
    for wav in waveforms:
        wins = _windows(wav)
        n_windows += len(wins)
        rows.append(_orig_audio_predict(model, processor, wins).mean(axis=0))
    logits = np.stack(rows)
    max_seconds = n_windows * WINDOW / audio_mod.TARGET_SAMPLE_RATE
    _last_audio.update(logits=logits, windows=n_windows,
                       seconds=round(min(_last_audio.get("raw_seconds") or max_seconds, max_seconds), 1))
    return logits


audio_mod.load_audio = _load_audio_full
fusion.audio_predict = _audio_predict_windowed


def voice_scores_from_last() -> dict | None:
    logits = _last_audio["logits"]
    if logits is None:
        return None
    p7 = fusion.softmax(logits / B["params"]["audio_temperature"])[0]
    return {c: round(float(p), 4) for c, p in zip(B["audio_classes"], p7)}

# --------------------------------------------------------------------------- loading
B: dict = {"text_model": None, "asr": None, "audio_model": None, "text_model_name": None, "llm": None,
           "embedder": None}


def load_models():
    log.info("Device: %s | model dir: %s", fusion.DEVICE, MODEL_DIR)
    B["params"] = fusion.load_params()
    if Path(fusion.AUDIO_WEIGHTS_PATH).exists():
        B["audio_model"], B["processor"], B["audio_classes"] = fusion.load_audio_model()
        log.info("Audio model loaded: %s", B["audio_classes"])
    else:
        # The weights are not in git (1.3 GB). Without them the service still starts: text, LLM and
        # embeddings work, and /api/analysis/audio answers 503 (the app shows "voice unavailable").
        # The class list (small, in git) is still needed to map text emotions onto the 6 core ones.
        B["audio_classes"] = [str(c) for c in np.load(fusion.AUDIO_CLASSES_PATH, allow_pickle=True)]
        log.warning("Voice model weights NOT found (%s) -> voice journal disabled. "
                    "Get wavlm_best_weights.pt from the ML team's Drive.", fusion.AUDIO_WEIGHTS_PATH)

    if Path(fusion.TEXT_WEIGHTS_PATH).exists() and Path(fusion.TEXT_LABELS_PATH).exists():
        (B["text_model"], B["tokenizer"], B["text_labels"], B["thresholds"]) = fusion.load_text_model()
        B["text_model_name"] = "soulscribe-v8"
        log.info("Text model (SoulScribe V8) loaded")
    elif TEXT_FALLBACK:
        # Interim: published GoEmotions RoBERTa with the same 27-label interface (text_backend.py)
        import text_backend
        (B["text_model"], B["tokenizer"], B["text_labels"], B["thresholds"]) = \
            text_backend.load_pretrained_text_model(fusion.DEVICE, TEXT_FALLBACK)
        # That checkpoint was trained on raw text; SoulScribe's lower-case/strip cleaning would hurt it
        fusion.clean_text = text_backend.raw_text
        B["text_model_name"] = TEXT_FALLBACK.split("/")[-1]
        log.info("SoulScribe weights not found (%s) -> using interim text model %s", fusion.TEXT_WEIGHTS_PATH, TEXT_FALLBACK)
    else:
        log.warning("Text model NOT found in %s -> text analysis disabled, audio runs voice-only",
                    TEXT_MODEL_DIR)

    if LOAD_WHISPER:
        from transformers import pipeline
        on_gpu = fusion.DEVICE == "cuda"
        B["asr"] = pipeline("automatic-speech-recognition", model=WHISPER_MODEL, chunk_length_s=30,
                            device=0 if on_gpu else -1,
                            torch_dtype=torch.float16 if (on_gpu and WHISPER_FP16) else torch.float32)
        log.info("Whisper loaded: %s", WHISPER_MODEL)

    if LOAD_LLM:
        try:
            import llm_backend
            B["llm"] = llm_backend.LocalLLM(LLM_MODEL, device=LLM_DEVICE)
        except Exception as e:  # the service still runs; intent/reflection/memories fall back to rules
            log.error("Local LLM not loaded (%s): %s", LLM_MODEL, e)

    if LOAD_EMBEDDER:
        try:
            import embed_backend
            B["embedder"] = embed_backend.Embedder(EMBED_MODEL, device=EMBED_DEVICE)
        except Exception as e:  # the backend then searches the journal by keywords
            log.error("Embedding model not loaded (%s): %s", EMBED_MODEL, e)


# --------------------------------------------------------------------------- helpers
def sentiment_from(scores: dict) -> float:
    """-1..1: joy pulls up, anger/disgust/fear/sadness pull down, surprise/neutral are neutral."""
    s = scores.get("joy", 0.0) - sum(scores.get(k, 0.0) for k in NEGATIVE)
    return round(float(max(-1.0, min(1.0, s))), 4)


def text_emotions(content: str) -> dict:
    sentences = fusion.split_sentences(content)
    probs = fusion.text_predict(B["text_model"], B["tokenizer"], sentences).mean(axis=0)
    labels = B["text_labels"]
    fine = fusion.pick_fine_grained(probs, labels, B["thresholds"])
    groups = fusion.build_group_index(labels, fusion.shared_classes_from_audio(B["audio_classes"]))
    shared = fusion.shared_classes_from_audio(B["audio_classes"])
    six = fusion.text27_to_shared(probs[None, :], groups)[0]
    six_scores = {c: float(p) for c, p in zip(shared, six)}
    return {
        "primary_state": fine[0][0],
        "confidence": round(float(fine[0][1]), 4),
        "sentiment_score": sentiment_from(six_scores),
        "all_28_states": {**{l: round(float(p), 4) for l, p in zip(labels, probs)}, "neutral": 0.0},
        "ekman_scores": {k: round(v, 4) for k, v in six_scores.items()},
        "fine_grained_emotions": [{"label": l, "score": round(s, 4)} for l, s in fine],
        "provenance": {"adapter": "sentimed-local", "model": B.get("text_model_name"), "is_mock": False},
    }


def to_wav16k(src: Path) -> Path:
    if not FFMPEG:
        raise HTTPException(500, "ffmpeg not found; set FFMPEG_PATH")
    dst = src.with_suffix(".16k.wav")
    r = subprocess.run([FFMPEG, "-y", "-loglevel", "error", "-i", str(src), "-ac", "1", "-ar", "16000",
                        str(dst)], capture_output=True, text=True)
    if r.returncode != 0:
        raise HTTPException(400, f"Could not decode audio: {r.stderr.strip()[:200]}")
    return dst


def audio_only(wav_path: Path, transcript: str) -> dict:
    wav = audio_mod.load_audio(str(wav_path))
    if wav is None:
        raise HTTPException(422, "Recording is too short to analyse.")
    logits = fusion.audio_predict(B["audio_model"], B["processor"], [wav])
    p7 = fusion.softmax(logits / B["params"]["audio_temperature"])[0]
    classes = B["audio_classes"]
    scores = {c: round(float(p), 4) for c, p in zip(classes, p7)}
    top = int(p7.argmax())
    return {
        "transcript": transcript,
        "emotion": classes[top],
        "decision": "voice_only_no_text_model",
        "text_says": None,
        "voice_says": classes[top],
        "voice_raw": classes[top],
        "voice_scores": scores,
        "fused_scores": {},
        "fine_grained_emotions": [],
        "_confidence": float(p7[top]),
        "_sentiment": sentiment_from(scores),
    }


def check_key(authorization: str | None):
    if API_KEY and authorization != f"Bearer {API_KEY}":
        raise HTTPException(401, "invalid model api key")


# --------------------------------------------------------------------------- API
app = FastAPI(title="SentiMed model service")


@app.on_event("startup")
def _startup():
    load_models()


@app.get("/health")
def health():
    return {
        "status": "healthy",
        "device": fusion.DEVICE,
        "models": {
            "audio_wavlm": B["audio_model"] is not None,
            "text_soulscribe": B["text_model"] is not None,  # true for SoulScribe or the interim model
            "text_model": B.get("text_model_name"),
            "whisper": B["asr"] is not None,
            "llm": B["llm"] is not None,
            "llm_model": B["llm"].model_id if B["llm"] else None,
            "llm_device": B["llm"].device if B["llm"] else None,
            "embedder": B["embedder"].model_id if B["embedder"] else None,
            "gpu_memory_gb": round(torch.cuda.memory_reserved() / 1e9, 2) if torch.cuda.is_available() else None,
        },
        "audio_classes": B.get("audio_classes"),
    }


class EmotionReq(BaseModel):
    content: str = Field(min_length=1, max_length=10000)
    input_source: str = "text"
    vocal_prosody: dict | None = None


@app.post("/api/analysis/emotions")
def emotions(req: EmotionReq, authorization: str | None = Header(None)):
    check_key(authorization)
    if B["text_model"] is None:
        # 503 makes the backend use its built-in fallback for text entries
        raise HTTPException(503, "Text model (SoulScribe V8) not installed")
    return text_emotions(req.content)


class ContentReq(BaseModel):
    content: str = Field(min_length=1, max_length=10000)
    primary_emotion: str | None = None
    sentiment_score: float | None = None
    intent: str | None = None
    extracted_themes: list[str] | None = None


def _llm_analysis(req: ContentReq) -> dict:
    """Shared, cached LLM analysis of one text; 503 when the LLM is missing or its answer is unusable."""
    import llm_backend
    if B["llm"] is None:
        raise HTTPException(503, "Local LLM not loaded")
    hint = req.primary_emotion
    if not hint and B["text_model"] is not None:
        try:
            hint = text_emotions(req.content)["primary_state"]
        except Exception:
            hint = None
    try:
        return B["llm"].analyse(req.content, hint)
    except llm_backend.LLMUnavailable as e:
        raise HTTPException(503, str(e))


def _llm_provenance():
    return {"adapter": "sentimed-local", "model": B["llm"].model_id, "is_mock": False}


# Plain `def` routes run in FastAPI's thread pool, so a generation never blocks the event loop.
@app.post("/api/analysis/intent")
def intent(req: ContentReq, authorization: str | None = Header(None)):
    check_key(authorization)
    a = _llm_analysis(req)
    return {"intent": a["intent"], "clarified_to": a["clarified_to"], "triggers": a["triggers"],
            "coping_attempts": a["coping_attempts"], "provenance": _llm_provenance()}


@app.post("/api/analysis/reflection")
def reflection(req: ContentReq, authorization: str | None = Header(None)):
    check_key(authorization)
    a = _llm_analysis(req)
    return {"prompt_text": a["reflection_prompt"],
            "prompt_type": "cbt_positive_reinforcement" if a["cbt_technique"] == "strength_amplification" else "cbt_clarification",
            "cbt_technique_used": a["cbt_technique"], "provenance": _llm_provenance()}


@app.post("/api/analysis/memories")
def memories(req: ContentReq, authorization: str | None = Header(None)):
    check_key(authorization)
    return _llm_analysis(req)["memories"]


class SummaryReq(BaseModel):
    content: str = Field(min_length=1, max_length=10000)
    emotions: list[str] = Field(default_factory=list, max_length=10)


@app.post("/api/analysis/summary")
def summary(req: SummaryReq, authorization: str | None = Header(None)):
    """Short summary + themes of one entry (fallback when the backend has no Gemini)."""
    import llm_backend
    check_key(authorization)
    if B["llm"] is None:
        raise HTTPException(503, "Local LLM not loaded")
    try:
        return {**B["llm"].summarize(req.content, req.emotions), "provenance": _llm_provenance()}
    except llm_backend.LLMUnavailable as e:
        raise HTTPException(503, str(e))


class CompanionEmotion(BaseModel):
    label: str = Field(max_length=60)
    polarity: str = Field(max_length=20)


class CompanionRelated(BaseModel):
    date: str | None = Field(default=None, max_length=40)
    summary: str = Field(max_length=600)
    emotions: list[str] = Field(default_factory=list, max_length=10)


class CompanionTurn(BaseModel):
    text: str = Field(max_length=2000)
    reply: str | None = Field(default=None, max_length=2000)


class CompanionReq(BaseModel):
    content: str = Field(min_length=1, max_length=10000)
    emotions: list[CompanionEmotion] = Field(default_factory=list, max_length=10)
    summary: str = Field(default="", max_length=600)
    themes: list[str] = Field(default_factory=list, max_length=10)
    related: list[CompanionRelated] = Field(default_factory=list, max_length=5)
    history: list[CompanionTurn] = Field(default_factory=list, max_length=6)
    crisis: bool = False


@app.post("/api/analysis/companion")
def companion(req: CompanionReq, authorization: str | None = Header(None)):
    """Reflective message for a journal entry (fallback when the backend has no Gemini)."""
    import llm_backend
    check_key(authorization)
    if B["llm"] is None:
        raise HTTPException(503, "Local LLM not loaded")
    try:
        return {"message": B["llm"].companion(req.model_dump()), "provenance": _llm_provenance()}
    except llm_backend.LLMUnavailable as e:
        raise HTTPException(503, str(e))


class ChatTurn(BaseModel):
    role: str = Field(pattern="^(user|assistant)$")
    content: str = Field(max_length=4000)


class ChatReq(BaseModel):
    message: str = Field(min_length=1, max_length=4000)
    history: list[ChatTurn] = Field(default_factory=list, max_length=12)
    related: list[CompanionRelated] = Field(default_factory=list, max_length=5)
    emotions: list[CompanionEmotion] = Field(default_factory=list, max_length=10)
    crisis: bool = False


@app.post("/api/analysis/chat")
def chat(req: ChatReq, authorization: str | None = Header(None)):
    """AI Companion chat reply (the backend's fallback while the RAG chatbot is offline)."""
    import llm_backend
    check_key(authorization)
    if B["llm"] is None:
        raise HTTPException(503, "Local LLM not loaded")
    try:
        return {"message": B["llm"].chat(req.model_dump()), "provenance": _llm_provenance()}
    except llm_backend.LLMUnavailable as e:
        raise HTTPException(503, str(e))


class EmbedReq(BaseModel):
    texts: list[str] = Field(min_length=1, max_length=64)


@app.post("/api/analysis/embed")
def embed(req: EmbedReq, authorization: str | None = Header(None)):
    """Unit-length sentence vectors (cosine similarity = dot product)."""
    check_key(authorization)
    if B["embedder"] is None:
        raise HTTPException(503, "Embedding model not loaded")
    texts = [str(t)[:4000] for t in req.texts]
    return {"model": B["embedder"].model_id, "dim": B["embedder"].dim, "embeddings": B["embedder"].embed(texts)}


class AskEntry(BaseModel):
    id: str = Field(max_length=200)
    date: str | None = Field(default=None, max_length=40)
    text: str = Field(max_length=10000)
    emotion: str | None = Field(default=None, max_length=60)


class AskReq(BaseModel):
    question: str = Field(min_length=2, max_length=500)
    entries: list[AskEntry] = Field(min_length=1, max_length=12)


@app.post("/api/analysis/ask")
def ask(req: AskReq, authorization: str | None = Header(None)):
    """Answers a question about the user's past from the journal entries the backend retrieved."""
    import llm_backend
    check_key(authorization)
    if B["llm"] is None:
        raise HTTPException(503, "Local LLM not loaded")
    try:
        r = B["llm"].answer(req.question, [e.model_dump() for e in req.entries])
    except llm_backend.LLMUnavailable as e:
        raise HTTPException(503, str(e))
    used = req.entries[:llm_backend.ASK_MAX_ENTRIES]
    return {"answer": r["answer"], "cited_entry_ids": [used[i - 1].id for i in r["cited"]],
            "provenance": _llm_provenance()}


# Plain `def`: ffmpeg + Whisper + WavLM are blocking and can take minutes on long recordings or CPU.
# In the thread pool they no longer stall /health and the text routes while a recording is analysed.
@app.post("/api/analysis/audio")
def analyse_audio(file: UploadFile = File(...), authorization: str | None = Header(None)):
    check_key(authorization)
    if B["audio_model"] is None:
        raise HTTPException(503, "Voice model weights (wavlm_best_weights.pt) not installed")
    data = file.file.read(MAX_UPLOAD_BYTES + 1)
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(413, "Audio file too large")
    raw = TMP_DIR / f"{uuid.uuid4().hex}{Path(file.filename or 'clip').suffix or '.bin'}"
    raw.write_bytes(data)
    wav = None
    try:
        wav = to_wav16k(raw)
        with _AUDIO_LOCK:
            return _analyse_wav(wav)
    finally:
        for p in (raw, wav):
            if p is not None and p.exists():
                p.unlink()


def _analyse_wav(wav: Path) -> dict:
    """Voice + text analysis of one 16 kHz WAV. Caller holds _AUDIO_LOCK."""
    _last_audio.update(logits=None, windows=0, seconds=0.0, raw_seconds=None)

    if B["text_model"] is not None and B["asr"] is not None:
        # the team's exact fusion rule; it runs Whisper itself, so it is not transcribed twice
        r = fusion.analyse_recording(B, str(wav))
        r["voice_scores"] = voice_scores_from_last()
        scores = r["fused_scores"] or r["voice_scores"] or {}
        conf = max(scores.values()) if scores else None
        sentiment = sentiment_from(scores)
    else:
        transcript = B["asr"](str(wav))["text"].strip() if B["asr"] else ""
        r = audio_only(wav, transcript)
        conf, sentiment = r.pop("_confidence"), r.pop("_sentiment")

    primary = r["emotion"]
    return {
        **r,
        "voice_seconds_analysed": _last_audio["seconds"],
        "voice_windows": _last_audio["windows"],
        # same shape the backend stores as journal_entry.detected_emotions
        "detected_emotions": {
            "primary_state": primary,
            "confidence": round(float(conf if conf is not None else 0.0), 4),
            "sentiment_score": sentiment,
            "all_28_states": {e["label"]: e["score"] for e in r["fine_grained_emotions"]},
            "fusion": {k: r[k] for k in ("decision", "text_says", "voice_says", "voice_raw")},
            "provenance": {"adapter": "sentimed-local",
                           "model": f"wavlm-large+{B.get('text_model_name')}" if B["text_model"] else "wavlm-large",
                           "is_mock": False},
        },
    }
