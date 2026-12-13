/**
 * Disk cleanup from the command palette: empty the trash (for good, after a question) and
 * move the stretched clips and stems that no saved project and not the open one use to
 * the trash. The server does the work (routes/cleanup.py); sizes come from its report.
 */
import { cleanupReport, emptyTrash, trashUnusedDerived } from '../api.js';
import { toast } from '../toast.js';
import { doc } from '../store.js';
import { confirmDialog } from './library/takes.js';
import { projectFiles, formatBytes } from '../model/cleanup.js';

async function report() {
  try {
    return await cleanupReport(projectFiles(doc));
  } catch (err) {
    toast(`Cleanup: ${err.message}`, 'error');
    return null;
  }
}

export async function runEmptyTrash() {
  const r = await report();
  if (!r) return;
  if (!r.trash.files) {
    toast('The trash is empty', 'info');
    return;
  }
  const ok = await confirmDialog('Empty the trash?', [
    `The trash holds ${r.trash.files} file(s) (${formatBytes(r.trash.bytes)}) from deleted takes and cleanups.`,
    'They are removed for good: Undo can\'t bring them back afterwards.',
  ], 'Empty trash');
  if (!ok) return;
  try {
    const res = await emptyTrash();
    toast(`Trash emptied: ${formatBytes(res.bytes)} freed${res.failed ? ` (${res.failed} in use, kept for later)` : ''}`, 'success');
  } catch (err) {
    toast(`Could not empty the trash: ${err.message}`, 'error');
  }
}

export async function runCleanDerived() {
  const r = await report();
  if (!r) return;
  if (!r.derived.count) {
    toast('Every stretched clip and stem is used by a project', 'info');
    return;
  }
  const examples = r.derived.files.slice(0, 3).map((f) => f.filename.split('/').pop()).join(', ');
  const ok = await confirmDialog('Clean up stretched clips and stems?', [
    `${r.derived.count} stretched clip(s) or stem(s) (${formatBytes(r.derived.bytes)}) aren't used by any saved project or the open one, e.g. ${examples}.`,
    'They move to the trash (restorable until you empty it). Unsaved projects in other tabs aren\'t checked.',
  ], 'Move to trash');
  if (!ok) return;
  try {
    const res = await trashUnusedDerived(projectFiles(doc));
    const skipped = res.skipped.length ? `; ${res.skipped.length} in use, left alone` : '';
    toast(`Moved ${res.moved.length} file(s) (${formatBytes(res.bytes)}) to the trash${skipped}`, 'success', 6000);
  } catch (err) {
    toast(`Cleanup failed: ${err.message}`, 'error');
  }
}

/** Command palette entries (src/actions.js). */
export function cleanupCommands() {
  return [
    { id: 'empty-trash', label: 'Empty the trash...', group: 'Project', keywords: 'delete disk space free cleanup', run: runEmptyTrash },
    { id: 'clean-derived', label: 'Clean up unused stretched clips and stems...', group: 'Project', keywords: 'disk space cleanup stretched stems trash', run: runCleanDerived },
  ];
}
