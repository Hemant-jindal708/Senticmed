"""
SoulScribe V8 sanity check on short, clearly-labelled sentences (for demo input selection and
for the ML team). Calls the running model service (POST /api/analysis/emotions), so it measures
exactly what the app sees, including sentence splitting and text cleaning.

    .venv/Scripts/python eval/sentence_check.py            # writes ../docs/ml/soulscribe-sentence-check.{json,md}

A sentence passes when the 6-class core emotion (fusion's Ekman groups) matches the expected
group: happy/grateful -> joy, sad -> sadness, angry -> anger, anxious -> fear.
"""
import json
import sys
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

URL = "http://localhost:8000/api/analysis/emotions"
OUT = Path(__file__).resolve().parents[2] / "docs" / "ml"

SETS = {
    "happy": ("joy", [
        "The views were amazing and I felt so alive and free.",
        "I am so happy today, best day ever!",
        "We laughed until our stomachs hurt at dinner tonight.",
        "I passed my driving test and I can't stop smiling.",
        "Spent the whole afternoon at the beach and it was perfect.",
        "My best friend surprised me with a visit and it made my week.",
        "I finally finished my project and I feel fantastic.",
        "Today was a really good day, everything just went right.",
        "The concert was incredible, I danced all night.",
        "I feel light and cheerful this morning.",
        "Got the internship offer! I'm thrilled.",
        "Sunshine, a long walk and good coffee, I feel great.",
        "Our trip to the mountains was wonderful and so much fun.",
        "I'm really proud of how well my presentation went.",
        "I feel calm and content after a lovely weekend with family.",
    ]),
    "sad": ("sadness", [
        "I feel so alone today and nothing seems to matter.",
        "My grandmother passed away and I miss her terribly.",
        "I cried myself to sleep again last night.",
        "Everyone seems to have moved on without me.",
        "I failed the exam and I feel completely hopeless.",
    ]),
    "angry": ("anger", [
        "I am furious that my roommate ate my food again.",
        "My manager blamed me for his mistake and I'm so angry.",
        "This is ridiculous, they cancelled my booking without telling me.",
        "I'm sick of people interrupting me in every meeting.",
        "I hate how unfair this whole situation is.",
    ]),
    "anxious": ("fear", [
        "I'm really nervous about my exam tomorrow.",
        "My heart keeps racing and I can't stop worrying.",
        "I'm scared I'll mess up the interview.",
        "I keep panicking about the deadline next week.",
        "I'm anxious that I won't be able to pay rent this month.",
    ]),
    "grateful": ("joy", [
        "I'm so grateful for my friends who checked on me today.",
        "Thank you to my sister for always being there for me.",
        "I feel thankful for a quiet, peaceful morning.",
        "I really appreciate my teacher's help with my essay.",
        "Grateful for my health and my family tonight.",
    ]),
}


def analyse(text):
    req = urllib.request.Request(URL, data=json.dumps({"content": text}).encode(), headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.load(r)


def main():
    rows = []
    for category, (expected_core, sentences) in SETS.items():
        for text in sentences:
            d = analyse(text)
            core = max(d["ekman_scores"].items(), key=lambda kv: kv[1])
            rows.append({
                "category": category, "text": text, "expected_core": expected_core,
                "primary": d["primary_state"], "confidence": d["confidence"],
                "fine_grained": d["fine_grained_emotions"],
                "core": core[0], "core_score": round(core[1], 3), "ekman_scores": d["ekman_scores"],
                "sentiment": d["sentiment_score"], "pass": core[0] == expected_core,
            })
            print(f"{'PASS' if rows[-1]['pass'] else 'FAIL'}  {category:8s} {d['primary_state']:14s} {d['confidence']:.2f}  core={core[0]}  {text}")

    summary = {}
    for r in rows:
        s = summary.setdefault(r["category"], {"n": 0, "pass": 0})
        s["n"] += 1
        s["pass"] += r["pass"]
    meta = {"model": d.get("provenance", {}).get("model"), "run_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "rule": "pass = top core (Ekman) emotion equals the expected group"}
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "soulscribe-sentence-check.json").write_text(json.dumps({"meta": meta, "summary": summary, "rows": rows}, indent=2), encoding="utf-8")

    md = ["# SoulScribe V8 sentence check", "",
          f"Model: `{meta['model']}` via the running model service · run {meta['run_at']}", "",
          "Pass = the top core emotion (the 6 Ekman groups used by fusion) matches the expected group "
          "(happy/grateful → joy, sad → sadness, angry → anger, anxious → fear). Fine-grained labels are the "
          "27 GoEmotions labels above their per-label thresholds (top 3).", "",
          "| Category | Passed |", "|---|---|"]
    md += [f"| {c} | {s['pass']}/{s['n']} |" for c, s in summary.items()]
    total_pass = sum(s["pass"] for s in summary.values())
    md += [f"| **total** | **{total_pass}/{len(rows)}** |", "",
           "| # | Category | Sentence | Top label (conf.) | Other labels | Core (score) | Result |", "|---|---|---|---|---|---|---|"]
    for i, r in enumerate(rows, 1):
        others = ", ".join(f"{f['label']} {f['score']:.2f}" for f in r["fine_grained"][1:3]) or "—"
        md.append(f"| {i} | {r['category']} | {r['text']} | {r['primary']} ({r['confidence']:.2f}) | {others} | "
                  f"{r['core']} ({r['core_score']:.2f}) | {'✅' if r['pass'] else '❌'} |")
    (OUT / "soulscribe-sentence-check.md").write_text("\n".join(md) + "\n", encoding="utf-8")
    print(f"\n{total_pass}/{len(rows)} passed -> {OUT}")


if __name__ == "__main__":
    sys.exit(main())
