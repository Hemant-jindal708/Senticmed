import React, { useMemo, useState } from 'react';
import {
  Activity, AlertTriangle, ShieldCheck, Clock, HeartHandshake, Plus, Trash2, Save, Loader2, Info, Mail, Phone
} from 'lucide-react';
import {
  getEmotionalArc, submitRedZoneCheckIn, getSupportPlan, saveSupportPlan, polarityOf, formatScore
} from '../../services/soulService';
import { useAsyncData } from '../../hooks/useAsyncData';
import { describeError } from '../../services/apiClient';
import { LoadState } from '../ui';

// Diverging pair (validated: blue <-> red poles, gray midpoint). Values are always labelled too.
const POLE = { positive: "#2F6FB5", neutral: "#B9BDC4", negative: "#C8453F" };
const POLE_LABEL = { positive: "Positive (+1)", neutral: "Neutral (0)", negative: "Negative (−1)" };

const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
const fmtDay = (iso) => (iso ? new Date(iso).toLocaleDateString([], { day: "numeric", month: "short" }) : "");
const sessionLabel = (s) => (s.session_number ? `Session ${s.session_number}` : `Earlier · ${fmtDay(s.started_at)}`);
const sessionShort = (s) => (s.session_number ? `S${s.session_number}` : fmtDay(s.started_at));

const sectionTitle = { fontSize: 15, fontWeight: 700, display: "flex", alignItems: "center", gap: 8 };
const muted = { fontSize: 12, color: "var(--color-text-muted)" };

/* ------------------------------------------------------------------ */
/* Red zone                                                            */
/* ------------------------------------------------------------------ */

function StatusBanner({ status }) {
  if (!status) return null;
  const t = status.thresholds || {};
  const ratio = Math.round((status.distress_ratio || 0) * 100);
  const cfg = {
    red_zone: { icon: AlertTriangle, title: "Emotional red zone", bg: "var(--color-danger-soft)", border: "#F1D3D3", ink: "#A93C3C" },
    stable: { icon: ShieldCheck, title: "Emotionally steady", bg: "var(--color-primary-soft)", border: "#CBE7DC", ink: "var(--color-primary-dark)" },
    cool_off: { icon: HeartHandshake, title: "Taking a breather", bg: "var(--color-info-soft)", border: "#D6E6F7", ink: "#2F6FB5" },
    insufficient_data: { icon: Clock, title: "Still learning your patterns", bg: "var(--color-bg)", border: "var(--color-border)", ink: "var(--color-text-muted)" }
  }[status.status] || {};
  const Icon = cfg.icon || Info;
  return (
    <div className="card" role={status.status === "red_zone" ? "alert" : undefined}
      style={{ background: cfg.bg, border: `1px solid ${cfg.border}`, display: "flex", gap: 14, alignItems: "flex-start" }}>
      <Icon size={22} color={cfg.ink} style={{ flexShrink: 0, marginTop: 2 }} />
      <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 6 }}>
        <div style={{ fontSize: 15, fontWeight: 800, color: cfg.ink }}>{cfg.title}</div>
        <div style={{ fontSize: 13 }}>{status.message}</div>
        {status.sessions_considered > 0 && status.status !== "cool_off" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 4, maxWidth: 420 }}>
            <div style={{ position: "relative", height: 8, background: "var(--color-surface)", borderRadius: 999, border: "1px solid var(--color-border)" }}>
              <div style={{ width: `${Math.min(100, ratio)}%`, height: "100%", background: POLE.negative, borderRadius: 999 }} />
              <div title="Red-zone threshold" style={{ position: "absolute", left: `${(t.red_zone_ratio || 0.6) * 100}%`, top: -3, bottom: -3, width: 2, background: "var(--color-text)" }} />
            </div>
            <span style={muted}>
              {status.negative_sessions} of {status.sessions_considered} recent sessions net negative ({ratio}%) · red zone at {Math.round((t.red_zone_ratio || 0.6) * 100)}%
            </span>
          </div>
        )}
        {status.status === "red_zone" && status.show_checkin && status.checkin_expires_at && (
          <span style={muted}>
            Today's check-in is open until {new Date(status.checkin_expires_at).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}.
            {status.ignored_streak > 0 && ` The last ${status.ignored_streak === 1 ? "check-in was" : `${status.ignored_streak} check-ins were`} skipped or unanswered.`}
          </span>
        )}
        {status.status === "red_zone" && !status.show_checkin && status.next_checkin_at && (
          <span style={muted}>Thanks for checking in today. The next check-in opens {new Date(status.next_checkin_at).toLocaleString()}.</span>
        )}
        <details style={{ ...muted, marginTop: 2 }}>
          <summary style={{ cursor: "pointer" }}>How is this decided?</summary>
          <p style={{ marginTop: 6, lineHeight: 1.5 }}>
            Every emotion SoulScribe detects scores +1 (positive), 0 (neutral) or −1 (negative); a session's net score is
            the sum over its entries. We look at your newest {t.max_sessions || 14} sessions from the last {t.window_days || 30} days
            (at least {t.min_sessions || 5} are needed). If {Math.round((t.red_zone_ratio || 0.6) * 100)}% or more are net negative,
            you are in the red zone and get a gentle check-in once a day. A check-in you skip, or leave unanswered for a day,
            counts as ignored. After {t.ignored_to_escalate || 3} ignored days in a row, your trusted contact and care team are
            asked to check in on you, followed by a
            {" "}{t.cool_off_days || 7}-day pause.
          </p>
        </details>
      </div>
    </div>
  );
}

