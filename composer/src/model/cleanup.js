/**
 * Disk cleanup (pure): which files the open project uses (never cleaned) and how sizes read.
 */

/** Every file the open project plays or was derived from, for the server's `keep` list. */
export function projectFiles(doc) {
  const out = new Set();
  for (const track of doc?.tracks || []) {
    const lanes = [track.clips || [], ...(track.takes || []).map((t) => t.clips || [])];
    for (const clip of lanes.flat()) {
      if (clip.filename) out.add(clip.filename);
      const from = clip.meta?.derivedFrom;
      if (typeof from === 'string') out.add(from);
    }
  }
  return [...out];
}

/** 1536 -> "1.5 KB", 12_582_912 -> "12 MB". */
export function formatBytes(n) {
  if (!(n > 0)) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v >= 10 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}
