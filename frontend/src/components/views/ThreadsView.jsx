import React, { useState } from 'react';
import { GitBranch, ChevronDown, ChevronRight, Sparkles, RefreshCw, MessageCircle } from 'lucide-react';
import { getThreadsTimeline, formatScore } from '../../services/soulService';
import { useAsyncData } from '../../hooks/useAsyncData';
import { LoadState } from '../ui';
import { EmotionScoreChips, RelatedEntries } from '../journal/SoulConversation';

const fmtDate = (iso) => (iso
  ? new Date(iso).toLocaleString([], { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })
  : "");
const scoreColor = (n) => (n > 0 ? "var(--color-primary-dark)" : n < 0 ? "#A93C3C" : "var(--color-text-muted)");

function ScoreBadge({ value, label }) {
  return (
    <span title={`${label}: sum of +1 (positive), 0 (neutral) and -1 (negative) emotions`}
      style={{ fontSize: 12, fontWeight: 700, color: scoreColor(value), fontVariantNumeric: "tabular-nums" }}>
      {label} {formatScore(value)}
    </span>
  );
}

function Thread({ thread, open, onToggle }) {
  return (
    <div style={{ border: "1px solid var(--color-border)", borderRadius: "var(--radius-sm)", background: "var(--color-surface)" }}>
      <button type="button" onClick={onToggle} aria-expanded={open}
        style={{ width: "100%", display: "flex", alignItems: "center", gap: 8, padding: "10px 12px", background: "none", border: "none", cursor: "pointer", textAlign: "left" }}>
        {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
        <MessageCircle size={15} color="var(--color-primary-dark)" />
        <span style={{ fontWeight: 700, fontSize: 13 }}>Thread {thread.user_thread_number}</span>
        <span style={{ flex: 1, fontSize: 12, color: "var(--color-text-muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {thread.title || ""}
        </span>
        <span style={{ fontSize: 11, color: "var(--color-text-muted)" }}>{thread.turns.length} {thread.turns.length === 1 ? "entry" : "entries"}</span>
        <ScoreBadge value={thread.net_score} label="Net" />
      </button>
      {open && (
        <div style={{ display: "flex", flexDirection: "column", gap: 10, padding: "0 12px 12px" }}>
          {thread.turns.map((t) => (
            <div key={t.id} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <div style={{ alignSelf: "flex-end", maxWidth: "88%", background: "var(--color-bg)", border: "1px solid var(--color-border)", borderRadius: 12, padding: "8px 11px" }}>
                <div style={{ fontSize: 10, color: "var(--color-text-muted)", marginBottom: 3 }}>
                  You · {fmtDate(t.created_at)}{t.input_source === "audio" ? " · voice" : ""}
                </div>
                <div style={{ fontSize: 13, lineHeight: 1.5, whiteSpace: "pre-wrap" }}>{t.text}</div>
                <div style={{ marginTop: 6 }}><EmotionScoreChips labels={t.emotions} score={t.emotion_score} compact /></div>
              </div>
              {t.reflection && (
                <div style={{ alignSelf: "flex-start", maxWidth: "88%", background: "var(--color-primary-soft)", border: "1px solid #CBE7DC", borderRadius: 12, padding: "8px 11px" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 10, fontWeight: 700, color: "var(--color-primary-dark)", marginBottom: 3 }}>
                    <Sparkles size={11} /> SoulScribe
                  </div>
                  <div style={{ fontSize: 13, lineHeight: 1.55 }}>{t.reflection}</div>
                  <RelatedEntries related={t.related} />
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Timeline: every login session, its conversations (threads), and each entry with SoulScribe's reply. */
export default function ThreadsView() {
  const timeline = useAsyncData(getThreadsTimeline, [], []);
  const [openThreads, setOpenThreads] = useState({});
  const [collapsed, setCollapsed] = useState({});
  const sessions = timeline.data || [];
  const toggle = (id) => setOpenThreads((p) => ({ ...p, [id]: !p[id] }));

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
        <div>
          <h1 style={{ fontFamily: "var(--font-display)", fontSize: 24, fontWeight: 800 }}>Journal Threads</h1>
          <p style={{ fontSize: 14, color: "var(--color-text-muted)" }}>
            Every sign-in is a session. Each conversation with SoulScribe inside it is a thread.
          </p>
        </div>
        <button type="button" className="btn btn-outline" onClick={timeline.reload} disabled={timeline.loading}>
          <RefreshCw size={15} /> <span>Refresh</span>
        </button>
      </div>

      <LoadState loading={timeline.loading} error={timeline.error} onRetry={timeline.reload} label="Loading your threads..." />
      {!timeline.loading && !timeline.error && !sessions.length && (
        <div className="card" style={{ textAlign: "center", padding: 28, color: "var(--color-text-muted)", fontSize: 13 }}>
          No threads yet. Write a journal entry and SoulScribe will reflect with you.
        </div>
      )}
      {!timeline.loading && !timeline.error && sessions.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          {sessions.map((s, i) => {
            const isCollapsed = collapsed[s.id] ?? i > 2;
            return (
              <div key={s.id} className="card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <button type="button" onClick={() => setCollapsed((p) => ({ ...p, [s.id]: !isCollapsed }))} aria-expanded={!isCollapsed}
                  style={{ display: "flex", alignItems: "center", gap: 8, background: "none", border: "none", padding: 0, cursor: "pointer", textAlign: "left" }}>
                  {isCollapsed ? <ChevronRight size={16} /> : <ChevronDown size={16} />}
                  <GitBranch size={17} color="var(--color-primary-dark)" />
                  <span style={{ fontSize: 15, fontWeight: 800 }}>Session {s.user_session_number}</span>
                  {s.status === "open" && <span className="badge badge-primary" style={{ fontSize: 10 }}>Current</span>}
                  <span style={{ flex: 1, fontSize: 12, color: "var(--color-text-muted)" }}>
                    {fmtDate(s.started_at)} · {s.threads.length} {s.threads.length === 1 ? "thread" : "threads"}
                  </span>
                  <ScoreBadge value={s.net_score} label="Session net" />
                </button>
                {!isCollapsed && s.threads.map((t) => (
                  <Thread key={t.id} thread={t} open={openThreads[t.id] ?? s.threads.length === 1} onToggle={() => toggle(t.id)} />
                ))}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
