/**
 * Version identity: the page's (baked in by the Vite build) and the server's
 * (GET /api/health). A page from another version than the server warns once at startup.
 */
import { fetchHealth } from '../api.js';
import { toast } from '../toast.js';
import { versionLabel, versionMismatch } from '../model/version.js';

export const PAGE = {
  version: typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'unknown',
  build: typeof __APP_BUILD__ === 'string' ? __APP_BUILD__ : '',
};

let server = null;

/** Ask the server for its version; warn when the page doesn't match. */
export async function checkServerVersion() {
  try {
    server = await fetchHealth();
  } catch {
    return null; // the server being down shows elsewhere
  }
  const warning = versionMismatch(PAGE, server);
  if (warning) toast(warning, 'warning', 15000);
  return server;
}

/** "Page 0.2.0 (build abc) · server 0.2.0 (build def)" for Help and diagnostics. */
export function versionText() {
  const page = versionLabel(PAGE.version, PAGE.build);
  if (!server) return `Musica1 ${page}`;
  const srv = versionLabel(server.version, server.build);
  return srv === page ? `Musica1 ${page}` : `Musica1 page ${page} · server ${srv}`;
}
