# SoulScribe V8 sentence check

Model: `soulscribe-v8` via the running model service · run 2026-11-28T08:47:18+00:00

Pass = the top core emotion (the 6 Ekman groups used by fusion) matches the expected group (happy/grateful → joy, sad → sadness, angry → anger, anxious → fear). Fine-grained labels are the 27 GoEmotions labels above their per-label thresholds (top 3).

| Category | Passed |
|---|---|
| happy | 13/15 |
| sad | 4/5 |
| angry | 5/5 |
| anxious | 5/5 |
| grateful | 5/5 |
| **total** | **32/35** |

| # | Category | Sentence | Top label (conf.) | Other labels | Core (score) | Result |
|---|---|---|---|---|---|---|
| 1 | happy | The views were amazing and I felt so alive and free. | sadness (0.74) | realization 0.46, admiration 0.28 | sadness (0.41) | ❌ |
| 2 | happy | I am so happy today, best day ever! | joy (0.87) | realization 0.19, excitement 0.12 | joy (0.71) | ✅ |
| 3 | happy | We laughed until our stomachs hurt at dinner tonight. | amusement (0.79) | joy 0.42, realization 0.29 | joy (0.54) | ✅ |
| 4 | happy | I passed my driving test and I can't stop smiling. | joy (0.79) | pride 0.11, nervousness 0.09 | joy (0.76) | ✅ |
| 5 | happy | Spent the whole afternoon at the beach and it was perfect. | joy (0.94) | relief 0.90, admiration 0.05 | joy (0.87) | ✅ |
| 6 | happy | My best friend surprised me with a visit and it made my week. | joy (0.47) | realization 0.41, surprise 0.25 | joy (0.45) | ✅ |
| 7 | happy | I finally finished my project and I feel fantastic. | pride (0.91) | joy 0.08, optimism 0.06 | joy (0.83) | ✅ |
| 8 | happy | Today was a really good day, everything just went right. | joy (0.94) | relief 0.85, realization 0.04 | joy (0.89) | ✅ |
| 9 | happy | The concert was incredible, I danced all night. | joy (0.48) | surprise 0.46, admiration 0.38 | joy (0.44) | ✅ |
| 10 | happy | I feel light and cheerful this morning. | joy (0.86) | approval 0.21, realization 0.14 | joy (0.78) | ✅ |
| 11 | happy | Got the internship offer! I'm thrilled. | surprise (0.43) | optimism 0.30, joy 0.23 | surprise (0.37) | ❌ |
| 12 | happy | Sunshine, a long walk and good coffee, I feel great. | relief (0.95) | joy 0.93, admiration 0.06 | joy (0.87) | ✅ |
| 13 | happy | Our trip to the mountains was wonderful and so much fun. | joy (0.65) | nervousness 0.29, excitement 0.25 | joy (0.42) | ✅ |
| 14 | happy | I'm really proud of how well my presentation went. | pride (0.71) | admiration 0.36, embarrassment 0.06 | joy (0.82) | ✅ |
| 15 | happy | I feel calm and content after a lovely weekend with family. | relief (0.95) | joy 0.93, admiration 0.06 | joy (0.85) | ✅ |
| 16 | sad | I feel so alone today and nothing seems to matter. | sadness (0.96) | realization 0.06, anger 0.03 | sadness (0.88) | ✅ |
| 17 | sad | My grandmother passed away and I miss her terribly. | realization (0.49) | sadness 0.41, caring 0.32 | surprise (0.36) | ❌ |
| 18 | sad | I cried myself to sleep again last night. | sadness (0.72) | anger 0.49, annoyance 0.16 | sadness (0.52) | ✅ |
| 19 | sad | Everyone seems to have moved on without me. | sadness (0.93) | realization 0.12, caring 0.02 | sadness (0.83) | ✅ |
| 20 | sad | I failed the exam and I feel completely hopeless. | grief (0.90) | sadness 0.81, embarrassment 0.17 | sadness (0.76) | ✅ |
| 21 | angry | I am furious that my roommate ate my food again. | anger (0.91) | annoyance 0.08, sadness 0.05 | anger (0.88) | ✅ |
| 22 | angry | My manager blamed me for his mistake and I'm so angry. | anger (0.92) | annoyance 0.06, optimism 0.05 | anger (0.86) | ✅ |
| 23 | angry | This is ridiculous, they cancelled my booking without telling me. | anger (0.89) | sadness 0.10, annoyance 0.08 | anger (0.80) | ✅ |
| 24 | angry | I'm sick of people interrupting me in every meeting. | annoyance (0.90) | anger 0.08, realization 0.05 | anger (0.85) | ✅ |
| 25 | angry | I hate how unfair this whole situation is. | anger (0.60) | disappointment 0.28, annoyance 0.23 | anger (0.50) | ✅ |
| 26 | anxious | I'm really nervous about my exam tomorrow. | nervousness (0.58) | fear 0.47, optimism 0.14 | fear (0.70) | ✅ |
| 27 | anxious | My heart keeps racing and I can't stop worrying. | nervousness (0.92) | fear 0.06, sadness 0.05 | fear (0.82) | ✅ |
| 28 | anxious | I'm scared I'll mess up the interview. | fear (0.83) | nervousness 0.22, embarrassment 0.20 | fear (0.63) | ✅ |
| 29 | anxious | I keep panicking about the deadline next week. | nervousness (0.93) | fear 0.07, optimism 0.05 | fear (0.83) | ✅ |
| 30 | anxious | I'm anxious that I won't be able to pay rent this month. | fear (0.62) | nervousness 0.51, optimism 0.07 | fear (0.79) | ✅ |
| 31 | grateful | I'm so grateful for my friends who checked on me today. | gratitude (0.89) | sadness 0.08, fear 0.07 | joy (0.80) | ✅ |
| 32 | grateful | Thank you to my sister for always being there for me. | gratitude (0.91) | sadness 0.11, caring 0.10 | joy (0.77) | ✅ |
| 33 | grateful | I feel thankful for a quiet, peaceful morning. | gratitude (0.90) | joy 0.12, realization 0.05 | joy (0.87) | ✅ |
| 34 | grateful | I really appreciate my teacher's help with my essay. | gratitude (0.73) | admiration 0.31, pride 0.20 | joy (0.72) | ✅ |
| 35 | grateful | Grateful for my health and my family tonight. | gratitude (0.80) | joy 0.24, realization 0.08 | joy (0.81) | ✅ |
