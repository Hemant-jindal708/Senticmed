# SentiMed: demo video script

Total ≈ 6 minutes: 1 minute of slides, then the recorded walkthrough (5 min 06 s, eight clips).
Clips: `e2e/artifacts/demo/01-…mp4` … `08-…mp4`; all eight joined: `e2e/artifacts/demo/sentimed-demo-full.mp4`.
Times below are positions in the final edit (slides first). Each clip already has a few seconds of quiet
"hold" on the important screens, so the narration fits without speeding up.

Demo person: **Maya Sharma**, a student, with four weeks of journal entries (exam stress → a bad day →
a weekend trip → recovery). Her doctor is **Dr. Ananya Rao**. All emotions you see were computed by the
models; nothing is typed in by hand.

---

## 0:00–0:30 · Opening slide: the problem and what SentiMed does

**On screen:** title slide "SentiMed: an AI journal that understands how you feel", with three icons: journal, voice, doctor.

**Say:**
> Many people find it hard to put their feelings into words, and their therapist only sees them for an hour a week.
> SentiMed is a private journal you can write in or talk to. AI models read the emotions in your words and your voice,
> ask you a helpful follow-up question, let you search your own past, and, if you choose, share what matters with your doctor.
> It is a support tool, not a replacement for professional care.

## 0:30–1:00 · Architecture slide

**Slide outline (one diagram, left to right):**
1. **Frontend:** React web app for patients, doctors and admins (browser).
2. **Backend:** Node/Express API with Firebase sign-in and the Firestore database. It checks roles and consent on every request and removes personal details (emails, phone numbers) before any AI sees the text.
3. **Model service** (Python, runs locally on the GPU; journal text never leaves the machine):
   - **SoulScribe V8**: our text-emotion model (RoBERTa-large + BiGRU), 27 fine-grained emotions → 6 core emotions
   - **WavLM**: voice-emotion model, 7 emotions from the tone of voice
   - **Whisper**: speech-to-text
   - **Fusion**: 70% words + 30% voice; the words decide alone if the voice is neutral
   - **Local LLM** (Qwen 2.5): topic, triggers, a CBT question, memories, and answers about your past
   - **Embeddings** (MiniLM): search the journal by meaning
4. Safety check: crisis phrases always raise a high-severity flag (rule-based, never left to the LLM).

**Say:**
> The browser talks only to our backend, which checks who you are and what you may see. Text is cleaned of personal details and
> sent to our model service, which runs entirely on this computer: our own text-emotion model SoulScribe, a voice-emotion model,
> speech-to-text, and a small local language model. Crisis detection is a fixed rule, so it can never be talked out of raising an alert.

---

## 1:00–1:30 · Clip 01: Sign in and dashboard (30 s)

**On screen:** the login page; Maya's email and password are typed in; the patient dashboard (wellness score, number of reflections, mood of the week, recent entries); a slow scroll.

**Say:**
> Maya signs in. Her dashboard summarises four weeks of journaling: a wellness score, her mood over the week, and her latest entries.
> Every number here is calculated from her own entries, which the AI models analysed.

## 1:30–2:07 · Clip 02: Writing a journal entry (37 s)

**On screen:** Journal page; Maya picks "Anxious" and types *"I'm really nervous about my job interview on Monday…"*; Save. The new card shows **AI detected: Nervousness 93%**, fine-grained chips, then **Show model scores** opens the 6 core emotions (Fear 84%); topic and trigger tags; the **CBT prompt**.

**Say:**
> She writes a short entry. SoulScribe, our text model, picks out nervousness at 93% from 27 possible emotions, and maps it to the six core emotions: mostly fear.
> The language model tags the topic and the trigger, the job interview, and asks one gentle CBT-style question to help her think it through.

## 2:07–2:42 · Clip 03: Voice entry and fusion (35 s)

**On screen:** "Speak" mode; the recorder runs for a few seconds; "Analyse & Save". The card shows the transcript *"I feel so alone today…"*, **AI detected: Sadness**, badges **Voice: Anger** and **Words: Sadness**, the line *"Your voice and your words differed; your words were weighted more (70/30)"*, then the two score panels: voice tone (7 emotions) and fused result.

**Say:**
> Now a voice entry. Whisper turns the speech into text, SoulScribe reads the words, and WavLM listens to the tone of voice.
> Here they disagree: the words are sad, but the voice sounds angry. The fusion rule trusts the words more, 70 to 30, so the final emotion is sadness, and the app explains why.
> The recording itself is never stored.

*(Honest note if asked: the demo voice is a computer text-to-speech voice, which the voice model tends to hear as angry.)*

## 2:42–3:06 · Clip 04: Mood & Insights (24 s)

**On screen:** 7-day sentiment line; **Emotion Scoreboard** (27-label counts across 25 entries); patterns such as *#trip entries 33 points above average*; **Remembered Patterns** with "Fits me / Doesn't fit".

**Say:**
> Insights turns the entries into patterns: her mood over the week, which emotions come up most often, and which topics lift or lower her mood. Trips with friends clearly help.
> The app also remembers things about her, like what helps her cope, and she can tell it whether each one fits.

## 3:06–3:55 · Clip 05: Chat with your past (49 s)

**On screen:** "When was I anxious about exams?" is typed; the answer names the date of her chemistry midterm worry; the matching entries are listed with dates, emotions and match scores. Second question: "What helped me feel better?"

**Say:**
> Chat with your past lets Maya ask questions about her own journal in plain words. The search works by meaning, not exact words, and only ever looks at her entries.
> The local language model answers only from what she wrote, and shows the entries it used, so she can check it.
> She asks what helped her feel better, and it points to calling her sister, short walks and breathing exercises, and time with friends.

## 3:55–4:31 · Clip 06: Companion, appointment, messages, sign out (36 s)

**On screen:** AI Companion; Maya types *"I've been feeling overwhelmed with work and studies this week."*; the reply is a CBT question; Appointments shows a **confirmed** video consultation with Dr. Ananya Rao; Care Team Messages shows the doctor's message; Maya signs out.

**Say:**
> The AI companion responds with a reflective question rather than advice. If someone writes about wanting to die, it replies with crisis-line information instead.
> Maya also has a confirmed video appointment with her doctor and a secure message thread with her.

## 4:31–5:29 · Clip 07: Doctor portal (58 s)

**On screen:** Dr. Ananya Rao signs in on the Doctor tab; the Clinical Dashboard lists Maya; **Doctor Safety Center** shows an **urgent safety alert** from 9 Nov; the doctor types a follow-up note and confirms it as reviewed; **Shared Journals** shows only the entries Maya chose to share; Appointments; sign out.

**Say:**
> Doctors see a patient only if the patient has given consent. On Maya's worst day, her entry contained crisis language, so the system raised an urgent alert for her doctor.
> The alert contains no journal text. The doctor documents the follow-up and marks it reviewed.
> In Shared Journals she sees only the entries Maya chose to share, with the AI's emotion tags, to prepare for their session.

## 5:29–6:06 · Clip 08: Admin portal (37 s)

**On screen:** the admin signs in on the Admin tab; the **System Administrator Hub** with platform numbers and the **AI Model Service** status; Users & Roles; Audit & Security Logs (role changes); sign out.

**Say:**
> Administrators manage accounts and roles, and can see at a glance whether the AI models are running.
> Every role change is written to an audit log. Administrators cannot read anyone's journal.

## Closing line (over the last frame or a final slide)

> SentiMed combines our own emotion models for text and voice with a private, local language model, wrapped in consent and safety rules,
> to help people understand their feelings and give their care team the right signals at the right time.
