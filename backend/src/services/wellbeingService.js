/**
 * Emotional arc, session scoreboard and red zone (ported from SoulScribe's emotion_arc.py,
 * emotion_monitor.py and user_settings.py).
 *
 * Scoring: every detected emotion is +1 (positive), -1 (negative) or 0 (neutral); an entry's
 * score is the sum of its emotions and a session's net score the sum of its entries.
 *
 * Red zone (same constants as SoulScribe):
 *   - look at the newest sessions (max 14) from the last 30 days, after the last escalation
 *   - no verdict until there are at least 5 sessions with emotions
 *   - red zone when 60%+ of them have a net negative score
 *   - a check-in is offered at most once every 24 h
 *   - 3 check-ins in a row where the user neither contacted anyone nor tried an activity
 *     -> escalation: an alert to the care team AND an email to trusted contacts who agreed
 *   - then a 7-day cool-off without check-ins
 */
const crypto = require('crypto');
const journalRepository = require('../repositories/journalRepository');
const sessionRepository = require('../repositories/journalSessionRepository');
const threadRepository = require('../repositories/journalThreadRepository');
const redZoneRepository = require('../repositories/redZoneRepository');
const userRepository = require('../repositories/userRepository');
const safetyService = require('./safetyService');
const mailService = require('./mailService');
const { scoreEntry } = require('./emotionScoring');
const { arcType } = require('./emotionScoring');
const { Timestamp } = require('../config/firebase/firestore');
const { httpError } = require('./accessPolicy');
const logger = require('../utils/logger');

const { supportPlans } = redZoneRepository;

const MAX_SESSIONS = 14;
const WINDOW_DAYS = 30;
const MIN_SESSIONS = 5;
const RED_ZONE_THRESHOLD = 0.6;
const CHECKIN_GAP_HOURS = 24;
const COOL_OFF_DAYS = 7;
const IGNORED_TO_ESCALATE = 3;

const HOUR = 3600000;
const DAY = 24 * HOUR;

const { tsMs } = require('../utils/time');
const isoOf = (msVal) => (msVal ? new Date(msVal).toISOString() : null);

const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// One red-zone evaluation at a time per user, so two requests never open two check-ins
const userLocks = new Map();
function withUserLock(userId, fn) {
  const prev = userLocks.get(userId) || Promise.resolve();
  const run = prev.catch(() => {}).then(fn);
  const tail = run.catch(() => {});
  userLocks.set(userId, tail);
  tail.then(() => { if (userLocks.get(userId) === tail) userLocks.delete(userId); });
  return run;
}

