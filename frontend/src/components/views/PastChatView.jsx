import React, { useRef, useState } from "react";
import { History, Send, Sparkles, Search, Mic, BookOpen, Quote, LifeBuoy } from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { askPast, PAST_SUGGESTIONS } from "../../services/pastService";
import { describeError } from "../../services/apiClient";
import { useDraftState } from "../../hooks/useDraftState";
import { PageTransition } from "../animations";
import { Button, Badge, PageHeader } from "../ui";

const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, " ") : s);

const MODE_LABEL = {
  semantic: { text: "Semantic search", variant: "primary" },
  keyword: { text: "Keyword search", variant: "muted" },
  sandbox: { text: "Sandbox search", variant: "muted" },
  none: { text: "No entries", variant: "muted" }
};

function formatDay(iso) {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso || "Undated";
  return new Date(`${iso}T12:00:00`).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
}

function SourceCard({ s, index }) {
  return (
    <div
      style={{
        border: `1px solid ${s.cited ? "var(--color-primary)" : "var(--color-border, #E5E7EB)"}`,
        background: s.cited ? "var(--color-primary-soft)" : "#fff",
        borderRadius: 10,
        padding: "10px 12px",
        display: "flex",
        flexDirection: "column",
        gap: 6
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", fontSize: 12 }}>
        <span style={{ fontWeight: 700, color: "var(--color-primary-dark)" }}>[{index + 1}]</span>
        <span style={{ fontWeight: 600 }}>{formatDay(s.entry_date)}</span>
        {s.primary_emotion && <Badge variant="muted">{cap(s.primary_emotion)}</Badge>}
        {s.input_source === "audio" && <Badge variant="muted" icon={Mic}>Voice</Badge>}
        {s.cited && <Badge variant="primary" icon={Quote}>Used in answer</Badge>}
        <span
          title="How closely this entry matches your question"
          style={{ marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: 6, color: "var(--color-text-muted)" }}
        >
          <span style={{ width: 48, height: 5, borderRadius: 3, background: "#E5E7EB", overflow: "hidden", display: "inline-block" }}>
            <span style={{ display: "block", height: "100%", width: `${Math.round((s.relevance || 0) * 100)}%`, background: "var(--color-primary)" }} />
          </span>
          {Math.round((s.relevance || 0) * 100)}%
        </span>
      </div>
      <p style={{ fontSize: 13, lineHeight: 1.5, color: "var(--color-text, #1A1A2E)", whiteSpace: "pre-wrap" }}>{s.excerpt}</p>
    </div>
  );
}

function AnswerCard({ turn }) {
  const r = turn.result;
  const mode = MODE_LABEL[r.search_mode] || MODE_LABEL.keyword;
  return (
    <div className="card" style={{ display: "flex", flexDirection: "column", gap: 12, padding: 18 }}>
      <div style={{ display: "flex", alignItems: "flex-start", gap: 10 }}>
        <Search size={16} style={{ marginTop: 3, flexShrink: 0 }} color="var(--color-text-muted)" />
        <div style={{ fontWeight: 700, fontSize: 15 }}>{turn.question}</div>
      </div>

      {r.support && (
        <div role="alert" style={{ display: "flex", gap: 8, background: "#FFF4E5", border: "1px solid #F5C27A", borderRadius: 10, padding: "10px 12px", fontSize: 13 }}>
          <LifeBuoy size={16} style={{ flexShrink: 0, marginTop: 2 }} color="#B45309" />
          <span>{r.support}</span>
        </div>
      )}

      <div style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
        <Sparkles size={16} style={{ marginTop: 3, flexShrink: 0 }} color="var(--color-primary-dark)" />
        <p style={{ fontSize: 14, lineHeight: 1.6 }}>{r.answer}</p>
      </div>

      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", fontSize: 12, color: "var(--color-text-muted)" }}>
        <Badge variant={mode.variant}>{mode.text}</Badge>
        <Badge variant={r.answer_source === "llm" ? "primary" : "muted"}>
          {r.answer_source === "llm" ? "AI answer (local model)" : "Summary of matches"}
        </Badge>
        {r.time_window && <Badge variant="muted">{cap(r.time_window)}</Badge>}
        <span>
          {r.entries_searched} {r.entries_searched === 1 ? "entry" : "entries"} searched
        </span>
      </div>

      {r.sources?.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: 0.5, textTransform: "uppercase", color: "var(--color-text-muted)" }}>
            Matching entries
          </div>
          {r.sources.map((s, i) => (
            <SourceCard key={s.id} s={s} index={i} />
          ))}
        </div>
      )}
    </div>
  );
}

