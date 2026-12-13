/**
 * Version identity of the page vs. the server (GET /api/health). Pure, no DOM.
 * The page's version and build come from the Vite build (vite.config.js `define`).
 */

/** "0.2.0 (build abc1234)" or "0.2.0". */
export function versionLabel(version, build) {
  const v = version || 'unknown';
  return build ? `${v} (build ${build})` : v;
}

/**
 * A warning when the page was built from another version than the server runs (a stale
 * page after an update), else null. Builds alone don't warn: a commit that doesn't touch
 * the frontend changes the server's build but not the page.
 */
export function versionMismatch(page, server) {
  if (!server?.version || !page?.version || server.version === 'unknown') return null;
  if (server.version === page.version) return null;
  return `This page is version ${page.version}, the server runs ${server.version}. Reload the page (Ctrl+F5) to get the matching one.`;
}