class WellbeingService {
  /**
   * All sessions with their scored entries, oldest first. Entries written before sessions
   * existed are grouped by day into "earlier" sessions, so older history still counts.
   */
  async _sessions(userId) {
    const [sessions, threads, entries] = await Promise.all([
      sessionRepository.listForUser(userId),
      threadRepository.listForUser(userId),
      journalRepository.listForAnalysis(userId, { limit: 1000 })
    ]);
    const threadNumber = new Map(threads.map((t) => [t.id, t.user_thread_number]));
    const groups = new Map();
    for (const s of sessions) {
      groups.set(s.id, { id: s.id, number: s.user_session_number || null, legacy: false, status: s.status, started: tsMs(s.started_at), ended: tsMs(s.ended_at), entries: [] });
    }
    for (const e of entries) {
      let key = e.session_id;
      if (!key || !groups.has(key)) {
        key = `earlier-${e.entry_date || 'undated'}`;
        if (!groups.has(key)) groups.set(key, { id: key, number: null, legacy: true, status: 'closed', started: Infinity, ended: 0, entries: [] });
      }
      const g = groups.get(key);
      const created = tsMs(e.created_at);
      if (g.legacy) {
        g.started = Math.min(g.started, created || Date.parse(`${e.entry_date}T12:00:00Z`) || 0);
        g.ended = Math.max(g.ended, created);
      }
      const scored = scoreEntry(e.detected_emotions);
      g.entries.push({
        id: e.id,
        created_at: isoOf(created),
        thread_number: e.thread_id ? threadNumber.get(e.thread_id) ?? null : null,
        emotions: scored.labels.map((l) => l.label),
        labels: scored.labels,
        score: scored.score
      });
    }

    const list = [...groups.values()]
      .filter((g) => g.entries.length)
      .sort((a, b) => a.started - b.started);
    return list.map((g) => {
      g.entries.sort((a, b) => Date.parse(a.created_at || 0) - Date.parse(b.created_at || 0));
      g.entries.forEach((e, j) => { e.entry_number = j + 1; });
      const counts = {};
      g.entries.forEach((e) => e.emotions.forEach((l) => { counts[l] = (counts[l] || 0) + 1; }));
      const top = Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([l]) => l);
      const hasEmotions = g.entries.some((e) => e.emotions.length);
      return {
        id: g.id,
        // the login session's number (same as the Threads page); null for day-grouped earlier entries
        session_number: g.number,
        legacy: g.legacy,
        status: g.status,
        started_at: isoOf(g.started),
        ended_at: isoOf(g.ended) || null,
        net_score: hasEmotions ? g.entries.reduce((s, e) => s + e.score, 0) : null,
        positive: g.entries.reduce((s, e) => s + e.labels.filter((l) => l.score > 0).length, 0),
        negative: g.entries.reduce((s, e) => s + e.labels.filter((l) => l.score < 0).length, 0),
        neutral: g.entries.reduce((s, e) => s + e.labels.filter((l) => l.score === 0).length, 0),
        arc_type: arcType(g.entries.map((e) => e.emotions)),
        dominant_emotion: top[0] || null,
        top_emotions: top.slice(0, 5),
        entries: g.entries.map(({ labels, ...rest }) => rest)
      };
    });
  }

  /** Emotional arc page: every session with its entries, scores and arc. */
  async arc(userId) {
    return withUserLock(userId, async () => {
      const sessions = await this._sessions(userId);
      return { sessions, status: await this._status(userId, sessions) };
    });
  }

  async status(userId) {
    return withUserLock(userId, async () => this._status(userId, await this._sessions(userId)));
  }

  /*
   * Daily check-in offers (red_zone_logs). While the red zone applies, one check-in is offered per
   * day ({ state: 'pending', offered_at }). It is resolved by the user's answer ('answered':
   * contact / activity / "not right now") or, when 24 h pass without an answer, it is 'missed'.
   * Missed counts as ignored, exactly like "not right now", so a user who stops opening the app is
   * still escalated after three days. sweepMissedCheckIns() settles missed offers every hour.
   */
  _offeredAt(l) {
    return tsMs(l.offered_at || l.created_at);
  }

  /** The red-zone window: newest sessions (max 14) from the last 30 days, after the last escalation. */
  _window(sessions, now, escalatedAt) {
    const cutoff = Math.max(now - WINDOW_DAYS * DAY, escalatedAt);
    const recent = sessions
      .filter((s) => Date.parse(s.started_at) >= cutoff && s.net_score !== null)
      .sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at))
      .slice(0, MAX_SESSIONS);
    const negative = recent.filter((s) => s.net_score < 0).length;
    return {
      recent,
      sessions_considered: recent.length,
      negative_sessions: negative,
      distress_ratio: recent.length ? Math.round((negative / recent.length) * 100) / 100 : 0,
      session_ids: recent.map((s) => s.id),
      inRedZone: recent.length >= MIN_SESSIONS && negative / recent.length >= RED_ZONE_THRESHOLD
    };
  }

  _lastEscalationAt(logs) {
    const last = logs.find((l) => l.escalation_sent);
    return last ? tsMs(last.escalated_at || last.created_at) : 0;
  }

  /** Marks offers left unanswered for 24 h as missed. Returns how many were settled. */
  async _settleExpired(userId, logs, now) {
    const expired = logs.filter((l) => l.state === 'pending' && now - this._offeredAt(l) >= CHECKIN_GAP_HOURS * HOUR);
    await Promise.all(expired.map((l) => redZoneRepository.update(l.id, {
      state: 'missed', did_contact: false, did_activity: false, did_grounding: false, resolved_at: Timestamp.now()
    })));
    return expired.length;
  }

  async _cancelPending(logs, reason) {
    await Promise.all(logs.filter((l) => l.state === 'pending').map((l) => redZoneRepository.update(l.id, {
      state: 'cancelled', cancel_reason: reason, resolved_at: Timestamp.now()
    })));
  }

  /** 3 ignored days in a row (answered "not right now" or missed) -> escalate. Returns the escalation or null. */
  async _maybeEscalate(userId, sessions, now) {
    const logs = await redZoneRepository.listForUser(userId);
    const streakLogs = this._ignoredLogs(logs);
    if (streakLogs.length < IGNORED_TO_ESCALATE) return null;
    const window = this._window(sessions, now, this._lastEscalationAt(logs));
    const escalation = await this._escalate(userId, window, await this.getSupportPlan(userId));
    await redZoneRepository.markEscalated(streakLogs.map((l) => l.id), Timestamp.now());
    await this._cancelPending(logs, 'escalated');
    return escalation;
  }

  async _status(userId, sessions, now = Date.now()) {
    let logs = await redZoneRepository.listForUser(userId);
    if (await this._settleExpired(userId, logs, now)) {
      await this._maybeEscalate(userId, sessions, now);
      logs = await redZoneRepository.listForUser(userId);
    }
    const escalatedAt = this._lastEscalationAt(logs);
    const base = {
      thresholds: {
        max_sessions: MAX_SESSIONS, window_days: WINDOW_DAYS, min_sessions: MIN_SESSIONS,
        red_zone_ratio: RED_ZONE_THRESHOLD, checkin_gap_hours: CHECKIN_GAP_HOURS,
        cool_off_days: COOL_OFF_DAYS, ignored_to_escalate: IGNORED_TO_ESCALATE
      },
      ignored_streak: this._ignoredLogs(logs).length
    };

    if (escalatedAt && now - escalatedAt < COOL_OFF_DAYS * DAY) {
      return {
        ...base,
        ignored_streak: 0,
        status: 'cool_off',
        show_checkin: false,
        recently_escalated: true,
        cool_off_until: isoOf(escalatedAt + COOL_OFF_DAYS * DAY),
        message: 'Your trusted contact and care team were sent a gentle note recently. Take the space you need.'
      };
    }

    const { recent, inRedZone, ...window } = this._window(sessions, now, escalatedAt);
    if (!inRedZone) {
      await this._cancelPending(logs, 'left_red_zone');
      if (recent.length < MIN_SESSIONS) {
        return { ...base, ...window, status: 'insufficient_data', show_checkin: false,
          message: `Not enough recent sessions to judge a pattern yet (${recent.length} of ${MIN_SESSIONS}).` };
      }
      return { ...base, ...window, status: 'stable', show_checkin: false, message: 'Emotionally steady across your recent sessions.' };
    }

    // Today's check-in: the open offer, or a new one when the last offer is a day old
    let pending = logs.find((l) => l.state === 'pending');
    const last = logs[0];
    if (!pending && (!last || now - this._offeredAt(last) >= CHECKIN_GAP_HOURS * HOUR)) {
      pending = await redZoneRepository.create({
        user_id: userId,
        state: 'pending',
        offered_at: Timestamp.now(),
        session_id: recent[0].id,
        did_contact: false,
        did_activity: false,
        did_grounding: false,
        escalation_sent: false,
        escalated_at: null
      });
    }
    const plan = await this.getSupportPlan(userId);
    return {
      ...base,
      ...window,
      status: 'red_zone',
      show_checkin: Boolean(pending),
      checkin_id: pending ? pending.id : null,
      checkin_expires_at: pending ? isoOf(this._offeredAt(pending) + CHECKIN_GAP_HOURS * HOUR) : null,
      next_checkin_at: pending ? null : isoOf(this._offeredAt(last) + CHECKIN_GAP_HOURS * HOUR),
      latest_session_id: recent[0].id,
      message: `${window.negative_sessions} of your last ${recent.length} sessions had a net negative mood.`,
      support_contacts: this._allContacts(plan).map(({ id, name, relationship, email, phone, source }) => ({ id, name, relationship, email, phone, source })),
      coping_activities: this._checkInActivities(plan)
    };
  }

  /**
   * The current run of ignored days, newest first: answered "not right now" or missed, since the
   * last escalation or the last time the user reached out / did an activity.
   */
  _ignoredLogs(logs) {
    const out = [];
    for (const l of logs) {
      if (l.state === 'pending' || l.state === 'cancelled') continue;
      if (l.escalation_sent || l.did_contact || l.did_activity) break;
      out.push(l);
    }
    return out;
  }

  /**
   * Records the user's answer to today's check-in.
   * body: { choice: 'contact' | 'activity' | 'ignore', contact_id?, activity_label? }
   */
  async checkIn(userId, body) {
    return withUserLock(userId, () => this._checkIn(userId, body));
  }

  async _checkIn(userId, body) {
    const sessions = await this._sessions(userId);
    const status = await this._status(userId, sessions);
    if (status.status !== 'red_zone') {
      return { logged: false, escalated: false, message: status.status === 'cool_off' ? 'In cool-off period; nothing to log.' : 'No check-in is needed right now.' };
    }
    if (!status.show_checkin) {
      return { logged: false, escalated: false, message: 'You already checked in today.' };
    }

    let contact = null;
    if (body.choice === 'contact') {
      contact = status.support_contacts.find((c) => c.id === body.contact_id);
      if (!contact) throw httpError(400, 'UNKNOWN_CONTACT', 'Choose one of your support contacts.');
    }
    await redZoneRepository.update(status.checkin_id, {
      state: 'answered',
      answered_at: Timestamp.now(),
      resolved_at: Timestamp.now(),
      did_contact: body.choice === 'contact',
      did_activity: body.choice === 'activity',
      did_grounding: body.choice === 'ignore',
      contact_id: contact ? contact.id : null,
      activity_label: body.choice === 'activity' ? String(body.activity_label || '').slice(0, 120) || null : null
    });

    const escalation = await this._maybeEscalate(userId, sessions, Date.now());
    const streak = escalation ? 0 : this._ignoredLogs(await redZoneRepository.listForUser(userId)).length;
    return {
      logged: true,
      log_id: status.checkin_id,
      escalated: Boolean(escalation),
      escalation,
      ignored_streak: streak,
      message: escalation
        ? 'Because the last few check-ins went unanswered, we let your trusted contact and care team know so they can check in on you. Check-ins will pause for a week.'
        : 'Thanks, your response was noted.'
    };
  }

  /**
   * Hourly job: settles check-ins left unanswered for 24 h (missed = ignored), escalates after three
   * ignored days and opens the next day's check-in, also for users who no longer open the app.
   */
  async sweepMissedCheckIns(now = Date.now()) {
    const pending = await redZoneRepository.listWhere({ state: 'pending' }, 1000);
    const users = [...new Set(pending.filter((l) => now - this._offeredAt(l) >= CHECKIN_GAP_HOURS * HOUR).map((l) => l.user_id))];
    for (const userId of users) {
      try {
        await withUserLock(userId, async () => this._status(userId, await this._sessions(userId), now));
      } catch (err) {
        logger.error('Red-zone sweep failed for a user', { error: err.message });
      }
    }
    return { users_checked: users.length };
  }

  /** Care-team alert + emails to consenting trusted contacts. Never includes journal text. */
  async _escalate(userId, status, plan) {
    const reason = `Red zone: ${status.negative_sessions} of the last ${status.sessions_considered} journaling sessions were net negative, `
      + `and ${IGNORED_TO_ESCALATE} daily check-ins in a row were skipped or left unanswered.`;
    let careTeamAlerts = 0;
    try {
      careTeamAlerts = (await safetyService.raiseAlert(userId, { severity: 'high', alertType: 'red_zone_escalation', reason })).length;
    } catch (err) {
      logger.error('Red-zone care-team alert failed', { error: err.message });
    }

    const profile = await userRepository.getById(userId).catch(() => null);
    const name = profile?.full_name || 'Someone you support';
    // The trusted contact from registration (consented to at sign-up) + extra contacts who agreed
    const recipients = this._allContacts(plan).filter((c) => c.ok_to_notify && c.email);
    const emails = [];
    for (const c of recipients) {
      const html = `<div style="font-family:Arial,sans-serif;background:#fef6f6;padding:20px;border-radius:8px;border:1px solid #f3d1d1">
        <h2 style="color:#b00020;margin-top:0">A gentle check-in request</h2>
        <p>Hello ${escapeHtml(c.name)},</p>
        <p><strong>${escapeHtml(name)}</strong> listed you as a trusted contact in SentiMed. Their recent journaling sessions
        suggest they may be going through a difficult time, and they have not responded to the last few wellbeing check-ins.</p>
        <p>Please consider reaching out to them and offering support. If you believe they are in immediate danger,
        contact local emergency services.</p>
        <p style="font-size:0.9em;color:#555">You receive this because ${escapeHtml(name)} agreed that you may be notified.
        No journal content is shared.</p>
        <p>— SentiMed Support</p></div>`;
      const text = `Hello ${c.name},\n\n${name} listed you as a trusted contact in SentiMed. Their recent journaling sessions suggest they may be going through a difficult time, and they have not responded to the last few wellbeing check-ins. Please consider reaching out to them. If you believe they are in immediate danger, contact local emergency services.\n\nNo journal content is shared.\n— SentiMed Support`;
      const r = await mailService.send({ to: c.email, subject: `Please check in on ${name}`, html, text });
      emails.push({ contact_id: c.id, name: c.name, sent: r.sent, reason: r.reason || null });
    }
    logger.warn('Red-zone escalation', { careTeamAlerts, emailsSent: emails.filter((e) => e.sent).length, contacts: emails.length });
    return { care_team_alerts: careTeamAlerts, emails };
  }

  /** Trusted contact from registration first, then any extra contacts. */
  _allContacts(plan) {
    return [...(plan.registration_contact ? [plan.registration_contact] : []), ...plan.contacts];
  }

  /** Check-in choices: what helped before (from the journal) first, then the user's own list. */
  _checkInActivities(plan) {
    const out = plan.helpful_activities.map((a) => ({
      label: a.label,
      source: 'journal',
      note: `helped ${a.helped} of ${a.times} ${a.times === 1 ? 'time' : 'times'} you wrote about it`
    }));
    for (const label of plan.coping_activities) {
      if (!out.some((a) => a.label.toLowerCase() === label.toLowerCase())) out.push({ label, source: 'user', note: null });
    }
    return out;
  }

  /**
   * Coping steps that helped this user before, learned from their journal: the coping attempts the
   * analysis found in each entry (e.g. talking_to_friend, breathing, exercise). An attempt "helped"
   * when that entry ended up non-negative, or the user's next entry scored better.
   */
  _helpfulActivities(entries) {
    const sorted = [...entries].sort((a, b) => tsMs(a.created_at) - tsMs(b.created_at));
    const stats = new Map();
    sorted.forEach((e, i) => {
      const attempts = e.intent_object?.coping_attempts;
      if (!Array.isArray(attempts) || !attempts.length) return;
      const score = scoreEntry(e.detected_emotions).score;
      const next = sorted[i + 1];
      const helped = score >= 0 || (next && scoreEntry(next.detected_emotions).score > score);
      for (const raw of new Set(attempts)) {
        const key = String(raw).toLowerCase().replace(/[_-]+/g, ' ').trim();
        if (!key) continue;
        const st = stats.get(key) || { label: key.charAt(0).toUpperCase() + key.slice(1), times: 0, helped: 0, last: 0 };
        st.times += 1;
        if (helped) st.helped += 1;
        st.last = Math.max(st.last, tsMs(e.created_at));
        stats.set(key, st);
      }
    });
    return [...stats.values()]
      .filter((st) => st.helped > 0)
      .sort((a, b) => b.helped - a.helped || b.times - a.times || b.last - a.last)
      .slice(0, 5)
      .map((st) => ({ label: st.label, times: st.times, helped: st.helped, last_used: isoOf(st.last) }));
  }

  async getSupportPlan(userId) {
    const [doc, profile, entries] = await Promise.all([
      supportPlans.get(userId),
      userRepository.getById(userId).catch(() => null),
      journalRepository.listForAnalysis(userId, { limit: 500 }).catch(() => [])
    ]);
    const ec = profile?.emergency_contact;
    return {
      // Added at registration; the consent given there allows the red-zone email
      registration_contact: ec?.name
        ? {
            id: 'registration',
            source: 'registration',
            name: ec.name,
            relationship: ec.relation || null,
            phone: ec.phone || null,
            email: ec.email || null,
            ok_to_notify: true
          }
        : null,
      contacts: Array.isArray(doc?.contacts) ? doc.contacts : [],
      coping_activities: Array.isArray(doc?.coping_activities) ? doc.coping_activities : [],
      helpful_activities: this._helpfulActivities(entries)
    };
  }

  /**
   * Saves the plan: extra contacts + the user's own coping activities, and optionally edits the
   * registration contact (e.g. adds the email that older registrations did not ask for).
   */
  async setSupportPlan(userId, { contacts = [], coping_activities = [], registration_contact }) {
    if (registration_contact) {
      const profile = await userRepository.getById(userId);
      const current = profile?.emergency_contact || {};
      await userRepository.setEmergencyContact(userId, {
        name: registration_contact.name,
        relation: registration_contact.relationship || current.relation || 'Trusted contact',
        phone: registration_contact.phone || current.phone || '',
        ...(registration_contact.email ? { email: registration_contact.email } : {})
      });
    }
    const plan = {
      contacts: contacts.map((c) => ({
        id: c.id && c.id !== 'registration' ? c.id : crypto.randomUUID(),
        name: c.name,
        relationship: c.relationship || null,
        email: c.email,
        phone: c.phone || null,
        ok_to_notify: Boolean(c.ok_to_notify),
        source: 'support_plan'
      })),
      coping_activities: [...new Set(coping_activities.map((a) => a.trim()).filter(Boolean))]
    };
    await supportPlans.set(userId, plan, Timestamp.now());
    return this.getSupportPlan(userId);
  }
}

module.exports = new WellbeingService();
module.exports.constants = { MAX_SESSIONS, WINDOW_DAYS, MIN_SESSIONS, RED_ZONE_THRESHOLD, CHECKIN_GAP_HOURS, COOL_OFF_DAYS, IGNORED_TO_ESCALATE };