function RedZoneCheckIn({ status, onDone, onNotification }) {
  const [choice, setChoice] = useState(null);
  const [contactId, setContactId] = useState(status.support_contacts?.[0]?.id || "");
  const [activity, setActivity] = useState(status.coping_activities?.[0]?.label || "");
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const contact = (status.support_contacts || []).find((c) => c.id === contactId);

  const submit = async () => {
    setBusy(true);
    try {
      const r = await submitRedZoneCheckIn({
        choice,
        contactId: choice === "contact" ? contactId : undefined,
        activityLabel: choice === "activity" ? activity : undefined
      });
      setResult(r);
      if (r.escalated) onNotification?.("Your support network was notified", r.message);
      onDone?.();
    } catch (err) {
      onNotification?.("Check-in not saved", describeError(err));
    } finally {
      setBusy(false);
    }
  };

  if (result) {
    return (
      <div className="card" style={{ background: "var(--color-info-soft)", border: "1px solid #D6E6F7", fontSize: 13 }}>
        {result.logged
          ? choice === "contact" ? "You reached out to someone who cares. That takes courage."
            : choice === "activity" ? `You chose to try: ${activity}. Be gentle with yourself.`
              : "Noted. No pressure, SoulScribe is here when you are ready."
          : result.message}
        {result.escalated && <div style={{ marginTop: 8, fontWeight: 600 }}>{result.message}</div>}
      </div>
    );
  }

  const mailto = contact?.email
    ? `mailto:${contact.email}?subject=${encodeURIComponent("Just checking in")}${draft.trim() ? `&body=${encodeURIComponent(draft)}` : ""}`
    : null;

  return (
    <div className="card" style={{ display: "flex", flexDirection: "column", gap: 12, border: "1px solid #F1D3D3" }}>
      <div style={sectionTitle}><HeartHandshake size={17} color="#A93C3C" /> Daily check-in</div>
      <p style={{ fontSize: 13, margin: 0 }}>
        Your recent sessions have felt heavy. You might want to reach out to someone you trust, or do something that has helped you before.
        <em style={{ display: "block", marginTop: 4, color: "var(--color-text-muted)" }}>"Even storms pass. Let yourself rest."</em>
      </p>
      <div role="radiogroup" aria-label="What would you like to do now?" style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        {[["contact", "Reach out to my trusted contact"], ["activity", "Do something that helped before"], ["ignore", "Not right now"]].map(([v, l]) => (
          <button key={v} type="button" role="radio" aria-checked={choice === v} onClick={() => setChoice(v)}
            className={`btn ${choice === v ? "btn-primary" : "btn-outline"}`} style={{ fontSize: 13 }}>{l}</button>
        ))}
      </div>

      {choice === "contact" && (
        (status.support_contacts || []).length ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <select className="input-field" value={contactId} onChange={(e) => setContactId(e.target.value)}>
              {status.support_contacts.map((c) => (
                <option key={c.id} value={c.id}>{c.name}{c.relationship ? ` (${c.relationship})` : ""}{c.source === "registration" ? " · your trusted contact" : ""}</option>
              ))}
            </select>
            {contact && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 12, fontSize: 13 }}>
                {contact.email && <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}><Mail size={14} /> {contact.email}</span>}
                {contact.phone && <a href={`tel:${contact.phone}`} style={{ display: "inline-flex", alignItems: "center", gap: 4 }}><Phone size={14} /> {contact.phone}</a>}
              </div>
            )}
            <textarea className="input-field" rows={3} value={draft} onChange={(e) => setDraft(e.target.value)}
              placeholder="Draft a message (optional): Hey, I'm going through something and could use someone to talk to..." />
            {mailto && <a className="btn btn-outline" href={mailto} style={{ alignSelf: "flex-start" }}><Mail size={14} /> <span>Open email</span></a>}
          </div>
        ) : <span style={muted}>You have no support contacts yet. Add one in "Your support plan" below.</span>
      )}
      {choice === "activity" && (
        (status.coping_activities || []).length ? (
          <div role="radiogroup" aria-label="Choose an activity" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {status.coping_activities.map((a) => (
              <label key={a.label} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, cursor: "pointer" }}>
                <input type="radio" name="coping" checked={activity === a.label} onChange={() => setActivity(a.label)} />
                <span>{a.label}</span>
                {a.note && <span style={muted}>· {a.note}</span>}
              </label>
            ))}
          </div>
        ) : <span style={muted}>Nothing to suggest yet. As you journal about what helps you, it will show up here, or add your own in "Your support plan" below.</span>
      )}

      <button type="button" className="btn btn-primary" style={{ alignSelf: "flex-end" }} onClick={submit}
        disabled={busy || !choice || (choice === "contact" && !contact) || (choice === "activity" && !activity)}>
        {busy ? <Loader2 size={15} className="spin-anim" /> : null}<span>Submit</span>
      </button>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Charts                                                              */
