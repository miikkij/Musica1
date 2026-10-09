/**
 * Readable message for a failed API response (no DOM). FastAPI sends either
 * {detail: "text"} or, for request validation (422), {detail: [{loc, msg}, ...]}.
 */
export function formatApiError(status, body) {
  const fallback = `HTTP ${status}`;
  if (!body || typeof body !== 'object') return fallback;
  const { detail } = body;
  if (typeof detail === 'string' && detail) return detail;
  if (Array.isArray(detail)) {
    const parts = detail.map((d) => {
      if (!d || typeof d !== 'object') return String(d);
      const msg = String(d.msg || '').replace(/^Value error, /, '');
      const loc = Array.isArray(d.loc) ? d.loc.filter((x) => !['body', 'query', 'path'].includes(x)) : [];
      return loc.length ? `${loc.join('.')}: ${msg}` : msg;
    }).filter(Boolean);
    return parts.length ? parts.join('; ') : fallback;
  }
  if (typeof body.message === 'string' && body.message) return body.message;
  return Object.keys(body).length ? JSON.stringify(body) : fallback;
}