export default function PastChatView() {
  // Kept in memory while switching screens; never stored (questions can be sensitive)
  const [turns, setTurns] = useDraftState("past.turns", []);
  const [input, setInput] = useDraftState("past.input", "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const inputRef = useRef(null);

  const submit = async (text) => {
    const question = (text ?? input).trim();
    if (question.length < 2 || busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await askPast(question);
      setTurns((prev) => [{ id: `${Date.now()}`, question, result }, ...prev].slice(0, 20));
      setInput("");
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
      inputRef.current?.focus();
    }
  };

  return (
    <PageTransition>
      <div style={{ display: "flex", flexDirection: "column", gap: 18, maxWidth: 880 }}>
        <PageHeader
          title="Chat with Your Past"
          icon={History}
          description="Ask questions about your own journal. Only your entries are searched, and your questions are not saved."
        />

        <form
          className="card"
          style={{ display: "flex", flexDirection: "column", gap: 12, padding: 16 }}
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <div style={{ display: "flex", gap: 10 }}>
            <input
              ref={inputRef}
              className="input"
              aria-label="Ask a question about your journal"
              placeholder="e.g. When did I last feel anxious about work?"
              value={input}
              maxLength={500}
              onChange={(e) => setInput(e.target.value)}
              disabled={busy}
              style={{ flex: 1, padding: "10px 12px", borderRadius: 10, border: "1px solid #D1D5DB", fontSize: 14 }}
            />
            <Button type="submit" icon={Send} loading={busy} disabled={busy || input.trim().length < 2}>
              Ask
            </Button>
          </div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {PAST_SUGGESTIONS.map((s) => (
              <button
                key={s}
                type="button"
                className="badge badge-muted"
                style={{ cursor: busy ? "default" : "pointer", border: "none", padding: "6px 10px", fontSize: 12 }}
                disabled={busy}
                onClick={() => submit(s)}
              >
                {s}
              </button>
            ))}
          </div>
          {error && (
            <div role="alert" style={{ color: "#B91C1C", fontSize: 13 }}>
              {error}
            </div>
          )}
        </form>

        {busy && (
          <div style={{ fontSize: 13, color: "var(--color-text-muted)", display: "flex", alignItems: "center", gap: 8 }}>
            <Sparkles size={14} /> Looking through your journal…
          </div>
        )}

        {turns.length === 0 && !busy ? (
          <div className="card" style={{ textAlign: "center", padding: 36, color: "var(--color-text-muted)", display: "flex", flexDirection: "column", alignItems: "center", gap: 8 }}>
            <BookOpen size={32} opacity={0.5} />
            <div style={{ fontWeight: 700, color: "#1A1A2E" }}>Your journal, searchable by meaning</div>
            <p style={{ fontSize: 13, maxWidth: 440 }}>
              Ask about a feeling, a person, a place or a period of time. The answer is written only from what you wrote, and it shows the
              entries it used.
            </p>
          </div>
        ) : (
          <AnimatePresence initial={false}>
            {turns.map((t) => (
              <motion.div key={t.id} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
                <AnswerCard turn={t} />
              </motion.div>
            ))}
          </AnimatePresence>
        )}
      </div>
    </PageTransition>
  );
}
