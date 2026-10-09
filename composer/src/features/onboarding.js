/**
 * Empty-state onboarding: while the project has no tracks, a card in the middle of the
 * timeline shows the three first steps (generate, drag, play), a button that focuses the
 * Generate prompt and a link to the keyboard shortcuts. Hidden while a project loads and
 * once a clip is on the timeline. The card never blocks drops onto the timeline.
 */
import { doc, subscribe, isRestoring } from '../store.js';

let card = null;
let ready = false;
let isBusy = () => false;

function update() {
  if (!card) return;
  const show = ready && !isBusy() && !isRestoring() && doc.tracks.length === 0;
  if (card.hidden === !show) return;
  card.hidden = !show;
}

/** Startup restore finished (or there was nothing to restore): the card may show. */
export function setOnboardingReady(on = true) {
  ready = on;
  update();
}

/**
 * @param {{container: HTMLElement, isLoading: () => boolean, onGenerate: () => void, onHelp: () => void}} opts
 */
export function initOnboarding({ container, isLoading, onGenerate, onHelp }) {
  isBusy = isLoading;
  card = document.createElement('section');
  card.className = 'onboarding';
  card.setAttribute('aria-labelledby', 'onboarding-title');
  card.hidden = true;

  const inner = document.createElement('div');
  inner.className = 'onboarding-card';
  const title = document.createElement('h2');
  title.id = 'onboarding-title';
  title.textContent = 'Start your first song';
  const steps = document.createElement('ol');
  steps.className = 'onboarding-steps';
  for (const [strong, rest] of [
    ['Generate a loop', ' in the Generate panel on the left.'],
    ['Drag it here', ' from the Clip Library onto the timeline.'],
    ['Press Space', ' to play. Add more loops on new tracks.'],
  ]) {
    const li = document.createElement('li');
    const b = document.createElement('strong');
    b.textContent = strong;
    li.append(b, document.createTextNode(rest));
    steps.appendChild(li);
  }
  const actions = document.createElement('div');
  actions.className = 'onboarding-actions';
  const gen = document.createElement('button');
  gen.type = 'button';
  gen.className = 'onboarding-generate';
  gen.textContent = 'Write a prompt';
  gen.addEventListener('click', onGenerate);
  const help = document.createElement('button');
  help.type = 'button';
  help.className = 'onboarding-help';
  help.textContent = 'Keyboard shortcuts (H)';
  help.addEventListener('click', onHelp);
  actions.append(gen, help);
  inner.append(title, steps, actions);
  card.appendChild(inner);
  container.appendChild(card);

  subscribe('change', update);
  subscribe('applied', update);
  update();
}
