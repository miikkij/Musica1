/**
 * Fuzzy matching for the command palette: the query's characters must appear in order
 * (case-insensitive). Scores favour a match at the start, at word starts and in
 * consecutive runs, and penalise gaps. Pure module: no DOM.
 */

const isWordStart = (text, i) => i === 0 || /[\s\-_/.(]/.test(text[i - 1]);

/**
 * @returns {{score: number, indices: number[]}|null} null when `query` is not a subsequence
 */
export function fuzzyMatch(query, text) {
  const q = String(query || '').toLowerCase().replace(/\s+/g, '');
  if (!q) return { score: 0, indices: [] };
  const t = String(text || '');
  const lower = t.toLowerCase();
  const indices = [];
  let score = 0;
  let from = 0;
  let prev = -2;
  for (const ch of q) {
    // Prefer the next occurrence at a word start, else the next one at all.
    let i = lower.indexOf(ch, from);
    if (i < 0) return null;
    if (prev !== i - 1 || i === 0) {
      let j = i;
      while (j >= 0 && !isWordStart(t, j)) j = lower.indexOf(ch, j + 1);
      if (j >= 0 && prev !== i - 1) i = j;
    }
    if (i === 0) score += 12;
    else if (isWordStart(t, i)) score += 8;
    if (i === prev + 1) score += 6;
    else if (prev >= 0) score -= Math.min(5, i - prev - 1);
    score += 1;
    indices.push(i);
    prev = i;
    from = i + 1;
  }
  score -= t.length * 0.05; // shorter labels win ties
  return { score, indices };
}

/**
 * Filter and rank `items`. `getText` gives the label (highlighted); `getExtra` optional
 * keywords that can match too (scored lower, never highlighted).
 * @returns {Array<{item, score: number, indices: number[]}>}
 */
export function fuzzyFilter(query, items, getText, getExtra = null) {
  const out = [];
  items.forEach((item, order) => {
    const m = fuzzyMatch(query, getText(item));
    if (m) {
      out.push({ item, score: m.score, indices: m.indices, order });
      return;
    }
    const extra = getExtra ? getExtra(item) : '';
    const e = extra ? fuzzyMatch(query, extra) : null;
    if (e) out.push({ item, score: e.score - 10, indices: [], order });
  });
  if (String(query || '').trim()) out.sort((a, b) => b.score - a.score || a.order - b.order);
  return out.map(({ item, score, indices }) => ({ item, score, indices }));
}
