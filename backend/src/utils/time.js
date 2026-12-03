/**
 * Timestamps as stored in Firestore come back as Timestamp objects (toMillis); plain copies
 * ({ seconds } / { _seconds }), ISO strings and numbers are accepted too. 0 when unknown.
 */
function tsMs(ts) {
  if (!ts) return 0;
  if (typeof ts.toMillis === 'function') return ts.toMillis();
  if (typeof ts === 'number') return ts;
  if (typeof ts === 'string') return Date.parse(ts) || 0;
  if (typeof ts.seconds === 'number') return ts.seconds * 1000 + Math.floor((ts.nanoseconds || 0) / 1e6);
  if (typeof ts._seconds === 'number') return ts._seconds * 1000 + Math.floor((ts._nanoseconds || 0) / 1e6);
  return 0;
}

const tsIso = (ts) => {
  const ms = tsMs(ts);
  return ms ? new Date(ms).toISOString() : null;
};

module.exports = { tsMs, tsIso };
