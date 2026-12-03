"""
Local LLM for the parts of journal analysis the emotion models do not cover:
  - intent      (what the entry is about, triggers, coping attempts)
  - reflection  (one CBT-aligned follow-up question)
  - memories    (short, durable facts worth remembering about the user)

Runs fully on this machine (default Qwen/Qwen2.5-1.5B-Instruct, Apache-2.0), so journal text never
leaves it. One generation produces all three parts as JSON; the result is cached per text, so the
backend's three separate calls for one journal entry cost a single generation.

Anything unusable (invalid JSON, labels outside the allowed lists, empty fields) raises
LLMUnavailable -> HTTP 503 -> the backend uses its built-in rules for that call. Safety/crisis
detection is deliberately NOT done here: it stays rule-based in the backend.
"""
import hashlib
import json
import logging
import re
import threading
from collections import OrderedDict

import torch

log = logging.getLogger("sentimed.llm")

INTENTS = [
    "work_stress", "academic_anxiety", "interpersonal_conflict", "family_concerns", "health_worry",
    "loneliness", "grief_loss", "self_esteem", "sleep_issues", "financial_stress",
    "positive_experience", "general_reflection",
]
CBT_TECHNIQUES = [
    "cognitive_reappraisal", "behavioral_activation", "strength_amplification", "cognitive_exploration",
    "self_compassion", "problem_solving", "grounding",
]
MEMORY_TYPES = ["trigger", "coping_pattern", "relationship", "goal", "preference", "life_event", "health"]

SYSTEM_PROMPT = f"""You analyse private wellbeing journal entries for a CBT-informed reflection app.
You are not a therapist and never diagnose. Reply with ONE JSON object and nothing else, with keys:
- "intent": the main topic, one of {INTENTS}.
  Work, job, manager, deadlines -> work_stress. Exams, study, grades -> academic_anxiety.
  Arguments with friends/partner/roommate -> interpersonal_conflict. A death -> grief_loss.
  A clearly good day -> positive_experience. Use general_reflection only if nothing else fits.
- "clarified_to": short snake_case summary of what the writer is dealing with.
- "triggers": up to 3 snake_case CAUSES of difficult feelings named in the text (not feelings, not good things). [] if none.
- "coping_attempts": up to 3 snake_case things the writer DID to feel better (e.g. exercise, talking_to_friend, breathing). [] if none.
- "reflection_prompt": ONE warm, open, non-judgemental question (max 30 words), second person, about this entry.
- "cbt_technique": one of {CBT_TECHNIQUES}. Good day -> strength_amplification; loss or self-criticism ->
  self_compassion; overload -> problem_solving; harsh or catastrophic thoughts -> cognitive_reappraisal;
  low energy or withdrawal -> behavioral_activation; panic or racing thoughts -> grounding.
- "memories": 1-2 things worth remembering about the writer for future reflections: what stresses them (trigger),
  what helps them (coping_pattern), important people (relationship), goals, or life events. Third person starting
  with "The user", factual, never advice or judgement, each {{"text", "type": one of {MEMORY_TYPES},
  "score": 0.0-1.0 importance}}. Use [] only when the entry says nothing about the writer's life or feelings.
Use only what the entry says. Never put names, places, phone numbers or emails in memories."""

FEW_SHOT_USER = 'Journal entry:\n"""\nI have my chemistry final on Friday and I keep thinking I will fail. Called my sister and did some breathing which helped a bit.\n"""\n(The emotion model detected: nervousness.)'
FEW_SHOT_ASSISTANT = json.dumps({
    "intent": "academic_anxiety", "clarified_to": "fear_of_failing_upcoming_exam",
    "triggers": ["upcoming_final_exam"], "coping_attempts": ["talking_to_family", "breathing"],
    "reflection_prompt": "When the thought 'I will fail' shows up, what evidence do you have for and against it?",
    "cbt_technique": "cognitive_reappraisal",
    "memories": [{"text": "The user feels strong anxiety before exams.", "type": "trigger", "score": 0.8},
                 {"text": "The user finds talking to family and breathing exercises helpful.", "type": "coping_pattern", "score": 0.7}],
})


