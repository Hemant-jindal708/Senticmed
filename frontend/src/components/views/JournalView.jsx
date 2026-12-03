import React, { useEffect, useState } from 'react';
import {
  PenSquare,
  Search,
  Tag as TagIcon,
  Trash2,
  Brain,
  Filter,
  CheckCircle2,
  Sparkles,
  X,
  Lock,
  Users,
  Loader2,
  AlertCircle,
  RefreshCw,
  Pencil,
  Mic,
  Type,
  Cpu
} from 'lucide-react';
import { MOOD_DEFINITIONS } from '../../data/mockData';
import { describeError } from '../../services/apiClient';
import { useDraftState } from '../../hooks/useDraftState';
import SentimentBar from '../SentimentBar';
import VoiceRecorder from '../journal/VoiceRecorder';
import EmotionBreakdown from '../journal/EmotionBreakdown';
import SoulConversation, { EmotionScoreChips } from '../journal/SoulConversation';
import { voiceJournalSupported, getModelStatus } from '../../services/journalService';
import { getCurrentSession } from '../../services/soulService';

const DECISION_TEXT = {
  agree: "Your voice and your words point to the same emotion.",
  conflict: "Your voice and your words differed; your words were weighted more (70/30).",
  voice_neutral: "Your voice sounded neutral, so the result is based on your words.",
  voice_only_no_text_model: "Based on your tone of voice (text model not installed yet).",
  no_speech: "No words were detected, so the result is based on your tone of voice."
};

const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
const humanize = (s) => cap(String(s || "").replace(/_/g, " "));

function ModelStatusChip({ status }) {
  if (!status) return null;
  let label;
  let tone = "badge-muted";
  if (status.mode === "sandbox") label = "Sandbox: demo analysis";
  else if (status.mode === "builtin") label = "AI: built-in rules (model service not connected)";
  else if (status.mode === "offline") label = "AI model service offline: using built-in rules";
  else {
    tone = "badge-primary";
    label = `AI models live${status.device ? ` (${status.device.toUpperCase()})` : ""}: voice ${status.voice ? "on" : "off"}, text ${status.text ? `on${status.textModel ? ` (${status.textModel})` : ""}` : "built-in"}, CBT/intent ${status.llm ? "LLM" : "built-in"}`;
  }
  return (
    <span className={`badge ${tone}`} style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 11 }}>
      <Cpu size={12} /> {label}
    </span>
  );
}

