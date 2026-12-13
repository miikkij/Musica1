/**
 * Export dialog: one modal for format, loudness target, range (whole song, loop region or a
 * marker section) and file name, then a progress state and a result line with the measured
 * loudness and true peak. Enter exports, Escape / Cancel closes. Options: model/exportopts.js.
 */
import { exportMix } from '../api.js';
import { toast, trapFocus } from '../toast.js';
import {
  exportRanges, exportFileName, LOUDNESS_TARGETS, trackStemExports, WAV_DEPTHS, DEFAULT_WAV_DEPTH,
} from '../model/exportopts.js';

const PREFS_KEY = 'composer_export';

function readPrefs() {
  try { return JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') || {}; } catch { return {}; }
}

function savePrefs(p) {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(p)); } catch { /* storage blocked */ }
}

function el(tag, props = {}, children = []) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k in e) e[k] = v;
    else e.setAttribute(k, v);
  }
  for (const c of children) e.appendChild(c);
  return e;
}

function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = el('a', { href: url, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

let open = false;

/**
 * @param {{project: object, name: string, end: number, loopRegion: object|null, markers: object[], minLength: number}} opts
 * @returns {Promise<boolean>} resolves when the dialog closes (true if a file was exported)
 */
export function openExportDialog({ project, name, end, loopRegion, markers, minLength }) {
  if (open) return Promise.resolve(false);
  open = true;
  const prefs = readPrefs();
  const ranges = exportRanges({ end, loopRegion, markers, minLength });

  return new Promise((resolve) => {
    let exported = false;
    let busy = false;

    const fmtGroup = el('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'Format' });
    for (const [value, label] of [['wav', 'WAV (lossless)'], ['mp3', 'MP3 (smaller)']]) {
      const input = el('input', { type: 'radio', name: 'export-format', value, id: `export-fmt-${value}` });
      input.checked = (prefs.format || 'wav') === value;
      fmtGroup.appendChild(el('label', { class: 'seg-item', for: `export-fmt-${value}` }, [input, el('span', { text: label })]));
    }

    const loud = el('select', { id: 'export-loudness' });
    LOUDNESS_TARGETS.forEach((t, i) => loud.appendChild(el('option', { value: String(i), text: t.label })));
    const loudIndex = LOUDNESS_TARGETS.findIndex(t => t.value === (prefs.targetLufs ?? null));
    loud.value = String(Math.max(0, loudIndex));

    const depth = el('select', { id: 'export-depth' });
    for (const d of WAV_DEPTHS) depth.appendChild(el('option', { value: d.value, text: d.label }));
    depth.value = WAV_DEPTHS.some((d) => d.value === prefs.wavDepth) ? prefs.wavDepth : DEFAULT_WAV_DEPTH;
    const depthRow = el('div', { class: 'export-row' }, [
      el('label', { class: 'export-label', text: 'WAV', for: 'export-depth' }), depth,
    ]);

    const range = el('select', { id: 'export-range' });
    for (const r of ranges) range.appendChild(el('option', { value: r.id, text: r.label }));

    // One mix, or one file per heard track (stems for another DAW: same range and master,
    // no loudness target, so they add up to the mix).
    const files = el('select', { id: 'export-files' });
    files.appendChild(el('option', { value: 'mix', text: 'One mix' }));
    files.appendChild(el('option', { value: 'tracks', text: 'One file per track (stems)' }));
    files.value = prefs.files === 'tracks' ? 'tracks' : 'mix';
    const syncFiles = () => { loud.disabled = busy || files.value === 'tracks'; };
    files.addEventListener('change', syncFiles);

    const fileInput = el('input', { type: 'text', id: 'export-name', class: 'dialog-input', spellcheck: false });
    fileInput.value = name || 'mix';
    const extLabel = el('span', { class: 'export-ext' });
    const format = () => fmtGroup.querySelector('input:checked')?.value || 'wav';
    const syncExt = () => { extLabel.textContent = `.${format()}`; depthRow.hidden = format() !== 'wav'; };
    syncExt();
    fmtGroup.addEventListener('change', syncExt);

    const row = (label, control, forId) => el('div', { class: 'export-row' }, [
      el('label', { class: 'export-label', text: label, ...(forId ? { for: forId } : {}) }), control,
    ]);

    const status = el('div', { class: 'export-status', role: 'status', 'aria-live': 'polite' });
    const progress = el('div', { class: 'export-progress', hidden: true }, [el('div', { class: 'export-progress-bar' })]);
    const cancelBtn = el('button', { type: 'button', class: 'dialog-btn dialog-cancel', text: 'Cancel' });
    const okBtn = el('button', { type: 'submit', class: 'dialog-btn dialog-ok', text: 'Export' });

    const form = el('form', { class: 'export-form', novalidate: true }, [
      row('Format', fmtGroup),
      depthRow,
      row('Loudness', loud, 'export-loudness'),
      el('div', { class: 'export-hint', text: 'With a target the mix is gained to it and true-peak limited to -1 dBTP.' }),
      row('Range', range, 'export-range'),
      row('Files', files, 'export-files'),
      row('File name', el('div', { class: 'export-file' }, [fileInput, extLabel]), 'export-name'),
      progress,
      status,
      el('div', { class: 'dialog-buttons' }, [cancelBtn, okBtn]),
    ]);

    const dialog = el('div', {
      class: 'dialog-box export-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'export-title',
    }, [el('div', { class: 'dialog-title', id: 'export-title', text: 'Export mix' }), form]);
    const overlay = el('div', { class: 'dialog-overlay' }, [dialog]);
    document.body.appendChild(overlay);
    const releaseFocus = trapFocus(dialog);
    okBtn.focus();
    syncFiles();

    function close() {
      if (busy) return;
      overlay.remove();
      releaseFocus();
      open = false;
      resolve(exported);
    }

    function setBusy(on) {
      busy = on;
      for (const c of form.querySelectorAll('input, select')) c.disabled = on;
      okBtn.disabled = on;
      cancelBtn.disabled = on;
      progress.hidden = !on;
      if (!on) syncFiles();
    }

    /** One file per heard track, one request after another. */
    async function runTracks(fmt, r) {
      const stems = trackStemExports(project, fileInput.value, fmt);
      if (!stems.length) {
        status.className = 'export-status error';
        status.textContent = 'No audible tracks to export';
        return;
      }
      const warnings = [];
      for (const [i, s] of stems.entries()) {
        status.textContent = `Exporting ${i + 1}/${stems.length}: ${s.trackName}...`;
        const blob = await exportMix(s.project, fmt, { start: r.start, end: r.end, subtype: depth.value, limit: false });
        download(blob, s.fileName);
        if (blob.warning) warnings.push(`${s.trackName}: ${blob.warning}`);
      }
      exported = true;
      status.className = 'export-status ok';
      status.textContent = `Exported ${stems.length} track file(s)`;
      for (const w of warnings) status.appendChild(el('div', { class: 'export-warning', text: w }));
      toast(`${stems.length} track file(s) exported as ${fmt.toUpperCase()}`, 'success', 6000);
      okBtn.textContent = 'Export again';
      cancelBtn.textContent = 'Close';
    }

    async function run() {
      if (busy) return;
      const fmt = format();
      const target = LOUDNESS_TARGETS[Number(loud.value)]?.value ?? null;
      const r = ranges.find(x => x.id === range.value) || ranges[0];
      const fileName = exportFileName(fileInput.value, fmt);
      savePrefs({ format: fmt, targetLufs: target, files: files.value, wavDepth: depth.value });
      status.className = 'export-status';
      status.textContent = `Exporting ${fileName}...`;
      setBusy(true);
      try {
        if (files.value === 'tracks') {
          await runTracks(fmt, r);
          return;
        }
        const blob = await exportMix(project, fmt, { targetLufs: target, start: r.start, end: r.end, subtype: depth.value });
        download(blob, fileName);
        exported = true;
        const level = [blob.lufs != null ? `${blob.lufs.toFixed(1)} LUFS` : null,
          blob.truePeak != null ? `peak ${blob.truePeak.toFixed(1)} dBTP` : null].filter(Boolean).join(' · ');
        status.className = 'export-status ok';
        status.textContent = `Exported ${fileName}${level ? `: ${level}` : ''}`;
        if (blob.warning) {
          status.appendChild(el('div', { class: 'export-warning', text: blob.warning }));
        }
        toast(`Mix exported as ${fmt.toUpperCase()}${level ? ` (${level.replace('peak ', '')})` : ''}`, 'success', 6000);
        okBtn.textContent = 'Export again';
        cancelBtn.textContent = 'Close';
      } catch (err) {
        status.className = 'export-status error';
        status.textContent = `Export failed: ${err.message}`;
      } finally {
        setBusy(false);
        (exported ? cancelBtn : okBtn).focus();
      }
    }

    form.addEventListener('submit', (e) => { e.preventDefault(); run(); });
    cancelBtn.addEventListener('click', close);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
    dialog.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); close(); }
    });
  });
}