# Small LLMs are good at writing but weak at picking a category. When the LLM falls back to
# "general_reflection", clear keyword cues decide the topic instead; the topic then fixes a
# consistent CBT technique. The question, triggers, coping and memories stay the LLM's.
INTENT_CUES = [
    ("work_stress", r"\b(work|job|boss|manager|deadlines?|office|shift|colleague|coworker|client)\b"),
    ("academic_anxiety", r"\b(exams?|study|studying|test|grades?|assignment|semester|class|college|university)\b"),
    ("grief_loss", r"\b(passed away|passed|died|death|funeral|grief|miss (him|her|them))\b"),
    ("interpersonal_conflict", r"\b(argued|argument|fight|fought|snapped at|conflict|yelled)\b"),
    ("family_concerns", r"\b(mom|mum|dad|parents?|family|brother|sister)\b"),
    ("loneliness", r"\b(lonely|alone|isolated|no one|nobody)\b"),
    ("sleep_issues", r"\b(insomnia|can'?t sleep|couldn'?t sleep|no sleep|sleepless)\b"),
    ("health_worry", r"\b(sick|ill|pain|doctor|hospital|symptoms?)\b"),
    ("financial_stress", r"\b(money|rent|bills?|debt|loan|salary)\b"),
]
TECHNIQUE_FOR_INTENT = {
    "positive_experience": "strength_amplification",
    "grief_loss": "self_compassion",
    "self_esteem": "self_compassion",
    "work_stress": "problem_solving",
    "financial_stress": "problem_solving",
    "academic_anxiety": "cognitive_reappraisal",
    "interpersonal_conflict": "cognitive_reappraisal",
    "loneliness": "behavioral_activation",
    "sleep_issues": "grounding",
    "health_worry": "grounding",
}


def _words(snake: str) -> str:
    return snake.replace("_", " ").strip()


def derived_memories(triggers: list[str], coping: list[str]) -> list[dict]:
    """The small LLM often leaves "memories" empty even when it found triggers and coping steps.
    Those fields are its own analysis of the entry, so they are turned into memories here."""
    out = []
    if coping:
        steps = " and ".join(_words(c) for c in coping[:2])
        out.append({"text": f"The user finds {steps} helpful.", "type": "coping_pattern", "score": 0.6})
    if triggers:
        out.append({"text": f"The user's difficult feelings are linked to {_words(triggers[0])}.", "type": "trigger", "score": 0.6})
    return out


def refine(result: dict, content: str) -> dict:
    lowered = content.lower()
    if not result["memories"]:
        result = {**result, "memories": derived_memories(result["triggers"], result["coping_attempts"])}
    if result["intent"] == "general_reflection":
        for intent, pattern in INTENT_CUES:
            if re.search(pattern, lowered):
                result = {**result, "intent": intent}
                break
    technique = TECHNIQUE_FOR_INTENT.get(result["intent"])
    if technique:
        result = {**result, "cbt_technique": technique}
    return result


ASK_MAX_ENTRIES = 6
ASK_CHARS_PER_ENTRY = 700
ASK_MAX_NEW_TOKENS = 220
ASK_SYSTEM_PROMPT = """You help a person look back at their own private wellbeing journal.
You get numbered journal entries they wrote and a question from them. Answer in 2-5 short, warm
sentences, speaking to them as "you". Use ONLY what the entries say. When several entries are relevant,
cover each of them briefly (with its date) instead of only the first, and answer every part of the
question. Cite the entries you used like [1] or [2]. If the entries do not answer the question, say so honestly
in one sentence. Never diagnose, never give medical advice, never invent events, people or dates."""


# SoulScribe pipeline (used when Gemini is not configured or fails). Short outputs keep it fast.
SUMMARY_MAX_NEW_TOKENS = 90
SUMMARY_SYSTEM_PROMPT = """You summarise one private journal entry so similar entries can be found later.
Reply with ONE JSON object and nothing else: {"summary": "...", "themes": ["...", "..."]}.
summary: 1-2 sentences (max 40 words) on what the writer is going through, written about "the writer".
No names, places, phone numbers or emails. themes: 2-4 short lowercase phrases naming life areas or
inner struggles (e.g. "work deadlines", "self-doubt"), not bare emotion words."""

