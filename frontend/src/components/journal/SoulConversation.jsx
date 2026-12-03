import React from 'react';
import { Sparkles, Plus, Link2, Loader2, MessageCircle } from 'lucide-react';
import { formatScore, polarityOf } from '../../services/soulService';

const POLARITY_STYLE = {
  positive: { background: "var(--color-primary-soft)", color: "var(--color-primary-dark)", border: "1px solid #CBE7DC" },
  negative: { background: "var(--color-danger-soft)", color: "#A93C3C", border: "1px solid #F1D3D3" },
  neutral: { background: "#F1F2F4", color: "var(--color-text-muted)", border: "1px solid var(--color-border)" }
};

const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

/** Emotion chips with their +1 / 0 / -1 score, and the entry total. */
export function EmotionScoreChips({ labels = [], score = null, compact = false }) {
  if (!labels.length) return null;
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 4, alignItems: "center" }}>
      {labels.map((l) => {
        const label = typeof l === "string" ? l : l.label;
        const polarity = typeof l === "string" ? polarityOf(l) : l.polarity || polarityOf(label);
        const s = polarity === "positive" ? 1 : polarity === "negative" ? -1 : 0;
        return (
          <span
            key={label}
            title={`${cap(label)}: ${polarity} emotion, scores ${formatScore(s)}`}
            style={{ ...POLARITY_STYLE[polarity], borderRadius: 999, padding: compact ? "1px 7px" : "2px 9px", fontSize: compact ? 10 : 11, fontWeight: 600, whiteSpace: "nowrap" }}
          >
            {cap(label)} <span style={{ fontVariantNumeric: "tabular-nums", opacity: 0.85 }}>{formatScore(s)}</span>
          </span>
        );
      })}
      {typeof score === "number" && (
        <span style={{ fontSize: compact ? 10 : 11, fontWeight: 700, color: score > 0 ? "var(--color-primary-dark)" : score < 0 ? "#A93C3C" : "var(--color-text-muted)", marginLeft: 2 }}>
          = {formatScore(score)}
        </span>
      )}
    </div>
  );
}

const SOURCE_LABEL = { gemini: "Gemini", local_llm: "local model", template: "built-in" };

/** Earlier entries the RAG search connected this reflection to. */
export function RelatedEntries({ related = [] }) {
  if (!related.length) return null;
  return (
    <div style={{ marginTop: 8, paddingTop: 8, borderTop: "1px dashed var(--color-border)" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 11, fontWeight: 700, color: "var(--color-text-muted)", marginBottom: 4 }}>
        <Link2 size={12} /> Connected to earlier entries
      </div>
      {related.map((r) => (
        <div key={r.entry_id} style={{ fontSize: 11, color: "var(--color-text-muted)", lineHeight: 1.45, marginBottom: 2 }}>
          <strong style={{ color: "var(--color-text)" }}>{r.date_label}</strong>: {r.summary}
          {r.emotions?.length ? <em> ({r.emotions.join(", ")})</em> : null}
        </div>
      ))}
    </div>
  );
}

/**
 * The current journal conversation (thread): each entry, its emotions with scores, and
 * SoulScribe's reflective message. While an entry is being analysed it shows the pending text.
 */
export default function SoulConversation({ turns = [], pendingText = "", saving = false, onNewThread }) {
  if (!turns.length && !saving) return null;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12, background: "var(--color-bg)", border: "1px solid var(--color-border)", borderRadius: "var(--radius-sm)", padding: 14 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, fontWeight: 700, color: "var(--color-primary-dark)" }}>
          <MessageCircle size={15} /> This conversation
          {turns.length > 0 && <span style={{ fontWeight: 500, color: "var(--color-text-muted)" }}>· {turns.length} {turns.length === 1 ? "entry" : "entries"}</span>}
        </div>
        {onNewThread && turns.length > 0 && (
          <button type="button" className="btn btn-outline" onClick={onNewThread} disabled={saving} style={{ padding: "4px 10px", fontSize: 12 }}>
            <Plus size={13} /> <span>New thread</span>
          </button>
        )}
      </div>

      {turns.map((t) => (
        <div key={t.id} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <div style={{ alignSelf: "flex-end", maxWidth: "92%", background: "var(--color-surface)", border: "1px solid var(--color-border)", borderRadius: 12, padding: "10px 12px" }}>
            <div style={{ fontSize: 13, lineHeight: 1.5, whiteSpace: "pre-wrap" }}>{t.text}</div>
            <div style={{ marginTop: 6 }}>
              <EmotionScoreChips labels={t.emotionLabels} score={t.emotionScore} compact />
            </div>
          </div>
          {t.soulReflection && (
            <div style={{ alignSelf: "flex-start", maxWidth: "92%", background: "var(--color-primary-soft)", border: "1px solid #CBE7DC", borderRadius: 12, padding: "10px 12px" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 5, fontSize: 11, fontWeight: 700, color: "var(--color-primary-dark)", marginBottom: 4 }}>
                <Sparkles size={12} /> SoulScribe
                {SOURCE_LABEL[t.soulReflection.source] && (
                  <span style={{ fontWeight: 500, color: "var(--color-text-muted)" }}>· {SOURCE_LABEL[t.soulReflection.source]}</span>
                )}
              </div>
              <div style={{ fontSize: 13, lineHeight: 1.55, color: "var(--color-text)" }}>{t.soulReflection.message}</div>
              <RelatedEntries related={t.soulReflection.related} />
            </div>
          )}
        </div>
      ))}

      {saving && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {pendingText && (
            <div style={{ alignSelf: "flex-end", maxWidth: "92%", background: "var(--color-surface)", border: "1px solid var(--color-border)", borderRadius: 12, padding: "10px 12px", fontSize: 13, opacity: 0.75, whiteSpace: "pre-wrap" }}>
              {pendingText}
            </div>
          )}
          <div style={{ alignSelf: "flex-start", display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: "var(--color-primary-dark)" }}>
            <Loader2 size={14} className="spin-anim" /> Reading your emotions, looking back at similar entries and reflecting…
          </div>
        </div>
      )}
    </div>
  );
}