/* ------------------------------------------------------------------ */

function Legend({ keys = ["positive", "neutral", "negative"] }) {
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 14, ...muted }}>
      {keys.map((k) => (
        <span key={k} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          <span style={{ width: 10, height: 10, borderRadius: 3, background: POLE[k] }} /> {POLE_LABEL[k]}
        </span>
      ))}
    </div>
  );
}

/** All emotions across all sessions, split into positive / neutral / negative (100% bar). */
function BalanceBar({ sessions }) {
  const totals = sessions.reduce((t, s) => ({
    positive: t.positive + s.positive, neutral: t.neutral + s.neutral, negative: t.negative + s.negative
  }), { positive: 0, neutral: 0, negative: 0 });
  const sum = totals.positive + totals.neutral + totals.negative;
  if (!sum) return null;
  return (
    <div className="card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={sectionTitle}><Activity size={17} color="var(--color-primary-dark)" /> Your emotional balance</div>
      <span style={muted}>Every emotion detected across {sessions.length} {sessions.length === 1 ? "session" : "sessions"} ({sum} in total).</span>
      <div style={{ display: "flex", gap: 2, height: 30 }} role="img"
        aria-label={`Positive ${totals.positive}, neutral ${totals.neutral}, negative ${totals.negative}`}>
        {["positive", "neutral", "negative"].filter((k) => totals[k]).map((k, i, arr) => (
          <div key={k} title={`${POLE_LABEL[k]}: ${totals[k]} (${Math.round((totals[k] / sum) * 100)}%)`}
            style={{
              flex: totals[k], background: POLE[k], minWidth: 4,
              borderRadius: `${i === 0 ? 4 : 0}px ${i === arr.length - 1 ? 4 : 0}px ${i === arr.length - 1 ? 4 : 0}px ${i === 0 ? 4 : 0}px`
            }} />
        ))}
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 18 }}>
        {["positive", "neutral", "negative"].map((k) => (
          <span key={k} style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13 }}>
            <span style={{ width: 10, height: 10, borderRadius: 3, background: POLE[k] }} />
            {POLE_LABEL[k]}: <strong style={{ fontVariantNumeric: "tabular-nums" }}>{totals[k]}</strong>
            <span style={muted}>({Math.round((totals[k] / sum) * 100)}%)</span>
          </span>
        ))}
      </div>
    </div>
  );
}

