# WavLM voice + fusion check on synthetic clips

48 clips made with the three built-in Windows voices (David, Zira, Hazel) and four SSML prosody styles (`e2e/demo/make-voice-candidates.ps1`), sent to `POST /api/analysis/audio` (Whisper → SoulScribe on the transcript, WavLM on the voice, fusion 0.7 text / 0.3 voice, text alone when the voice is neutral). All transcripts were correct.

**Caveat:** these are text-to-speech voices, not human speech; the voice model was trained on MELD (acted TV dialogue). Treat this as a smoke test of the pipeline, not an accuracy estimate.

Scripts:

- **happy**: "I just got back from the beach with my friends. It was such a wonderful day, I feel so happy and relaxed."
- **sad**: "I feel so alone today. Nothing I do seems to matter, and I just keep thinking about how much I miss her."
- **angry**: "I am so angry. My manager blamed me for his mistake in front of everyone, and it is completely unfair."
- **calm**: "Today was a quiet day. I went for a walk, made some tea, and read a few chapters of my book."

| Clip (words_style_voice) | Decision | Voice model says (p) | Words say | Final (p) |
|---|---|---|---|---|
| angry_excited_david | agree | anger (0.55) | anger | anger (0.79) |
| angry_excited_hazel | agree | anger (0.90) | anger | anger (0.88) |
| angry_excited_zira | agree | anger (0.62) | anger | anger (0.80) |
| angry_loud_david | agree | anger (0.54) | anger | anger (0.79) |
| angry_loud_hazel | agree | anger (0.89) | anger | anger (0.88) |
| angry_loud_zira | agree | anger (0.59) | anger | anger (0.79) |
| angry_low_david | agree | anger (0.71) | anger | anger (0.85) |
| angry_low_hazel | agree | anger (0.83) | anger | anger (0.87) |
| angry_low_zira | agree | anger (0.72) | anger | anger (0.86) |
| angry_normal_david | agree | anger (0.74) | anger | anger (0.85) |
| angry_normal_hazel | agree | anger (0.89) | anger | anger (0.88) |
| angry_normal_zira | agree | anger (0.80) | anger | anger (0.86) |
| calm_excited_david | voice_neutral | neutral (0.66) | joy | joy (0.81) |
| calm_excited_hazel | voice_neutral | neutral (0.53) | joy | joy (0.81) |
| calm_excited_zira | voice_neutral | neutral (0.69) | joy | joy (0.81) |
| calm_loud_david | voice_neutral | neutral (0.64) | joy | joy (0.81) |
| calm_loud_hazel | voice_neutral | neutral (0.53) | joy | joy (0.81) |
| calm_loud_zira | voice_neutral | neutral (0.68) | joy | joy (0.81) |
| calm_low_david | voice_neutral | neutral (0.53) | joy | joy (0.81) |
| calm_low_hazel | voice_neutral | neutral (0.47) | joy | joy (0.81) |
| calm_low_zira | voice_neutral | neutral (0.62) | joy | joy (0.81) |
| calm_normal_david | voice_neutral | neutral (0.68) | joy | joy (0.81) |
| calm_normal_hazel | voice_neutral | neutral (0.50) | joy | joy (0.81) |
| calm_normal_zira | voice_neutral | neutral (0.74) | joy | joy (0.81) |
| happy_excited_david | conflict | fear (0.39) | joy | joy (0.64) |
| happy_excited_hazel | conflict | anger (0.35) | joy | joy (0.63) |
| happy_excited_zira | conflict | fear (0.56) | joy | joy (0.59) |
| happy_loud_david | voice_neutral | neutral (0.39) | joy | joy (0.81) |
| happy_loud_hazel | conflict | fear (0.36) | joy | joy (0.59) |
| happy_loud_zira | conflict | fear (0.48) | joy | joy (0.60) |
| happy_low_david | agree | joy (0.40) | joy | joy (0.75) |
| happy_low_hazel | conflict | sadness (0.38) | joy | joy (0.71) |
| happy_low_zira | conflict | sadness (0.41) | joy | joy (0.64) |
| happy_normal_david | voice_neutral | neutral (0.39) | joy | joy (0.87) |
| happy_normal_hazel | voice_neutral | neutral (0.39) | joy | joy (0.81) |
| happy_normal_zira | voice_neutral | neutral (0.40) | joy | joy (0.87) |
| sad_excited_david | conflict | anger (0.39) | sadness | sadness (0.57) |
| sad_excited_hazel | conflict | anger (0.68) | sadness | sadness (0.57) |
| sad_excited_zira | conflict | anger (0.35) | sadness | sadness (0.58) |
| sad_loud_david | conflict | disgust (0.53) | sadness | sadness (0.57) |
| sad_loud_hazel | conflict | anger (0.64) | sadness | sadness (0.57) |
| sad_loud_zira | voice_neutral | neutral (0.30) | sadness | sadness (0.82) |
| sad_low_david | agree | sadness (0.36) | sadness | sadness (0.73) |
| sad_low_hazel | voice_neutral | neutral (0.42) | sadness | sadness (0.82) |
| sad_low_zira | agree | sadness (0.62) | sadness | sadness (0.80) |
| sad_normal_david | conflict | anger (0.49) | sadness | sadness (0.58) |
| sad_normal_hazel | conflict | anger (0.44) | sadness | sadness (0.58) |
| sad_normal_zira | voice_neutral | neutral (0.35) | sadness | sadness (0.82) |

## Observations

- Angry words: the voice model agreed (anger) on all 12 clips, 0.54–0.90.
- Sad words: voice said anger on 6/12 (TTS voices sound flat and hard), disgust on 1/12, sadness on 2/12 (slow, low pitch), neutral on 3/12. Final result was sadness every time (text weight).
- Happy words: voice said neutral on 4/12, fear on 4/12, sadness 2/12, anger 1/12 and joy only 1/12. Final result was joy every time.
- Calm words: voice neutral on all 12, so text decides (joy 0.81).
- The final (fused) emotion matched the words on 48/48 clips; the voice model alone matched the intended emotion mainly for anger.

## Demo clips chosen

| Use | File | Result |
|---|---|---|
| Agree, confident | `e2e/demo/clips/demo-voice-agree-angry.wav` (angry_normal_hazel) | voice anger 0.89 + words anger → anger 0.88, decision agree |
| Agree, sad | `e2e/demo/clips/demo-voice-agree-sad.wav` (sad_low_zira) | voice sadness 0.62 + words sadness → sadness 0.80, agree |
| Conflict | `e2e/demo/clips/demo-voice-conflict-sad-words-angry-voice.wav` (sad_excited_hazel) | voice anger 0.68 vs words sadness → sadness 0.57, conflict |
| Seed voice entry | `e2e/demo/clips/seed-voice-calm.wav` (calm_normal_zira) | voice neutral → text decides (joy) |
