/**
 * The Prompt Guide for song generators (ACE Music): tips, a searchable library of example
 * prompts that fill the form with one click, and the sources (model/songprompts.js).
 */
import { showDialog, toast } from '../../toast.js';
import { doc } from '../../store.js';
import {
  SONG_TIPS, SONG_SOURCES, searchSongPrompts, songFacts, songLyrics, projectKeyOf,
} from '../../model/songprompts.js';
import { fillSongForm } from './panel.js';

function el(tag, text, cls) {
  const n = document.createElement(tag);
  if (text != null) n.textContent = text;
  if (cls) n.className = cls;
  return n;
}

function setInput(id, value, event) {
  const input = document.getElementById(id);
  if (!input || input.value === String(value)) return;
  input.value = String(value);
  input.dispatchEvent(new Event(event));
}

/**
 * Put an example into the Generate panel. Tempo, key and metre are the project's: an empty
 * project takes them from the example, one with clips keeps its own.
 */
export function useSongPrompt(entry) {
  fillSongForm({ prompt: entry.caption, lyrics: songLyrics(entry), duration: entry.duration });
  const empty = doc.tracks.every((t) => !t.clips.length && !(t.takes || []).length);
  if (!empty) {
    toast(`"${entry.title}" filled in. The project keeps its own tempo and key; the example was written for ${entry.bpm} BPM, ${entry.key}.`, 'info', 7000);
    return;
  }
  const { keyNote, keyScale } = projectKeyOf(entry.key);
  setInput('input-bpm', entry.bpm, 'input');
  setInput('select-key-note', keyNote, 'change');
  setInput('select-key-scale', keyScale, 'change');
  setInput('select-time-sig', entry.timeSignature, 'change');
  toast(`"${entry.title}" filled in, project set to ${entry.bpm} BPM, ${entry.key}, ${entry.timeSignature}`, 'info', 5000);
}

function exampleCard(entry, onUse) {
  const card = el('li', null, 'sg-card');
  const head = el('div', null, 'sg-head');
  const use = el('button', 'Use', 'btn-sm');
  use.type = 'button';
  use.setAttribute('aria-label', `Use ${entry.title}`);
  use.addEventListener('click', () => onUse(entry));
  head.append(el('strong', entry.title), use);
  const more = el('details');
  more.append(el('summary', 'Prompt'), el('p', entry.caption, 'pg-example'));
  if (!entry.instrumental) more.append(el('pre', songLyrics(entry), 'pg-example'));
  card.append(head, el('div', songFacts(entry), 'sg-facts'), el('div', entry.teaches, 'sg-teaches'), more);
  return card;
}

export function showSongGuide() {
  const close = showDialog('Song Prompt Guide', '<div class="prompt-guide song-guide"></div>', [
    { label: 'Close', primary: true, action: () => {} },
  ]);
  const box = document.querySelector('.song-guide');

  const tips = el('ul', null, 'pg-tips');
  tips.append(...SONG_TIPS.map((t) => el('li', t)));

  const search = el('input', null, 'dialog-input');
  search.type = 'search';
  search.placeholder = 'Search: funk, vocals, Finnish...';
  search.setAttribute('aria-label', 'Search example prompts');
  const list = el('ul', null, 'sg-list');
  const none = el('p', 'No example matches.');
  const use = (entry) => { close(); useSongPrompt(entry); };
  const render = () => {
    const found = searchSongPrompts(search.value);
    list.replaceChildren(...found.map((e) => exampleCard(e, use)));
    none.hidden = found.length > 0;
  };
  search.addEventListener('input', render);
  render();

  const sources = el('details');
  const links = el('ul', null, 'pg-tips');
  links.append(...SONG_SOURCES.map((s) => {
    const li = el('li');
    const a = el('a', s.title);
    a.href = s.url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    li.append(a, ` (${s.publisher}): ${s.used}`);
    return li;
  }));
  sources.append(el('summary', `Sources (${SONG_SOURCES.length})`), links);

  box.append(el('h4', 'How to write a full-sounding song', 'pg-title'), tips,
    el('h4', 'Example prompts', 'pg-title'), search, list, none, sources);
}