const MAX_BARS = 30;

/** Net score per session as diverging bars around zero, with the red-zone window marked. */
function Scoreboard({ sessions, windowIds = [], selectedId, onSelect }) {
  const [hover, setHover] = useState(null);
  const shown = sessions.filter((s) => s.net_score !== null).slice(-MAX_BARS);
  if (!shown.length) return null;
  const inWindow = new Set(windowIds);
  const W = 720; const H = 240; const padL = 36; const padR = 12; const padT = 16; const padB = 34;
  const maxAbs = Math.max(2, ...shown.map((s) => Math.abs(s.net_score)));
  const y = (v) => padT + ((maxAbs - v) / (2 * maxAbs)) * (H - padT - padB);
  const slot = (W - padL - padR) / shown.length;
  const barW = Math.max(6, Math.min(36, slot * 0.6));
  const ticks = [maxAbs, Math.round(maxAbs / 2), 0, -Math.round(maxAbs / 2), -maxAbs].filter((v, i, a) => a.indexOf(v) === i);
  const h = hover !== null ? shown[hover] : null;

  return (
    <div className="card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={sectionTitle}><Activity size={17} color="var(--color-primary-dark)" /> Session scoreboard</div>
      <span style={muted}>Net emotion score per session (sum of +1 / 0 / −1 over its entries). Click a bar to explore that session below.</span>
      <div style={{ position: "relative" }}>
        <svg viewBox={`0 0 ${W} ${H}`} style={{ width: "100%", height: "auto", display: "block" }} role="img"
          aria-label="Net emotion score per session" onMouseLeave={() => setHover(null)}>
          {ticks.map((v) => (
            <g key={v}>
              <line x1={padL} x2={W - padR} y1={y(v)} y2={y(v)} stroke={v === 0 ? "#8A8F98" : "#EEF0F2"} strokeWidth={v === 0 ? 1.5 : 1} />
              <text x={padL - 6} y={y(v) + 4} textAnchor="end" fontSize="11" fill="#6F7280">{v > 0 ? `+${v}` : v}</text>
            </g>
          ))}
          {shown.map((s, i) => {
            const cx = padL + slot * i + slot / 2;
            const v = s.net_score;
            const top = v >= 0 ? y(v) : y(0);
            const height = Math.max(v === 0 ? 2 : 3, Math.abs(y(v) - y(0)));
            const color = v > 0 ? POLE.positive : v < 0 ? POLE.negative : POLE.neutral;
            const selected = s.id === selectedId;
            return (
              <g key={s.id} style={{ cursor: "pointer" }} onClick={() => onSelect(s.id)} onMouseEnter={() => setHover(i)}>
                <rect x={padL + slot * i} y={padT} width={slot} height={H - padT - padB} fill={hover === i ? "#F4F6F8" : "transparent"} />
                {inWindow.has(s.id) && (
                  <rect x={padL + slot * i + 1} y={H - padB + 3} width={slot - 2} height={3} rx={1.5} fill="#A93C3C" opacity={0.55} />
                )}
                <rect x={cx - barW / 2} y={v === 0 ? y(0) - 1 : top} width={barW} height={height} rx={4} fill={color}
                  stroke={selected ? "#1A1A2E" : "none"} strokeWidth={selected ? 2 : 0} />
                {v === 0 && <text x={cx} y={y(0) - 6} textAnchor="middle" fontSize="11" fill="#6F7280">0</text>}
                {(shown.length <= 16 || i % Math.ceil(shown.length / 16) === 0) && (
                  <text x={cx} y={H - padB + 20} textAnchor="middle" fontSize="11" fill="#6F7280">{sessionShort(s)}</text>
                )}
              </g>
            );
          })}
        </svg>
        {h && (
          <div style={{
            position: "absolute", top: 4, left: `${Math.min(78, Math.max(2, ((padL + slot * hover) / W) * 100))}%`,
            background: "var(--color-surface)", border: "1px solid var(--color-border)", borderRadius: 8,
            boxShadow: "0 4px 14px rgba(0,0,0,0.08)", padding: "8px 10px", fontSize: 12, pointerEvents: "none", minWidth: 170
          }}>
            <div style={{ fontWeight: 700 }}>{sessionLabel(h)}</div>
            <div style={muted}>{new Date(h.started_at).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</div>
            <div style={{ marginTop: 4 }}>Net score <strong>{formatScore(h.net_score)}</strong> · {h.entries.length} {h.entries.length === 1 ? "entry" : "entries"}</div>
            <div style={muted}>{h.positive} positive · {h.neutral} neutral · {h.negative} negative</div>
            {h.arc_type && <div style={muted}>Arc: {h.arc_type}</div>}
          </div>
        )}
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 14, alignItems: "center" }}>
        <Legend />
        {windowIds.length > 0 && (
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6, ...muted }}>
            <span style={{ width: 14, height: 3, borderRadius: 2, background: "#A93C3C", opacity: 0.55 }} /> Counted for the red zone
          </span>
        )}
        {sessions.filter((s) => s.net_score !== null).length > MAX_BARS && <span style={muted}>Showing the latest {MAX_BARS} sessions.</span>}
      </div>
    </div>
  );
}

