# SentiMed: what can be shown (evaluation demo, 28 Nov 2026)

Checked end to end on this machine: live Firebase project, backend API, local model service
(RTX 4060 laptop GPU), demo accounts from `npm run demo:seed`. "In video" = in the recorded walkthrough.

**AI legend:** **ST** SoulScribe V8 text emotion (27 labels + 6 core) · **WV** WavLM voice emotion ·
**FU** voice + text fusion (0.7 / 0.3) · **WH** Whisper speech-to-text · **LLM** local Qwen2.5-1.5B
(intent, triggers, coping, CBT question, memories, answers) · **EM** MiniLM sentence embeddings ·
**RULE** built-in rules (no ML) · **—** no AI involved

## Patient

| Feature | Works end to end | AI used | In video |
|---|---|---|---|
| Sign in (Firebase Auth, role from server claim) | ✅ | — | 01 |
| Onboarding wizard with wellness + safety screening (risk computed on the server) | ✅ | RULE | no (demo account is already onboarded) |
| Dashboard: wellness score, entry count, weekly mood line, recent entries | ✅ computed from the real entries | ST (via entries) | 01 |
| Typed journal entry: PII scrubbed, 27 fine-grained + 6 core emotions, topic/trigger/coping tags, CBT question | ✅ | ST, LLM, RULE (PII, safety) | 02 |
| Voice journal: record in the browser → transcript → voice + words emotions → fused result + "agree / conflict / voice neutral" explanation; audio never stored | ✅ | WH, WV, ST, FU, LLM | 03 |
| Edit / delete / share-with-doctor toggle on entries | ✅ (edits are re-analysed) | ST, LLM | partly (share badge visible) |
| Mood & Insights: 7-day sentiment line, Emotion Scoreboard (27 labels over all entries), tag + weekday patterns, words-vs-voice comparison | ✅ | ST, WV (via entries) | 04 |
| Remembered Patterns (memories) with "Fits me / Doesn't fit" feedback | ✅ | LLM | 04 |
| Chat with your past: question → semantic search over own entries → grounded answer + matching entries | ✅ | EM, LLM | 05 |
| AI Companion: CBT question for what you type (or say, via mic) + crisis-line reply for crisis language | ✅ | ST, LLM, RULE; WH for mic | 06 |
| Appointments: request → doctor confirms → "Join Video Call" (Jitsi link) | ✅ | — | 06 (confirmed appointment) |
| Care Team Messages, Reminders (doctor's care instructions), Doctor Consultations, Activity History | ✅ | — | 06 (messages) |
| Safety: crisis language in an entry → high severity → patient sees crisis-line notice, consented doctor gets an alert | ✅ | RULE (crisis phrases) + ST | 07 (doctor side; seeded entry) |
| Sandbox mode (offline, no backend): journal, insights, Chat with your past (keyword) with demo data | ✅ | mock / keyword only | no (backup plan) |

## Doctor ("therapist")

| Feature | Works end to end | AI used | In video |
|---|---|---|---|
| Clinical Dashboard with consenting patients | ✅ | ST (via entries) | 07 |
| Doctor Safety Center: urgent alert → document follow-up → resolve (alert never contains journal text) | ✅ | RULE | 07 |
| Shared Journals: only entries the patient shared, only with active consent | ✅ | ST, LLM (shown on entries) | 07 |
| Appointments (confirm / propose new time), Consultations, Care Instructions, Secure Messaging, Patient Roster | ✅ | — | 07 (appointments) |

## Admin

| Feature | Works end to end | AI used | In video |
|---|---|---|---|
| Admin Dashboard incl. AI Model Service card (which models are live) | ✅ | — | 08 |
| Users & Roles (promote to doctor/admin; sessions revoked, audited) | ✅ | — | 08 |
| Audit & Security Logs | ✅ | — | 08 |
| Doctor Management, Clinic Network, Admin Safety Center (alerts with no consented doctor) | ✅ | — | no (time) |

## Left out of the demo, and why

| Item | Why |
|---|---|
| Google Fit dashboard (patient) and Patient Wellness (doctor) | Code is done, but no Google OAuth client is configured (`GOOGLE_FIT_CLIENT_ID` is empty), so no account can connect; the pages only show "not connected". |
| Profile → "Pair Device" wearable switch | Only flips a value in the browser; nothing is synced. |
| Urgent safety screen after a high-risk onboarding | Its "join call" button uses a placeholder Google Meet link. |
| Privacy & Masking page | A client-side regex demonstration, not the server pipeline (server-side scrubbing does run on every entry). |
| SMS / email / push alerts, Red Zone "contact a trusted person" | Not built: alerts exist only inside the app. |
| Mood forecasting, resilience streaks, reminder nudges, Unsent Letter vault, facial-expression analysis, MetaHuman avatar | Not built (paused items 2–4 / not planned). The Insights card that mentioned facial analysis was reworded so the video does not claim it. |
| Showing all 27 scores for one entry | The entry card shows the emotions above the model's thresholds plus the 6 core emotions; all 27 labels appear only in aggregate (Emotion Scoreboard). |
| Account self-deletion | Works, but it is irreversible. |

## Known model limits visible in the demo

- SoulScribe misreads some positive sentences (32/35 on the sentence check; e.g. "…I felt so alive and free." → sadness). Results: `docs/ml/soulscribe-sentence-check.md`.
- The voice model was trained on acted TV dialogue (MELD); the demo voice clips are text-to-speech voices,
  which it mostly hears as anger or neutral. Results: `docs/ml/voice-clip-check.md`.
- The 1.5B LLM is small: topic tags are sometimes off (e.g. a job interview tagged "work stress"), some
  coping tags are odd, and Chat-with-your-past answers sometimes cover only one of several matching entries.
- Some memories are built from the LLM's trigger/coping tags because the model rarely writes memories itself
  (e.g. "The user finds taking breaks and going for walk helpful.").
