/**
 * Page errors and diagnostics.
 *
 * Uncaught errors and unhandled promise rejections are logged in the server's log file
 * (POST /api/diagnostics/client-error) and shown as a toast (rate-limited), and the last
 * ones are kept for "Copy diagnostics" (Help), which copies the server's report
 * (GET /api/diagnostics) together with the page's version, browser and those errors.
 */
import { fetchDiagnostics, reportClientError } from '../api.js';
import { toast, dialogInfo } from '../toast.js';
import { describeClientError, rateLimiter } from '../model/clienterrors.js';
import { PAGE } from './version.js';

const recent = []; // last page errors, newest last
const MAX_RECENT = 20;
const allowReport = rateLimiter(10, 60_000);
const allowToast = rateLimiter(1, 5_000);

function record(kind, reason, fallback, source = '') {
  const err = describeClientError(reason, fallback);
  if (!err) return;
  recent.push({ kind, ...err, source, at: new Date().toISOString() });
  if (recent.length > MAX_RECENT) recent.shift();
  if (allowReport()) reportClientError({ kind, message: err.message, stack: err.stack, source });
  if (allowToast()) toast(`Something went wrong: ${err.message} (details in Help > Copy diagnostics)`, 'error');
}

/** Install the window error handlers. Once. */
let installed = false;
export function initErrorReporting() {
  if (installed) return;
  installed = true;
  window.addEventListener('error', (e) => {
    const source = e.filename ? `${e.filename.split('/').pop()}:${e.lineno}:${e.colno}` : '';
    record('error', e.error, e.message, source);
  });
  window.addEventListener('unhandledrejection', (e) => record('unhandledrejection', e.reason, 'Unhandled rejection'));
}

/** Page errors kept for diagnostics (copies). */
export function recentClientErrors() {
  return recent.map((e) => ({ ...e }));
}

/** The diagnostics report as pretty JSON (server part may be an error). */
export async function diagnosticsText() {
  let server;
  try {
    server = await fetchDiagnostics();
  } catch (err) {
    server = { error: `could not reach the server: ${err.message}` };
  }
  const page = {
    version: PAGE.version, build: PAGE.build, userAgent: navigator.userAgent, url: location.href,
    errors: recentClientErrors(),
  };
  return JSON.stringify({ page, server }, null, 2);
}

/** Copy the diagnostics to the clipboard; when that isn't allowed, show them to copy by hand. */
export async function copyDiagnostics() {
  const text = await diagnosticsText();
  try {
    await navigator.clipboard.writeText(text);
    toast('Diagnostics copied: paste them into a bug report (they include file paths on this computer)', 'success', 6000);
  } catch {
    const pre = document.createElement('pre');
    pre.className = 'diagnostics-text';
    pre.textContent = text;
    dialogInfo('Diagnostics', pre.outerHTML);
  }
  return text;
}
