import React, { useEffect, useState } from 'react';
import { HeartHandshake, X } from 'lucide-react';
import { api } from '../../services/apiClient';
import { isRealFirebaseConfigured } from '../../services/firebase';

/**
 * Shown on every patient page when the red zone offers today's check-in (at most once a day).
 * The check-in itself lives on the Emotional Arc page. Closing the banner is not an answer:
 * only "Not right now" on the check-in counts as skipping it.
 */
export default function RedZoneCheckInBanner({ uid, refreshKey, onOpen }) {
  const [status, setStatus] = useState(null);
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    if (!uid || !isRealFirebaseConfigured) return undefined;
    let cancelled = false;
    api.get('/wellbeing/status', undefined, { timeoutMs: 8000 })
      .then(({ data }) => { if (!cancelled) setStatus(data); })
      .catch(() => { if (!cancelled) setStatus(null); });
    return () => { cancelled = true; };
  }, [uid, refreshKey]);

  if (hidden || !status || status.status !== 'red_zone' || !status.show_checkin) return null;
  return (
    <div role="alert" className="card" style={{
      display: 'flex', alignItems: 'center', gap: 12, marginBottom: 20,
      background: 'var(--color-danger-soft)', border: '1px solid #F1D3D3'
    }}>
      <HeartHandshake size={22} color="#A93C3C" style={{ flexShrink: 0 }} />
      <div style={{ flex: 1, fontSize: 13 }}>
        <strong style={{ color: '#A93C3C' }}>A gentle check-in.</strong>{' '}
        {status.message} Would you like to reach out to your trusted contact, or do something that has helped you before?
      </div>
      <button type="button" className="btn btn-primary" onClick={onOpen}>Open check-in</button>
      <button type="button" aria-label="Hide for now" onClick={() => setHidden(true)}
        style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--color-text-muted)' }}>
        <X size={16} />
      </button>
    </div>
  );
}