COMPANION_MAX_NEW_TOKENS = 150
COMPANION_SYSTEM_PROMPT = """You are SoulScribe, a warm journaling companion. You are not a therapist: never diagnose.
Write the short message the writer reads after their journal entry, speaking to them as "you".
- Reflect back the detected emotions in plain words and what they are about (the themes). Be specific to THIS entry.
- If an earlier entry listed is clearly about the same situation, mention it in one short clause with its date.
  Never invent details.
- Do NOT give advice or tips. No cliches or proverbs ("every failure is a step to success", "you've got this",
  "keep calm"), no pet names, no exclamation marks, no emojis, no lists.
- 2-4 sentences. End with ONE gentle open question about their feelings or what matters to them."""

# Worked example: small models copy the style of an example far better than they follow rules
COMPANION_FEW_SHOT_USER = (
    "Earlier entries with similar themes:\n"
    "- 3 Nov 2026: The writer felt crushed by a project deadline and stayed up late. (felt: nervousness)\n"
    'Current entry:\n"""\nMy manager added two more deadlines today. I barely slept and snapped at my roommate, '
    'which I feel bad about.\n"""\n'
    "Detected emotions: annoyance (negative), remorse (negative), nervousness (negative)\n"
    "Themes: work deadlines, sleep, roommate conflict")
COMPANION_FEW_SHOT_ASSISTANT = (
    "It sounds like the pressure at work has been building, and with so little sleep it spilled over into that moment "
    "with your roommate. The regret you feel shows how much that relationship matters to you, a lot like the deadline "
    "crunch you wrote about on 3 Nov that left you stretched thin. What do you think you needed most in that moment?")


# AI Companion chat when the RAG chatbot is offline: a conversation, not a journal-entry reflection,
# so unlike COMPANION_SYSTEM_PROMPT it answers the question and may give everyday suggestions.
CHAT_MAX_NEW_TOKENS = 180
CHAT_MAX_HISTORY = 6
# Worked examples: the small model follows the length and plain style of these far better than rules
CHAT_FEW_SHOT = [
    {"role": "user", "content": "Any tips for when I can't stop overthinking at night?"},
    {"role": "assistant", "content": (
        "That loop of thoughts at night can be really draining. One thing that helps many people is writing the "
        "worries down before bed, so they feel parked for tomorrow. Slow breathing, with the out-breath longer than "
        "the in-breath, can also settle the body. Which of those feels easier to try tonight?")},
    {"role": "user", "content": "I argued with my brother today."},
    {"role": "assistant", "content": (
        "That sounds upsetting, especially with someone so close to you. Arguments with family often stay with us "
        "for the rest of the day. What part of it is weighing on you most right now?")},
]
CHAT_SYSTEM_PROMPT = """You are SoulScribe, a warm wellbeing companion inside a private journaling app.
You are not a therapist or a doctor: never diagnose and never talk about medicines or doses.
- Reply directly to the person's latest message, speaking to them as "you", and stay consistent with the conversation so far.
- If they ask for ideas or tips, give 2-3 short, practical, everyday suggestions in plain sentences.
- If they ask about their past or their journal, use ONLY the journal entries listed below and mention their dates.
  If none are listed or they do not answer it, say honestly that you cannot find that in their journal yet.
- Never invent details about their life or situation that they did not tell you.
- 2-5 sentences in one short paragraph. Plain text: no lists, no numbering, no bold, no headings.
  No pet names, no emojis, no exclamation marks, no cliches ("you've got this", "it's completely normal").
  You may end with one gentle question."""


class LLMUnavailable(Exception):
    pass


class PriorityLock:
    """One generation at a time, but a user waiting on the screen (summary, reflection, ask) goes
    before background work (intent/memories analysis): background callers wait while any
    interactive caller is queued. A generation already running is never interrupted."""

    def __init__(self):
        self._cond = threading.Condition()
        self._busy = False
        self._waiting_interactive = 0

    def _acquire(self, interactive: bool):
        with self._cond:
            if interactive:
                self._waiting_interactive += 1
            try:
                while self._busy or (not interactive and self._waiting_interactive > 0):
                    self._cond.wait()
                self._busy = True
            finally:
                if interactive:
                    self._waiting_interactive -= 1

    def _release(self):
        with self._cond:
            self._busy = False
            self._cond.notify_all()

    class _Guard:
        def __init__(self, lock, interactive):
            self.lock, self.interactive = lock, interactive

        def __enter__(self):
            self.lock._acquire(self.interactive)

        def __exit__(self, *exc):
            self.lock._release()

    def interactive(self):
        return self._Guard(self, True)

    def background(self):
        return self._Guard(self, False)