export default function JournalView({
  entries = [],
  loading = false,
  error = "",
  onReload,
  onAdd,
  onAddVoice,
  onDelete,
  onSetVisibility,
  onEdit,
  onNotification
}) {
  // Composer fields survive navigating to other screens (in-memory only, cleared on sign-out)
  const [text, setText] = useDraftState("journal.text", "");
  const [privacy, setPrivacy] = useDraftState("journal.privacy", "shared"); // 'private' or 'shared'
  const [tagInput, setTagInput] = useState("");
  const [tags, setTags] = useDraftState("journal.tags", ["reflection"]);
  const [reflectionText, setReflectionText] = useDraftState("journal.reflection", "");
  const [searchQuery, setSearchQuery] = useState("");
  const [filterMood, setFilterMood] = useState("all");
  const [saving, setSaving] = useState(false);
  const [busyEntryId, setBusyEntryId] = useState(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);
  const [editing, setEditing] = useState(null); // { id, text, reflection, mood }
  const [composeMode, setComposeMode] = useDraftState("journal.mode", "text"); // 'text' | 'voice'
  // The conversation (thread) new entries continue; null -> the next entry starts a new thread.
  // Cleared on sign-out with the other drafts, so every login starts fresh.
  const [activeThreadId, setActiveThreadId] = useDraftState("journal.threadId", null);
  const [pendingText, setPendingText] = useState("");
  const activeTurns = activeThreadId
    ? entries.filter((e) => e.threadId === activeThreadId).sort((a, b) => a.timestamp - b.timestamp)
    : [];
  const startNewThread = () => setActiveThreadId(null);
  const [currentSessionId, setCurrentSessionId] = useState(null);
  const fromEarlierSession = Boolean(currentSessionId && activeTurns.length && activeTurns[0].sessionId !== currentSessionId);
  const [modelStatus, setModelStatus] = useState(null);
  const canUseVoice = Boolean(onAddVoice) && voiceJournalSupported();
  const voiceMode = composeMode === "voice" && canUseVoice;
  const voiceModelDown = modelStatus && (modelStatus.mode === "offline" || modelStatus.mode === "builtin" ||
    (modelStatus.mode === "live" && !modelStatus.voice));

  useEffect(() => {
    let cancelled = false;
    getModelStatus().then((s) => { if (!cancelled) setModelStatus(s); });
    getCurrentSession().then((s) => { if (!cancelled && s) setCurrentSessionId(s.id); });
    return () => { cancelled = true; };
  }, []);

  const notifyIfHighSeverity = (entry) => {
    if (entry?.severity === "high") {
      onNotification(
        "Support Is Available",
        "Your entry suggests you may be going through a lot. If you are in danger, call your local emergency number or a crisis line now."
      );
    }
  };

  /** Returns true when the voice entry was saved (the recorder then resets). */
  const handleSaveVoice = async (audio) => {
    if (saving) return false;
    setSaving(true);
    const submitted = { tags, reflection: reflectionText };
    try {
      setPendingText("");
      const created = await onAddVoice({ audio, privacy, tags, reflection: reflectionText, threadId: activeThreadId });
      if (created.threadId) setActiveThreadId(created.threadId);
      if (created.sessionId) setCurrentSessionId(created.sessionId);
      onNotification(
        "Voice Entry Saved",
        `Transcribed and saved (${created.privacy === "shared" ? "shared with your consented doctors" : "private"}). Detected emotion: ${cap(created.detectedEmotion) || created.mood}.`
      );
      notifyIfHighSeverity(created);
      setTags((current) => (current === submitted.tags ? ["reflection"] : current));
      setReflectionText((current) => (current === submitted.reflection ? "" : current));
      return true;
    } catch (err) {
      onNotification("Voice Entry Failed", describeError(err));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const handleSaveEdit = async () => {
    if (!editing.text.trim()) {
      onNotification("Input Required", "An entry cannot be empty.");
      return;
    }
    setBusyEntryId(editing.id);
    try {
      const updated = await onEdit(editing.id, {
        text: editing.text.trim(),
        reflection: editing.reflection,
        mood: editing.mood
      });
      setEditing(null);
      onNotification("Entry Updated", "Your changes were saved.");
      if (updated?.severity === "high") {
        onNotification(
          "Support Is Available",
          "Your entry suggests you may be going through a lot. If you are in danger, call your local emergency number or a crisis line now."
        );
      }
    } catch (err) {
      onNotification("Update Failed", describeError(err));
    } finally {
      setBusyEntryId(null);
    }
  };

  const handleAddTag = (e) => {
    if (e.key === 'Enter' && tagInput.trim()) {
      e.preventDefault();
      if (!tags.includes(tagInput.trim())) {
        setTags([...tags, tagInput.trim()]);
      }
      setTagInput("");
    }
  };

  const handleRemoveTag = (tagToRemove) => {
    setTags(tags.filter(t => t !== tagToRemove));
  };

  const handleSave = async (e) => {
    e.preventDefault();
    if (!text.trim()) {
      onNotification("Input Required", "Please enter your thoughts before saving.");
      return;
    }
    if (saving) return;

    setSaving(true);
    const submitted = { text, tags, reflection: reflectionText };
    try {
      setPendingText(text);
      const created = await onAdd({ text, privacy, tags, reflection: reflectionText, threadId: activeThreadId });
      if (created.threadId) setActiveThreadId(created.threadId);
      if (created.sessionId) setCurrentSessionId(created.sessionId);
      onNotification(
        "Journal Saved",
        `Entry saved (${created.privacy === "shared" ? "Shared with your consented doctors" : "Private"}).`
      );
      notifyIfHighSeverity(created);
      // Reset only after the server confirmed the save, and never discard anything typed meanwhile
      setText((current) => (current === submitted.text ? "" : current));
      setTags((current) => (current === submitted.tags ? ["reflection"] : current));
      setReflectionText((current) => (current === submitted.reflection ? "" : current));
    } catch (err) {
      onNotification("Save Failed", describeError(err));
    } finally {
      setSaving(false);
      setPendingText("");
    }
  };

  const handleDelete = async (id) => {
    if (confirmDeleteId !== id) {
      setConfirmDeleteId(id);
      return;
    }
    setConfirmDeleteId(null);
    setBusyEntryId(id);
    try {
      await onDelete(id);
      onNotification("Entry Removed", "Journal entry permanently deleted.");
    } catch (err) {
      onNotification("Delete Failed", describeError(err));
    } finally {
      setBusyEntryId(null);
    }
  };

  const handleToggleVisibility = async (item) => {
    const next = item.privacy === "shared" ? "private" : "shared";
    setBusyEntryId(item.id);
    try {
      await onSetVisibility(item.id, next);
      onNotification(
        "Sharing Updated",
        next === "shared" ? "Entry is now shared with your consented doctors." : "Entry is now private."
      );
    } catch (err) {
      onNotification("Update Failed", describeError(err));
    } finally {
      setBusyEntryId(null);
    }
  };  const filteredEntries = entries.filter((e) => {
    const matchesSearch = e.text.toLowerCase().includes(searchQuery.toLowerCase()) ||
                          e.tags.some(t => t.toLowerCase().includes(searchQuery.toLowerCase()));
    const matchesFilter = filterMood === "all" || e.mood === filterMood;
    return matchesSearch && matchesFilter;
  });

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
      {/* View Header */}
      <div>
        <h1 style={{ fontFamily: "var(--font-display)", fontSize: 24, fontWeight: 800 }}>Journal & Reflection Studio</h1>
        <p style={{ fontSize: 14, color: "var(--color-text-muted)" }}>
          Log your daily thoughts, practice CBT reframing, and manage clinical visibility permissions.
        </p>
        <div style={{ marginTop: 8 }}>
          <ModelStatusChip status={modelStatus} />
        </div>
      </div>

      <div className="app-split-2-1">
        {/* Left Column: Journal Composer */}
        <div className="card" style={{ display: "flex", flexDirection: "column", gap: 20 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <PenSquare size={18} color="var(--color-primary-dark)" />
            <h2 style={{ fontSize: 16, fontWeight: 700 }}>{activeTurns.length ? "Continue the Conversation" : "New Entry"}</h2>
          </div>

          <SoulConversation turns={activeTurns} pendingText={pendingText} saving={saving} onNewThread={startNewThread} />
          {fromEarlierSession && !saving && (
            <div style={{ fontSize: 11, color: "var(--color-text-muted)", marginTop: -10 }}>
              This conversation is from an earlier session. Writing now starts a new thread in your current session.
            </div>
          )}

          {/* Entry mode: type or speak */}
          <div>
            <label style={{ fontSize: 12, fontWeight: 700, color: "var(--color-text-muted)", display: "block", marginBottom: 6 }}>
              HOW DO YOU WANT TO JOURNAL?
            </label>
            <div className="segmented-control">
              <button
                type="button"
                onClick={() => setComposeMode("text")}
                className={`segmented-tab ${!voiceMode ? "active" : ""}`}
              >
                <Type size={15} />
                <span>Type</span>
              </button>
              <button
                type="button"
                onClick={() => setComposeMode("voice")}
                className={`segmented-tab ${voiceMode ? "active" : ""}`}
                disabled={!canUseVoice}
                title={canUseVoice ? "Record a voice entry" : "Voice journaling needs the live portal and a browser with microphone support"}
              >
                <Mic size={15} />
                <span>Speak</span>
              </button>
            </div>
            {!canUseVoice && (
              <div style={{ fontSize: 11, color: "var(--color-text-muted)", marginTop: 6 }}>
                Voice journaling is available in the live portal on a browser with microphone support.
              </div>
            )}
          </div>

          {/* Privacy Toggle (Private vs Shared with Doctor) */}
          <div>
            <label style={{ fontSize: 12, fontWeight: 700, color: "var(--color-text-muted)", display: "block", marginBottom: 6 }}>
              VISIBILITY & CLINICAL PRIVACY
            </label>
            <div className="segmented-control">
              <button
                type="button"
                onClick={() => setPrivacy("shared")}
                className={`segmented-tab ${privacy === "shared" ? "active" : ""}`}
              >
                <Users size={15} />
                <span>Shared with Doctor</span>
              </button>
              <button
                type="button"
                onClick={() => setPrivacy("private")}
                className={`segmented-tab ${privacy === "private" ? "active" : ""}`}
              >
                <Lock size={15} />
                <span>Private Only</span>
              </button>
            </div>
            <div style={{ fontSize: 11, color: "var(--color-text-muted)", marginTop: 6 }}>
              {privacy === "shared"
                ? "✓ Authorized care coordinator can review this entry."
                : "🔒 Strictly private. Hidden from doctor portal & clinical views."}
            </div>
          </div>

          {voiceMode ? (
            <div>
              <label style={{ fontSize: 12, fontWeight: 700, color: "var(--color-text-muted)", display: "block", marginBottom: 6 }}>
                VOICE ENTRY
              </label>
              {voiceModelDown && (
                <div role="alert" style={{ fontSize: 12, color: "#C0392B", marginBottom: 8 }}>
                  The voice model service is not available right now, so saving a recording will fail. You can type your entry instead.
                </div>
              )}
              <VoiceRecorder onSubmit={handleSaveVoice} busy={saving} />
              <div style={{ fontSize: 11, color: "var(--color-text-muted)", marginTop: 6 }}>
                Your mood is detected from your voice and words. You can correct it afterwards with Edit.
              </div>
            </div>
          ) : (<>
          {/* Text Area */}
          <div>
            <label style={{ fontSize: 12, fontWeight: 700, color: "var(--color-text-muted)", display: "block", marginBottom: 6 }}>
              JOURNAL THOUGHTS & REFLECTIONS
            </label>
            <textarea
              className="input-field"
              rows={5}
              placeholder={activeTurns.length
                ? "Reply to SoulScribe, or keep writing about what's on your mind..."
                : "What is on your mind today? Describe your feelings, environment, or triggers..."}
              value={text}
              onChange={(e) => setText(e.target.value)}
              maxLength={2000}
              style={{ resize: "vertical", height: "auto" }}
            />
            <div style={{ textAlign: "right", fontSize: 11, color: "var(--color-text-muted)", marginTop: 4 }}>
              {text.length} / 2000 characters
            </div>
          </div>
          </>)}

          {/* CBT Reflection Prompt */}
          <div style={{ background: "var(--color-bg)", padding: 14, borderRadius: "var(--radius-sm)", border: "1px solid var(--color-border)" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, fontWeight: 700, color: "var(--color-primary-dark)", marginBottom: 4 }}>
              <Brain size={15} />
              <span>CBT Reframing Prompt</span>
            </div>
            <p style={{ fontSize: 12, color: "var(--color-text-muted)", marginBottom: 8 }}>
              What is one thought behind how you feel right now, and is there a kinder or more balanced way to look at it?
            </p>
            <input
              type="text"
              className="input-field"
              placeholder="Optional CBT reflection notes..."
              value={reflectionText}
              onChange={(e) => setReflectionText(e.target.value)}
            />
          </div>

          {/* Tags */}
          <div>
            <label style={{ fontSize: 12, fontWeight: 700, color: "var(--color-text-muted)", display: "block", marginBottom: 6 }}>
              TAGS (PRESS ENTER TO ADD)
            </label>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 8 }}>
              {tags.map((t) => (
                <span key={t} className="badge badge-primary" style={{ cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 4 }} onClick={() => handleRemoveTag(t)}>
                  #{t} <X size={12} />
                </span>
              ))}
            </div>
            <div className="input-group">
              <span className="input-icon-left">
                <TagIcon size={16} />
              </span>
              <input
                type="text"
                className="input-field"
                placeholder="Add tag (e.g. work, stress, sleep)..."
                value={tagInput}
                onChange={(e) => setTagInput(e.target.value)}
                onKeyDown={handleAddTag}
              />
            </div>
          </div>

          {/* Action Buttons (voice entries are saved from the recorder) */}
          {!voiceMode && (
          <div style={{ display: "flex", gap: 12, justifyContent: "flex-end", marginTop: 8 }}>
            <button
              type="button"
              onClick={() => { setText(""); setTags(["reflection"]); }}
              className="btn btn-outline"
            >
              Reset
            </button>
            <button
              type="button"
              onClick={handleSave}
              className="btn btn-primary"
              disabled={saving}
            >
              {saving ? <Loader2 size={16} className="spin-anim" /> : <CheckCircle2 size={16} />}
              <span>{saving ? "Reflecting..." : activeTurns.length ? "Reply" : "Reflect with SoulScribe"}</span>
            </button>
          </div>
          )}
        </div>

        {/* Right Column: Search, Filter, & Memory Bank */}
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <div className="card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <h3 style={{ fontSize: 15, fontWeight: 700 }}>Search Memory Bank</h3>
            <div className="input-group">
              <span className="input-icon-left">
                <Search size={16} />
              </span>
              <input
                type="text"
                className="input-field"
                placeholder="Search entries by text or tag..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>

            <div style={{ display: "flex", gap: 6, overflowX: "auto", paddingBottom: 4 }}>
              <button
                onClick={() => setFilterMood("all")}
                className={`btn btn-sm ${filterMood === "all" ? "btn-primary" : "btn-outline"}`}
              >
                All
              </button>
              {MOOD_DEFINITIONS.map(m => (
                <button
                  key={m.label}
                  onClick={() => setFilterMood(m.label)}
                  className={`btn btn-sm ${filterMood === m.label ? "btn-primary" : "btn-outline"}`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          {/* Filtered Entry List */}
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            {error && (
              <div className="card" role="alert" style={{ display: "flex", alignItems: "center", gap: 10, color: "#C0392B" }}>
                <AlertCircle size={18} />
                <span style={{ fontSize: 13, flex: 1 }}>Could not load your journal: {error}</span>
                {onReload && (
                  <button type="button" className="btn btn-outline btn-sm" onClick={onReload}>
                    <RefreshCw size={14} /> <span>Retry</span>
                  </button>
                )}
              </div>
            )}
            {loading ? (
              <div className="card" style={{ textAlign: "center", padding: 32, color: "var(--color-text-muted)" }}>
                <Loader2 size={28} className="spin-anim" style={{ margin: "0 auto" }} />
                <p style={{ marginTop: 8, fontSize: 13 }}>Loading your journal...</p>
              </div>
            ) : filteredEntries.length === 0 ? (
              <div className="card" style={{ textAlign: "center", padding: 32, color: "var(--color-text-muted)" }}>
                <Brain size={32} style={{ margin: "0 auto", opacity: 0.5 }} />
                <p style={{ marginTop: 8, fontSize: 13 }}>
                  {entries.length === 0 && !error
                    ? "No journal entries yet. Write your first entry to begin tracking your wellbeing."
                    : "No journal entries found matching your filter."}
                </p>
              </div>
            ) : (
              filteredEntries.map((item) => (
                <div key={item.id} className="card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <span className="badge badge-primary">{item.mood}</span>
                      {item.inputSource === "audio" && (
                        <span className="badge badge-muted" style={{ display: "inline-flex", alignItems: "center", gap: 3, fontSize: 10 }}>
                          <Mic size={11} /> Voice
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => handleToggleVisibility(item)}
                        disabled={busyEntryId === item.id}
                        title={item.privacy === "shared" ? "Click to make private" : "Click to share with your consented doctors"}
                        className={`badge ${item.privacy === "shared" ? "badge-primary" : "badge-muted"}`}
                        style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 10, border: "none", cursor: "pointer" }}
                      >
                        {item.privacy === "shared" ? <Users size={11} /> : <Lock size={11} />}
                        {item.privacy === "shared" ? "Shared with Doctor" : "Private"}
                      </button>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <span style={{ fontSize: 11, color: "var(--color-text-muted)" }}>{item.date}</span>
                      {onEdit && editing?.id !== item.id && (
                        <button
                          onClick={() => setEditing({ id: item.id, text: item.text, reflection: item.reflection || "", mood: item.mood })}
                          className="btn btn-ghost btn-sm"
                          title="Edit entry"
                          disabled={busyEntryId === item.id}
                        >
                          <Pencil size={14} />
                        </button>
                      )}
                      <button
                        onClick={() => handleDelete(item.id)}
                        onBlur={() => confirmDeleteId === item.id && setConfirmDeleteId(null)}
                        className={`btn btn-sm ${confirmDeleteId === item.id ? "btn-danger" : "btn-ghost"}`}
                        title={confirmDeleteId === item.id ? "Click again to permanently delete" : "Delete entry"}
                        disabled={busyEntryId === item.id}
                      >
                        {busyEntryId === item.id ? <Loader2 size={14} className="spin-anim" /> : <Trash2 size={14} />}
                        {confirmDeleteId === item.id && <span style={{ fontSize: 11 }}>Confirm</span>}
                      </button>
                    </div>
                  </div>

                  {editing?.id === item.id ? (
                    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                      <select
                        className="input-field"
                        aria-label="Mood"
                        value={editing.mood}
                        onChange={(e) => setEditing({ ...editing, mood: e.target.value })}
                      >
                        {MOOD_DEFINITIONS.map((m) => (
                          <option key={m.label} value={m.label}>{m.label}</option>
                        ))}
                      </select>
                      <textarea
                        className="input-field"
                        aria-label="Edit entry text"
                        rows={4}
                        maxLength={2000}
                        style={{ height: "auto" }}
                        value={editing.text}
                        onChange={(e) => setEditing({ ...editing, text: e.target.value })}
                      />
                      <input
                        type="text"
                        className="input-field"
                        aria-label="Edit reflection"
                        placeholder="Your CBT reflection (optional)"
                        value={editing.reflection}
                        onChange={(e) => setEditing({ ...editing, reflection: e.target.value })}
                      />
                      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                        <button type="button" className="btn btn-outline btn-sm" onClick={() => setEditing(null)} disabled={busyEntryId === item.id}>
                          Cancel
                        </button>
                        <button type="button" className="btn btn-primary btn-sm" onClick={handleSaveEdit} disabled={busyEntryId === item.id}>
                          {busyEntryId === item.id ? "Saving..." : "Save Changes"}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <p style={{ fontSize: 13, lineHeight: 1.5, color: "var(--color-text)" }}>
                      {item.text}
                    </p>
                  )}

                  {(item.voiceAnalysis || (item.detectedEmotion && item.isMockAnalysis === false && item.inputSource)) && (
                    <div style={{ background: "var(--color-bg)", padding: 8, borderRadius: 6, fontSize: 11, display: "flex", flexDirection: "column", gap: 4 }}>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                        <Brain size={12} color="var(--color-primary-dark)" />
                        <strong>AI detected: {cap(item.detectedEmotion)}</strong>
                        {item.emotionConfidence !== null && item.emotionConfidence !== undefined && (
                          <span style={{ color: "var(--color-text-muted)" }}>({Math.round(item.emotionConfidence * 100)}%)</span>
                        )}
                        {item.voiceAnalysis?.voiceSays && (
                          <span className="badge badge-muted" style={{ fontSize: 10 }}>Voice: {cap(item.voiceAnalysis.voiceSays)}</span>
                        )}
                        {item.voiceAnalysis?.textSays && (
                          <span className="badge badge-muted" style={{ fontSize: 10 }}>Words: {cap(item.voiceAnalysis.textSays)}</span>
                        )}
                      </div>
                      {DECISION_TEXT[item.voiceAnalysis?.decision] && (
                        <span style={{ color: "var(--color-text-muted)" }}>{DECISION_TEXT[item.voiceAnalysis.decision]}</span>
                      )}
                      {item.voiceAnalysis?.secondsAnalysed > 0 && (
                        <span style={{ color: "var(--color-text-muted)" }}>Voice tone analysed over {Math.round(item.voiceAnalysis.secondsAnalysed)} s of your recording.</span>
                      )}
                      <EmotionBreakdown
                        fineGrained={item.fineGrained}
                        voiceScores={item.voiceAnalysis?.voiceScores}
                        fusedScores={item.voiceAnalysis?.fusedScores}
                        ekmanScores={item.ekmanScores}
                      />
                    </div>
                  )}

                  {item.intent && item.intent.intent !== "general_reflection" && (
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 4, alignItems: "center", fontSize: 11 }}>
                      <span style={{ color: "var(--color-text-muted)", fontWeight: 600 }}>Topic:</span>
                      <span className="badge badge-muted" style={{ fontSize: 10 }}>{humanize(item.intent.intent)}</span>
                      {item.intent.triggers.map((t) => (
                        <span key={`t-${t}`} className="badge badge-warning" style={{ fontSize: 10 }}>trigger: {humanize(t)}</span>
                      ))}
                      {item.intent.coping.map((c) => (
                        <span key={`c-${c}`} className="badge badge-primary" style={{ fontSize: 10 }}>coping: {humanize(c)}</span>
                      ))}
                    </div>
                  )}

                  {item.reflectionPrompt && (
                    <div style={{ fontSize: 11, color: "var(--color-primary-dark)", display: "flex", gap: 6, alignItems: "flex-start" }}>
                      <Sparkles size={12} style={{ flexShrink: 0, marginTop: 2 }} />
                      <span><strong>CBT prompt:</strong> {item.reflectionPrompt}</span>
                    </div>
                  )}

                  {item.emotionLabels?.length > 0 && (
                    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                      <span style={{ fontSize: 11, color: "var(--color-text-muted)", fontWeight: 600 }}>Emotion score (+1 positive, −1 negative, 0 neutral)</span>
                      <EmotionScoreChips labels={item.emotionLabels} score={item.emotionScore} compact />
                    </div>
                  )}

                  {item.summary && (
                    <div style={{ fontSize: 11, color: "var(--color-text-muted)" }}>
                      <strong>Summary:</strong> {item.summary}
                    </div>
                  )}

                  {item.soulReflection && (
                    <button
                      type="button"
                      onClick={() => setActiveThreadId(item.threadId)}
                      title="Open this conversation above to read it or continue it"
                      style={{ textAlign: "left", background: "var(--color-primary-soft)", border: "1px solid #CBE7DC", borderRadius: 6, padding: 8, fontSize: 11, lineHeight: 1.5, color: "var(--color-text)", cursor: "pointer", fontFamily: "inherit" }}
                    >
                      <strong style={{ color: "var(--color-primary-dark)" }}>SoulScribe:</strong> {item.soulReflection.message}
                    </button>
                  )}

                  <SentimentBar value={item.sentiment} label="Multimodal Score" />

                  {item.reflection && (
                    <div style={{ background: "var(--color-bg)", padding: 8, borderRadius: 6, fontSize: 11, color: "var(--color-text-muted)" }}>
                      <strong>Reflection:</strong> {item.reflection}
                    </div>
                  )}

                  <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                    {item.tags.map(t => (
                      <span key={t} className="badge badge-muted" style={{ fontSize: 10 }}>#{t}</span>
                    ))}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
