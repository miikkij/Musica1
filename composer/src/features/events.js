/**
 * One shared EventSource on GET /api/events (contract 4) for every feature.
 * Messages are unnamed `data: {"type": ...}`; listeners dispatch on `type`.
 */

const listeners = new Set();
const openListeners = new Set();
let source = null;

function ensureSource() {
  if (source || typeof EventSource === 'undefined') return;
  source = new EventSource('/api/events');
  source.onmessage = (e) => {
    let evt;
    try { evt = JSON.parse(e.data); } catch { return; }
    if (!evt || typeof evt.type !== 'string') return;
    for (const fn of listeners) {
      try { fn(evt); } catch (err) { console.error('event listener failed', err); }
    }
  };
  // Fires on the first connect and on every reconnect, so features can resync
  // whatever they may have missed while disconnected.
  source.onopen = () => {
    for (const fn of openListeners) {
      try { fn(); } catch (err) { console.error('event open listener failed', err); }
    }
  };
}

/** Call `fn(evt)` for every server event. Returns an unsubscribe function. */
export function onServerEvent(fn) {
  listeners.add(fn);
  ensureSource();
  return () => listeners.delete(fn);
}

/** Call `fn()` whenever the event stream (re)connects. Returns an unsubscribe function. */
export function onServerEventsOpen(fn) {
  openListeners.add(fn);
  ensureSource();
  return () => openListeners.delete(fn);
}