/** SoulScribe's per-session summary: what stood out, what arrived, what faded. */
function sessionSummary(session) {
  const entries = session.entries;
  const counts = {};
  entries.forEach((e) => e.emotions.forEach((l) => { counts[l] = (counts[l] || 0) + 1; }));
  const top = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([l]) => l);
  const first = new Set(entries[0]?.emotions || []);
  const last = new Set(entries[entries.length - 1]?.emotions || []);
  const added = entries.length > 1 ? [...last].filter((l) => !first.has(l)).slice(0, 3) : [];
  const faded = entries.length > 1 ? [...first].filter((l) => !last.has(l)).slice(0, 2) : [];
  const neg = (set) => [...set].filter((l) => polarityOf(l) === "negative").length;
  const pos = (set) => [...set].filter((l) => polarityOf(l) === "positive").length;
  const lighter = entries.length > 1 && neg(first) > neg(last) && pos(last) > pos(first);
  return { top, added, faded, lighter };
}

/** Rows = emotions, columns = entries in time order; a filled cell = that emotion was detected. */
function SessionDetail({ session }) {
  const emotions = useMemo(() => {
    const seen = [];
    session.entries.forEach((e) => e.emotions.forEach((l) => { if (!seen.includes(l)) seen.push(l); }));
    const order = { negative: 0, neutral: 1, positive: 2 };
    return seen.sort((a, b) => order[polarityOf(a)] - order[polarityOf(b)] || a.localeCompare(b));
  }, [session]);
  const sum = sessionSummary(session);
  const cell = 26;

  return (
    <div className="card" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "baseline", gap: 10 }}>
        <div style={sectionTitle}>{sessionLabel(session)}</div>
        <span style={muted}>{new Date(session.started_at).toLocaleString([], { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })}</span>
        <span style={{ fontSize: 13 }}>Net score <strong>{formatScore(session.net_score)}</strong></span>
        {session.arc_type && <span className="badge badge-muted" title="First 60% of the session's entries vs the rest">Arc: {session.arc_type}</span>}
      </div>

      {emotions.length > 0 && (
        <div style={{ overflowX: "auto" }}>
          <table style={{ borderCollapse: "separate", borderSpacing: 2, fontSize: 11 }}>
            <thead>
              <tr>
                <th />
                {session.entries.map((e) => (
                  <th key={e.id} style={{ ...muted, fontSize: 10, fontWeight: 600, width: cell, textAlign: "center" }}
                    title={`Entry ${e.entry_number}${e.thread_number ? `, thread ${e.thread_number}` : ""}: score ${formatScore(e.score)}`}>
                    {e.entry_number}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {emotions.map((l) => (
                <tr key={l}>
                  <th scope="row" style={{ textAlign: "right", paddingRight: 8, fontWeight: 500, whiteSpace: "nowrap" }}>
                    {cap(l)} <span style={{ color: "var(--color-text-muted)" }}>{formatScore(polarityOf(l) === "positive" ? 1 : polarityOf(l) === "negative" ? -1 : 0)}</span>
                  </th>
                  {session.entries.map((e) => {
                    const on = e.emotions.includes(l);
                    return (
                      <td key={e.id} title={`${cap(l)} ${on ? "detected" : "not detected"} in entry ${e.entry_number}`}
                        style={{ width: cell, height: 20, borderRadius: 4, background: on ? POLE[polarityOf(l)] : "#F4F5F7" }} />
                    );
                  })}
                </tr>
              ))}
              <tr>
                <th scope="row" style={{ textAlign: "right", paddingRight: 8, fontWeight: 700 }}>Entry score</th>
                {session.entries.map((e) => (
                  <td key={e.id} style={{ textAlign: "center", fontWeight: 700, fontVariantNumeric: "tabular-nums" }}>{formatScore(e.score)}</td>
                ))}
              </tr>
            </tbody>
          </table>
          <div style={{ marginTop: 8 }}><Legend /></div>
        </div>
      )}

      <div style={{ background: "var(--color-bg)", border: "1px solid var(--color-border)", borderRadius: "var(--radius-sm)", padding: 12, fontSize: 13, lineHeight: 1.6 }}>
        {sum.top.length > 0 && <div><strong>What stood out:</strong> {sum.top.map(cap).join(", ")}</div>}
        {sum.added.length > 0 && <div><strong>New feelings that found their way in:</strong> {sum.added.map(cap).join(", ")}</div>}
        {sum.faded.length > 0 && <div><strong>Emotions that stepped back:</strong> {sum.faded.map(cap).join(", ")}</div>}
        {sum.lighter && <div><strong>The shift:</strong> a quiet move toward something lighter.</div>}
        {!sum.top.length && <div>No emotions were detected in this session.</div>}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Support plan                                                        */
/* ------------------------------------------------------------------ */

const emptyContact = () => ({ name: "", relationship: "", email: "", phone: "", ok_to_notify: false });
const fromPlan = (p) => ({
  registration_contact: p.registration_contact
    ? { name: p.registration_contact.name, relationship: p.registration_contact.relationship || "", phone: p.registration_contact.phone || "", email: p.registration_contact.email || "" }
    : null,
  contacts: p.contacts.map((c) => ({ ...c, relationship: c.relationship || "", phone: c.phone || "" })),
  coping_activities: [...p.coping_activities]
});

function ContactFields({ contact, onChange, children }) {
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 8, alignItems: "center" }}>
      <input className="input-field" placeholder="Name" value={contact.name} onChange={(e) => onChange("name", e.target.value)} aria-label="Contact name" />
      <input className="input-field" placeholder="Relationship (e.g. friend)" value={contact.relationship} onChange={(e) => onChange("relationship", e.target.value)} aria-label="Relationship" />
      <input className="input-field" type="email" placeholder="Email" value={contact.email} onChange={(e) => onChange("email", e.target.value)} aria-label="Contact email" />
      <input className="input-field" placeholder="Phone" value={contact.phone} onChange={(e) => onChange("phone", e.target.value)} aria-label="Contact phone" />
      {children}
    </div>
  );
}