def _snake(s, max_len=60):
    s = re.sub(r"[^a-z0-9]+", "_", str(s).lower()).strip("_")
    return s[:max_len]


def _str_list(v, limit=3):
    if not isinstance(v, list):
        return []
    out = []
    for x in v:
        x = _snake(x)
        if x and x not in out:
            out.append(x)
    return out[:limit]


def _first_json_object(text):
    start = text.find("{")
    if start < 0:
        raise ValueError("no JSON object")
    depth, in_str, esc = 0, False, False
    for i in range(start, len(text)):
        ch = text[i]
        if in_str:
            if esc:
                esc = False
            elif ch == "\\":
                esc = True
            elif ch == '"':
                in_str = False
        elif ch == '"':
            in_str = True
        elif ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return json.loads(text[start:i + 1])
    raise ValueError("unterminated JSON object")


def validate(raw: dict) -> dict:
    """Normalises the model's JSON; raises ValueError if the essentials are missing or invalid."""
    intent = _snake(raw.get("intent", ""))
    if intent not in INTENTS:
        # an invented label: let the keyword cues in refine() pick the topic instead of failing
        log.info("LLM intent '%s' not on the list; using keyword cues", intent)
        intent = "general_reflection"
    prompt = str(raw.get("reflection_prompt", "")).strip().strip('"')
    if len(prompt) < 10 or "?" not in prompt:
        raise ValueError("reflection_prompt missing or not a question")
    prompt = prompt[: prompt.rfind("?") + 1]  # cut anything after the question
    technique = _snake(raw.get("cbt_technique", ""))
    if technique not in CBT_TECHNIQUES:
        technique = "cognitive_exploration"
    memories = []
    for m in raw.get("memories", []) if isinstance(raw.get("memories"), list) else []:
        if not isinstance(m, dict):
            continue
        text = str(m.get("text", "")).strip()
        mtype = _snake(m.get("type", ""))
        try:
            score = float(m.get("score", 0.5))
        except (TypeError, ValueError):
            score = 0.5
        # memories are third-person facts; drop first-person text, advice and judgements
        lowered = text.lower()
        if re.match(r"^(i|i'm|i am|my|you|your)\b", lowered) or re.search(r"\b(should|unproductive|need to)\b", lowered):
            continue
        # never store anything about masked personal data (placeholders like <EMAIL>, contact details)
        if "<" in text or re.search(r"\b(e-?mail|phone|number|address|aadhaar|ssn)\b", lowered):
            continue
        if 8 <= len(text) <= 240 and mtype in MEMORY_TYPES:
            memories.append({"text": text, "type": mtype, "score": round(min(1.0, max(0.0, score)), 2)})
    return {
        "intent": intent,
        "clarified_to": _snake(raw.get("clarified_to", "")) or intent,
        "triggers": _str_list(raw.get("triggers")),
        "coping_attempts": _str_list(raw.get("coping_attempts")),
        "reflection_prompt": prompt,
        "cbt_technique": technique,
        "memories": memories[:2],
    }