function SupportPlanEditor({ onNotification, onSaved }) {
  const plan = useAsyncData(getSupportPlan, [], null);
  const [draft, setDraft] = useState(null);
  const [activityInput, setActivityInput] = useState("");
  const [saving, setSaving] = useState(false);
  const current = draft || (plan.data ? fromPlan(plan.data) : null);
  const helpful = plan.data?.helpful_activities || [];

  const update = (fn) => setDraft((d) => fn(structuredClone(d || fromPlan(plan.data))));
  const setContact = (i, field, value) => update((d) => { d.contacts[i][field] = value; return d; });
  const setPrimary = (field, value) => update((d) => { d.registration_contact[field] = value; return d; });

  const save = async () => {
    setSaving(true);
    try {
      const rc = current.registration_contact;
      const body = {
        contacts: current.contacts.filter((c) => c.name.trim() || c.email.trim()).map((c) => ({
          ...(c.id ? { id: c.id } : {}),
          name: c.name.trim(), email: c.email.trim(),
          relationship: c.relationship?.trim() || null, phone: c.phone?.trim() || null,
          ok_to_notify: Boolean(c.ok_to_notify)
        })),
        coping_activities: current.coping_activities
      };
      if (rc) {
        body.registration_contact = {
          name: rc.name.trim(), relationship: rc.relationship.trim() || null,
          phone: rc.phone.trim() || null, email: rc.email.trim() || null
        };
      }
      const saved = await saveSupportPlan(body);
      plan.setData(saved);
      setDraft(null);
      onNotification?.("Support plan saved", "Your trusted contact and coping activities were updated.");
      onSaved?.();
    } catch (err) {
      onNotification?.("Support plan not saved", describeError(err));
    } finally {
      setSaving(false);
    }
  };

  const label = { fontSize: 12, fontWeight: 700, color: "var(--color-text-muted)" };

  return (
    <div className="card" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={sectionTitle}><HeartHandshake size={17} color="var(--color-primary-dark)" /> Your support plan</div>
      <span style={muted}>
        Used by the daily check-in when your recent sessions have been heavy. If three daily check-ins in a row are skipped or left unanswered,
        your trusted contact is emailed to check in on you. Your journal text is never shared.
      </span>
      <LoadState loading={plan.loading} error={plan.error} onRetry={plan.reload} />
      {current && (
        <>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={label}>TRUSTED CONTACT (FROM YOUR REGISTRATION)</div>
            {current.registration_contact ? (
              <>
                <ContactFields contact={current.registration_contact} onChange={setPrimary} />
                {!current.registration_contact.email && (
                  <span role="alert" style={{ fontSize: 12, color: "#A93C3C" }}>
                    Add an email address so your trusted contact can be reached if you need support.
                  </span>
                )}
              </>
            ) : (
              <span style={muted}>No trusted contact was added at registration. Add someone below.</span>
            )}
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={label}>OTHER PEOPLE YOU COULD REACH OUT TO</div>
            {current.contacts.map((c, i) => (
              <div key={c.id || `new-${i}`} style={{ paddingBottom: 8, borderBottom: "1px dashed var(--color-border)" }}>
                <ContactFields contact={c} onChange={(f, v) => setContact(i, f, v)}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
                      <input type="checkbox" checked={Boolean(c.ok_to_notify)} onChange={(e) => setContact(i, "ok_to_notify", e.target.checked)} />
                      May also be emailed
                    </label>
                    <button type="button" className="btn btn-outline" aria-label={`Remove ${c.name || "contact"}`}
                      onClick={() => update((d) => { d.contacts.splice(i, 1); return d; })}>
                      <Trash2 size={14} />
                    </button>
                  </div>
                </ContactFields>
              </div>
            ))}
            {current.contacts.length < 5 && (
              <button type="button" className="btn btn-outline" style={{ alignSelf: "flex-start" }}
                onClick={() => update((d) => { d.contacts.push(emptyContact()); return d; })}>
                <Plus size={14} /> <span>Add another contact</span>
              </button>
            )}
          </div>

          <div>
            <div style={{ ...label, marginBottom: 6 }}>WHAT HAS HELPED YOU BEFORE</div>
            {helpful.length ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 4, marginBottom: 10 }}>
                {helpful.map((a) => (
                  <div key={a.label} style={{ fontSize: 13 }}>
                    <strong>{a.label}</strong>
                    <span style={muted}> · helped {a.helped} of {a.times} {a.times === 1 ? "time" : "times"} you wrote about it{a.last_used ? `, last on ${fmtDay(a.last_used)}` : ""}</span>
                  </div>
                ))}
              </div>
            ) : (
              <p style={{ ...muted, marginTop: 0 }}>When your entries mention things you did to feel better, the ones that helped will appear here automatically.</p>
            )}
            <div style={{ ...label, marginBottom: 6 }}>YOUR OWN IDEAS</div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 8 }}>
              {current.coping_activities.map((a) => (
                <span key={a} className="badge badge-primary" style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                  {a}
                  <button type="button" aria-label={`Remove ${a}`} onClick={() => update((d) => { d.coping_activities = d.coping_activities.filter((x) => x !== a); return d; })}
                    style={{ background: "none", border: "none", cursor: "pointer", padding: 0, color: "inherit", lineHeight: 1 }}>×</button>
                </span>
              ))}
            </div>
            <input className="input-field" placeholder="Add an activity and press Enter (e.g. a 10-minute walk)" value={activityInput}
              onChange={(e) => setActivityInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && activityInput.trim()) {
                  e.preventDefault();
                  const a = activityInput.trim();
                  update((d) => { if (!d.coping_activities.includes(a)) d.coping_activities.push(a); return d; });
                  setActivityInput("");
                }
              }} />
          </div>

          <button type="button" className="btn btn-primary" onClick={save} disabled={saving || !draft} style={{ alignSelf: "flex-end" }}>
            {saving ? <Loader2 size={15} className="spin-anim" /> : <Save size={15} />} <span>Save plan</span>
          </button>
        </>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */

export default function EmotionalArcView({ onNotification }) {
  const arc = useAsyncData(getEmotionalArc, [], null);
  const sessions = arc.data?.sessions || [];
  const status = arc.data?.status || null;
  const [selectedId, setSelectedId] = useState(null);
  const selected = sessions.find((s) => s.id === selectedId) || sessions[sessions.length - 1] || null;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <div>
        <h1 style={{ fontFamily: "var(--font-display)", fontSize: 24, fontWeight: 800 }}>Emotional Arc</h1>
        <p style={{ fontSize: 14, color: "var(--color-text-muted)" }}>
          Each session reveals a journey. See how your emotions evolved, session by session.
        </p>
      </div>

      <LoadState loading={arc.loading} error={arc.error} onRetry={arc.reload} label="Loading your emotional arc..." />
      {!arc.loading && !arc.error && (
        <>
          <StatusBanner status={status} />
          {status?.status === "red_zone" && status.show_checkin && (
            <RedZoneCheckIn status={status} onDone={arc.reload} onNotification={onNotification} />
          )}
          {!sessions.length ? (
            <div className="card" style={{ textAlign: "center", padding: 28, ...muted, fontSize: 13 }}>
              No emotion data yet. Write a few journal entries and your arc will appear here.
            </div>
          ) : (
            <>
              <BalanceBar sessions={sessions} />
              <Scoreboard sessions={sessions} windowIds={status?.session_ids || []} selectedId={selected?.id} onSelect={setSelectedId} />
              {selected && (
                <>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <label htmlFor="arc-session" style={{ fontSize: 13, fontWeight: 600 }}>Explore a session</label>
                    <select id="arc-session" className="input-field" style={{ maxWidth: 260 }} value={selected.id} onChange={(e) => setSelectedId(e.target.value)}>
                      {[...sessions].reverse().map((s) => (
                        <option key={s.id} value={s.id}>{sessionLabel(s)} · {fmtDay(s.started_at)} · net {formatScore(s.net_score)}</option>
                      ))}
                    </select>
                  </div>
                  <SessionDetail session={selected} />
                </>
              )}
            </>
          )}
          <SupportPlanEditor onNotification={onNotification} onSaved={arc.reload} />
        </>
      )}
    </div>
  );
}