class LocalLLM:
    def __init__(self, model_id: str, device: str | None = None, max_new_tokens: int = 320, cache_size: int = 256):
        from transformers import AutoModelForCausalLM, AutoTokenizer

        if device is None:
            device = "cuda" if torch.cuda.is_available() else ("mps" if torch.backends.mps.is_available() else "cpu")
        dtype = torch.float16 if device in ("cuda", "mps") else torch.float32
        self.model_id = model_id
        self.device = device
        self.max_new_tokens = max_new_tokens
        self.tokenizer = AutoTokenizer.from_pretrained(model_id)
        self.model = AutoModelForCausalLM.from_pretrained(model_id, torch_dtype=dtype).to(device).eval()
        self._lock = PriorityLock()            # one generation at a time (GPU memory, MPS stability)
        self._cache: OrderedDict[str, dict] = OrderedDict()
        self._cache_size = cache_size
        log.info("Local LLM loaded: %s on %s (%s)", model_id, device, dtype)

    def _generate(self, user_text: str) -> str:
        return self._chat([
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": FEW_SHOT_USER},
            {"role": "assistant", "content": FEW_SHOT_ASSISTANT},
            {"role": "user", "content": user_text},
        ], self.max_new_tokens)

    def _chat(self, messages: list[dict], max_new_tokens: int) -> str:
        prompt = self.tokenizer.apply_chat_template(messages, tokenize=False, add_generation_prompt=True)
        inputs = self.tokenizer(prompt, return_tensors="pt").to(self.device)
        with torch.no_grad():
            out = self.model.generate(
                **inputs, max_new_tokens=max_new_tokens, do_sample=False,
                repetition_penalty=1.05, pad_token_id=self.tokenizer.eos_token_id,
            )
        return self.tokenizer.decode(out[0, inputs["input_ids"].shape[1]:], skip_special_tokens=True)

    def answer(self, question: str, entries: list[dict]) -> dict:
        """'Chat with your past': answers a question from the retrieved journal entries only.

        entries: [{date, text, emotion}] in relevance order, numbered [1]..[n] in the prompt.
        Returns {answer, cited: [1-based entry numbers]}; raises LLMUnavailable if unusable."""
        question = question.strip()[:500]
        blocks = []
        for i, e in enumerate(entries[:ASK_MAX_ENTRIES], start=1):
            emo = f", feeling: {e['emotion']}" if e.get("emotion") else ""
            blocks.append(f"[{i}] ({e.get('date') or 'undated'}{emo})\n{str(e.get('text', ''))[:ASK_CHARS_PER_ENTRY]}")
        user = "Journal entries:\n\n" + "\n\n".join(blocks) + f"\n\nQuestion: {question}"
        with self._lock.interactive():
            text = self._chat([{"role": "system", "content": ASK_SYSTEM_PROMPT},
                               {"role": "user", "content": user}], ASK_MAX_NEW_TOKENS)
        text = text.strip().strip('"').strip()
        if len(text) < 15:
            raise LLMUnavailable("answer too short")
        n = len(blocks)
        cited = sorted({int(m) for m in re.findall(r"\[(\d{1,2})\]", text) if 1 <= int(m) <= n})
        text = re.sub(r"\[(\d{1,2})\]", lambda m: m.group(0) if 1 <= int(m.group(1)) <= n else "", text)
        return {"answer": text[:1500], "cited": cited}

    def summarize(self, content: str, emotions: list[str]) -> dict:
        """{summary, themes} for one entry; raises LLMUnavailable if unusable."""
        user = (f'Journal entry:\n"""\n{content.strip()[:3000]}\n"""\n'
                f'Detected emotions: {", ".join(emotions) or "unknown"}')
        with self._lock.interactive():
            text = self._chat([{"role": "system", "content": SUMMARY_SYSTEM_PROMPT},
                               {"role": "user", "content": user}], SUMMARY_MAX_NEW_TOKENS)
        try:
            raw = _first_json_object(text)
        except (ValueError, json.JSONDecodeError):
            # small models sometimes answer in plain text: keep it as the summary
            raw = {"summary": text, "themes": []}
        summary = re.sub(r"\s+", " ", str(raw.get("summary", ""))).strip().strip('"')
        if len(summary) < 10:
            raise LLMUnavailable("summary too short")
        themes = [str(t).strip().lower()[:40] for t in raw.get("themes", []) if isinstance(t, str) and t.strip()]
        return {"summary": summary[:400], "themes": themes[:4]}

    def companion(self, req: dict) -> str:
        """Reflective message for one entry (SoulScribe pipeline); raises LLMUnavailable if unusable."""
        parts = []
        for h in req.get("history", [])[-2:]:
            parts.append(f"Writer earlier: {h.get('text', '')}")
            if h.get("reply"):
                parts.append(f"You replied: {h['reply']}")
        related = req.get("related", [])[:3]
        if related:
            parts.append("Earlier entries with similar themes:")
            parts += [f"- {r.get('date')}: {r.get('summary')} (felt: {', '.join(r.get('emotions', []))})" for r in related]
        emotions = ", ".join(f"{e['label']} ({e['polarity']})" for e in req.get("emotions", [])) or "unclear"
        parts.append(f'Current entry:\n"""\n{req["content"][:3000]}\n"""')
        parts.append(f"Detected emotions: {emotions}")
        if req.get("summary"):
            parts.append(f"Summary: {req['summary']}")
        if req.get("themes"):
            parts.append(f"Themes: {', '.join(req['themes'])}")
        if req.get("crisis"):
            parts.append("IMPORTANT: the writer may be unsafe. Gently but clearly encourage them to contact someone "
                         "they trust, their care team or a crisis line now.")
        with self._lock.interactive():
            text = self._chat([{"role": "system", "content": COMPANION_SYSTEM_PROMPT},
                               {"role": "user", "content": COMPANION_FEW_SHOT_USER},
                               {"role": "assistant", "content": COMPANION_FEW_SHOT_ASSISTANT},
                               {"role": "user", "content": "\n".join(parts)}], COMPANION_MAX_NEW_TOKENS)
        text = re.sub(r"^\s*(soulscribe|assistant)\s*:\s*", "", text.strip(), flags=re.I).strip().strip('"')
        if "?" in text:
            text = text[: text.rfind("?") + 1]  # end on the question, drop any trailing fragment
        if len(text) < 20:
            raise LLMUnavailable("reflection too short")
        return text[:1200]

    def chat(self, req: dict) -> str:
        """AI Companion reply to one chat message (used while the RAG chatbot is offline).

        req: {message, history: [{role, content}] oldest first, related: [{date, summary, emotions}],
              emotions: [{label, polarity}], crisis}. Raises LLMUnavailable if unusable."""
        system = CHAT_SYSTEM_PROMPT
        related = req.get("related", [])[:3]
        if related:
            system += "\n\nJournal entries that may relate to this message:\n" + "\n".join(
                f"- {r.get('date') or 'an earlier day'}: {r.get('summary', '')}"
                + (f" (felt: {', '.join(r.get('emotions', []))})" if r.get("emotions") else "")
                for r in related)
        else:
            system += "\n\nNo journal entries relate to this message."
        emotions = ", ".join(e["label"] for e in req.get("emotions", []))
        if emotions:
            system += f"\nThe person's latest message sounds like: {emotions}."
        if req.get("crisis"):
            system += ("\nIMPORTANT: the person may be unsafe. Gently but clearly encourage them to contact someone "
                       "they trust, their care team or a crisis line now.")
        messages = [{"role": "system", "content": system}, *CHAT_FEW_SHOT]
        for h in req.get("history", [])[-CHAT_MAX_HISTORY:]:
            if h.get("role") in ("user", "assistant") and str(h.get("content", "")).strip():
                messages.append({"role": h["role"], "content": str(h["content"])[:1500]})
        messages.append({"role": "user", "content": str(req["message"])[:3000]})
        with self._lock.interactive():
            text = self._chat(messages, CHAT_MAX_NEW_TOKENS)
        text = re.sub(r"^\s*(soulscribe|assistant)\s*:\s*", "", text.strip(), flags=re.I).strip().strip('"')
        # The chat shows plain text: drop markdown that slipped through and fold list items into sentences
        text = re.sub(r"\*\*|__|^#+\s*", "", text, flags=re.M)
        text = re.sub(r"^\s*(?:\d+[.)]|[-*•])\s+", "", text, flags=re.M)
        text = re.sub(r"\s*\n\s*", " ", text).strip()
        # A reply cut off by the token limit: end on the last full sentence
        if text and text[-1] not in ".?!" and re.search(r"[.?!]", text):
            text = text[: max(text.rfind(c) for c in ".?!") + 1]
        if len(text) < 10:
            raise LLMUnavailable("chat reply too short")
        return text[:1500]

    def analyse(self, content: str, emotion_hint: str | None = None) -> dict:
        """Intent + reflection + memories for one text. Cached by text; raises LLMUnavailable."""
        content = content.strip()[:4000]
        key = hashlib.sha256(content.encode()).hexdigest()
        with self._lock.background():
            if key in self._cache:
                self._cache.move_to_end(key)
                return self._cache[key]
            user = f"Journal entry:\n\"\"\"\n{content}\n\"\"\""
            if emotion_hint:
                user += f"\n(The emotion model detected: {emotion_hint}.)"
            last_err = None
            for attempt in range(2):  # one retry with a nudge if the first answer is unusable
                text = self._generate(user if attempt == 0 else user + "\nReturn only valid JSON.")
                try:
                    result = refine(validate(_first_json_object(text)), content)
                    break
                except (ValueError, json.JSONDecodeError) as e:
                    last_err = e
                    log.warning("LLM output rejected (attempt %d): %s", attempt + 1, e)
            else:
                raise LLMUnavailable(f"LLM output unusable: {last_err}")
            self._cache[key] = result
            if len(self._cache) > self._cache_size:
                self._cache.popitem(last=False)
            return result
