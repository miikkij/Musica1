import { describe, it, expect } from 'vitest';
import {
  panelModes, generatorOptions, fieldsFor, usesOptionsDialog, coerce, projectValue, buildRequest, jobLabel,
  attributionsFor, serviceControl, pickGenerator, defaultMode, promptPlaceholder, DEFAULT_PROMPT_PLACEHOLDER, regionRequest,
} from '../src/model/genform.js';
import {
  addEntry, updateEntry, applyResult, variationGroups, metaForFile, parseHistory, pendingEntries, nextTake,
} from '../src/model/genhistory.js';

const RC = {
  id: 'rc_gradio',
  name: 'Stable Audio (RC Gradio)',
  capabilities: ['init_audio', 'loop', 'oneshot', 'variations'],
  available: true,
  reason: '',
  params_schema: {
    type: 'object',
    required: ['prompt'],
    properties: {
      prompt: { type: 'string', 'x-widget': 'prompt' },
      bars: { type: 'integer', title: 'Bars', enum: [4, 8], default: 4, 'x-modes': ['loop', 'variations', 'oneshot'] },
      bpm: { type: 'integer', title: 'BPM', enum: [100, 120, 128], 'x-project': 'bpm' },
      key: { type: 'string', 'x-project': 'key', 'x-modes': ['loop', 'variations'] },
      oneshot_note_name: { type: 'string', enum: ['C', 'D'], default: 'C', 'x-modes': ['oneshot'] },
      count: { type: 'integer', title: 'Takes', minimum: 2, maximum: 8, default: 4, 'x-modes': ['variations'] },
      generate_midi: { type: 'boolean', default: true },
      init_noise_level: { type: 'number', minimum: 0.1, maximum: 5, 'x-advanced': true },
      seed: { type: 'integer', 'x-widget': 'options' },
      steps: { type: 'integer', 'x-widget': 'options' },
    },
  },
};
const ACE = {
  id: 'ace_step', name: 'ACE-Step 1.5', capabilities: ['song', 'repaint'], available: false, reason: 'not running',
  params_schema: { type: 'object', properties: { prompt: { type: 'string', 'x-widget': 'prompt' } } },
};
const project = { bpm: 128, keyNote: 'F#', keyScale: 'major', timeSignature: [3, 4] };

describe('genform', () => {
  it('offers only panel modes the generator supports', () => {
    expect(panelModes(RC)).toEqual(['loop', 'oneshot', 'variations']);
    expect(panelModes(ACE)).toEqual(['song']);
    expect(panelModes({ capabilities: ['repaint'] })).toEqual([]);
  });

  it('marks unavailable generators disabled with their reason', () => {
    const opts = generatorOptions([RC, ACE, { id: 'x', capabilities: ['extract_stem'] }]);
    expect(opts.map((o) => o.id)).toEqual(['rc_gradio', 'ace_step']);
    expect(opts[1]).toMatchObject({ disabled: true, title: 'not running', label: 'ACE-Step 1.5 (unavailable)' });
  });

  it('keeps an unavailable generator selectable when the panel can start it', () => {
    const flash = { id: 'ace_music', name: 'ACE Music Flash', capabilities: ['song'], available: false,
      reason: 'not running', controls: ['start'], state: 'stopped' };
    expect(generatorOptions([flash])[0]).toMatchObject({ disabled: false, label: 'ACE Music Flash (not ready)' });
    expect(generatorOptions([{ ...flash, controls: [] }])[0]).toMatchObject({ disabled: true });
  });

  it('shows mode-specific fields, never prompt/options/project fields', () => {
    expect(fieldsFor(RC.params_schema, 'loop').map((f) => f.name)).toEqual(['bars', 'generate_midi', 'init_noise_level']);
    expect(fieldsFor(RC.params_schema, 'oneshot').map((f) => f.name)).toContain('oneshot_note_name');
    expect(fieldsFor(RC.params_schema, 'variations').map((f) => f.name)).toContain('count');
    expect(usesOptionsDialog(RC.params_schema)).toBe(true);
    expect(usesOptionsDialog(ACE.params_schema)).toBe(false);
  });

  it('coerces form values', () => {
    expect(coerce({ type: 'integer' }, '8')).toBe(8);
    expect(coerce({ type: 'integer' }, '')).toBeNull();
    expect(coerce({ type: 'number' }, '0.5')).toBe(0.5);
    expect(coerce({ type: 'boolean' }, true)).toBe(true);
    expect(coerce({ type: 'string' }, 4)).toBe('4');
    expect(projectValue('key', project)).toBe('F# major');
    expect(projectValue('timeSignature', project)).toBe('3/4');
  });

  it('builds the request from form values, project and options', () => {
    const { body, errors } = buildRequest(RC, 'variations',
      { prompt: 'pad', bars: '8', count: '3', generate_midi: false, oneshot_note_name: 'D' },
      project, { seed: 7, steps: 50, sampler_type: 'ignored-not-in-schema' });
    expect(errors).toEqual([]);
    expect(body).toEqual({
      generator: 'rc_gradio', mode: 'variations', count: 3,
      params: { prompt: 'pad', bars: 8, bpm: 128, key: 'F# major', generate_midi: false, seed: 7, steps: 50 },
    });
  });

  it('reports unsupported project BPM, range and missing prompt', () => {
    const { errors } = buildRequest(RC, 'variations', { prompt: '', count: '20' }, { ...project, bpm: 125 });
    expect(errors.join('\n')).toMatch(/Project BPM 125 isn't supported.*100, 120, 128/);
    expect(errors.join('\n')).toMatch(/Takes must be ≤ 8/);
    expect(errors.join('\n')).toMatch(/prompt is required/);
  });

  it('labels jobs', () => {
    expect(jobLabel(RC, 'oneshot', 'Bell')).toBe('One-shot: Bell (Stable Audio (RC Gradio))');
    expect(jobLabel(null, 'song', 'x'.repeat(40))).toBe(`Full song: ${'x'.repeat(28)}…`);
  });
});

describe('genhistory', () => {
  const result = {
    files: ['Loops/a.wav', 'Loops/b.wav'],
    items: [
      { filename: 'Loops/a.wav', midi: 'Loops/a_basic_pitch.mid', meta: { seed: 1, take: 1 } },
      { filename: 'Loops/b.wav', midi: null, meta: { seed: 2, take: 2 } },
    ],
    meta: { group: 'var_1' },
  };

  it('adds newest first, replaces by id, caps the length', () => {
    let h = [];
    for (let i = 0; i < 25; i++) h = addEntry(h, { id: `j${i}`, mode: 'loop' });
    expect(h).toHaveLength(20);
    expect(h[0].id).toBe('j24');
    h = addEntry(h, { id: 'j10', mode: 'oneshot' });
    expect(h[0]).toMatchObject({ id: 'j10', mode: 'oneshot' });
    expect(h.filter((e) => e.id === 'j10')).toHaveLength(1);
  });

  it('applies results and finds variation groups and clip meta', () => {
    let h = addEntry([], { id: 'v', mode: 'variations', prompt: 'pad' });
    h = addEntry(h, { id: 'l', mode: 'loop' });
    h = updateEntry(h, 'l', { state: 'running' });
    h = applyResult(h, 'v', result);
    expect(variationGroups(h).map((e) => e.id)).toEqual(['v']);
    expect(variationGroups(h)[0].group).toBe('var_1');
    expect(metaForFile(h, 'Loops/a.wav')).toEqual({ seed: 1, take: 1, midi: 'Loops/a_basic_pitch.mid' });
    expect(metaForFile(h, 'Loops/zzz.wav')).toBeNull();
    expect(pendingEntries(h).map((e) => e.id)).toEqual(['l']);
  });

  it('parses stored history defensively', () => {
    expect(parseHistory('not json')).toEqual([]);
    expect(parseHistory('{"a":1}')).toEqual([]);
    const h = parseHistory(JSON.stringify([{ id: 'a', state: 'done', files: ['x.wav', 3], items: [null, { filename: 'x.wav' }] },
      { id: 'b', state: 'weird' }]));
    expect(h).toHaveLength(1);
    expect(h[0].files).toEqual(['x.wav']);
    expect(h[0].items).toEqual([{ filename: 'x.wav' }]);
  });

  it('cycles takes for audition and stops after the last', () => {
    expect(nextTake(['a', 'b'], null)).toBe(0);
    expect(nextTake(['a', 'b'], 'a')).toBe(1);
    expect(nextTake(['a', 'b'], 'b')).toBe(-1);
    expect(nextTake([], null)).toBe(-1);
  });
});

describe('generator list change detection', () => {
  it('treats equal lists as unchanged and any difference as a change', async () => {
    const { generatorsEqual, fieldsKey } = await import('../src/model/genform.js');
    const a = [{ ...RC }, { ...ACE }];
    expect(generatorsEqual(a, JSON.parse(JSON.stringify(a)))).toBe(true);
    expect(generatorsEqual(a, [{ ...RC }, { ...ACE, available: true }])).toBe(false);
    expect(generatorsEqual(a, [{ ...RC }])).toBe(false);
    expect(generatorsEqual([], null)).toBe(false);
    expect(fieldsKey(RC, 'loop')).toBe(fieldsKey(JSON.parse(JSON.stringify(RC)), 'loop'));
    expect(fieldsKey(RC, 'loop')).not.toBe(fieldsKey(RC, 'oneshot'));
    expect(fieldsKey({ ...RC, reason: 'x' }, 'loop')).toBe(fieldsKey(RC, 'loop'));   // availability text only
  });
});

describe('project tempo the model does not support', () => {
  it('finds the nearest allowed BPM for modes that use the project tempo', async () => {
    const { tempoMismatch } = await import('../src/model/genform.js');
    expect(tempoMismatch(RC, 'loop', { bpm: 125 })).toEqual({ requested: 125, nearest: 128, allowed: [100, 120, 128] });
    expect(tempoMismatch(RC, 'loop', { bpm: 110 })).toMatchObject({ nearest: 100 });   // tie -> lower... 100 vs 120
    expect(tempoMismatch(RC, 'loop', { bpm: 120 })).toBeNull();
    const oneshotless = { ...RC, params_schema: { ...RC.params_schema, properties: {
      ...RC.params_schema.properties, bpm: { ...RC.params_schema.properties.bpm, 'x-modes': ['loop', 'variations'] } } } };
    expect(tempoMismatch(oneshotless, 'oneshot', { bpm: 125 })).toBeNull();
    expect(tempoMismatch(ACE, 'song', { bpm: 125 })).toBeNull();                    // no enum: any tempo
  });

  it('a one-shot is not blocked by the project tempo when bpm is loop-only', () => {
    const rc = { ...RC, params_schema: { ...RC.params_schema, properties: {
      ...RC.params_schema.properties, bpm: { ...RC.params_schema.properties.bpm, 'x-modes': ['loop', 'variations'] } } } };
    const { body, errors } = buildRequest(rc, 'oneshot', { prompt: 'bell' }, { ...project, bpm: 125 });
    expect(errors).toEqual([]);
    expect(body.params.bpm).toBeUndefined();
  });
});

describe('optional project key', () => {
  it('sends no key when the project has none, the key when it has one', async () => {
    const { projectValue: pv } = await import('../src/model/genform.js');
    expect(pv('key', { keyNote: '', keyScale: 'minor' })).toBeNull();
    expect(pv('key', { keyNote: null })).toBeNull();
    expect(pv('key', { keyNote: 'A', keyScale: 'minor' })).toBe('A minor');
    const { body } = buildRequest(RC, 'loop', { prompt: 'pad' }, { bpm: 120, keyNote: '', keyScale: 'minor' });
    expect('key' in body.params).toBe(false);
  });

  it('timeline actions omit the key too', async () => {
    const { projectParams } = await import('../src/model/regionai.js');
    expect(projectParams({ bpm: 120, keyNote: '', keyScale: 'minor', timeSignature: [4, 4] }))
      .toEqual({ bpm: 120, time_signature: '4/4' });
  });

  it('projectKey() builds the badge reference key, null when unset', async () => {
    const { projectKey, clipBadge } = await import('../src/model/musickey.js');
    expect(projectKey('', 'minor')).toBeNull();
    expect(projectKey('F#', 'major')).toBe('F# major');
    expect(clipBadge({ key: 'F# major', keyConfidence: 0.9 }, { projectKey: projectKey('', 'minor') }).keyWarn).toBe(false);
    expect(clipBadge({ key: 'F# major', keyConfidence: 0.9 }, { projectKey: projectKey('C', 'minor') }).keyWarn).toBe(true);
  });
});

describe('clip meta from the generation history', () => {
  it('keeps the match-tempo source so the clip can be re-stretched from the original', async () => {
    const { addEntry, applyResult, clipMetaFor } = await import('../src/model/genhistory.js');
    let h = addEntry([], { id: 'j', mode: 'loop' });
    h = applyResult(h, 'j', { items: [{ filename: 'Stretched/Loops/a_125bpm_from128.wav', midi: null, meta: {
      generator: 'rc_gradio', prompt: 'pad', seed: 5, bpm: 125, key: null, derivedFrom: 'Loops/a.wav', sourceBpm: 128,
      sourceMidi: 'Loops/a.mid', internal: 'x' } }] });
    expect(clipMetaFor(h, 'Stretched/Loops/a_125bpm_from128.wav')).toEqual({
      generator: 'rc_gradio', prompt: 'pad', seed: 5, bpm: 125, derivedFrom: 'Loops/a.wav', sourceBpm: 128,
      sourceMidi: 'Loops/a.mid' });
    expect(clipMetaFor(h, 'nope.wav')).toBeNull();
  });
});

describe('generator credits (attribution links)', () => {
  const ace = { id: 'ace_music', available: true, attribution: { text: 'ACE Music', url: 'https://acemusic.ai', prefix: 'Songs by' } };
  const rc = { id: 'rc_gradio', available: true };

  it('shows the credit of an available or selected generator, once', () => {
    expect(attributionsFor([rc, ace], 'rc_gradio')).toEqual([{ text: 'ACE Music', url: 'https://acemusic.ai', prefix: 'Songs by' }]);
    expect(attributionsFor([rc, { ...ace, available: false }], 'rc_gradio')).toEqual([]);
    expect(attributionsFor([rc, { ...ace, available: false }], 'ace_music')).toHaveLength(1);
    expect(attributionsFor([ace, { ...ace, id: 'other' }], 'x')).toHaveLength(1);
  });

  it('ignores links that are not plain https', () => {
    for (const url of ['http://acemusic.ai', 'javascript:alert(1)', 'https://a.b/"onmouseover', '']) {
      expect(attributionsFor([{ ...ace, attribution: { text: 'x', url } }], 'ace_music')).toEqual([]);
    }
    expect(attributionsFor([{ ...ace, attribution: { text: ' ', url: 'https://x.y' } }], 'ace_music')).toEqual([]);
    expect(attributionsFor(null)).toEqual([]);
  });
});

describe('generator service row (Start / Stop)', () => {
  const g = (state, controls) => ({ id: 'ace_music', name: 'ACE Music Flash', state, controls });

  it('offers the action the service state allows', () => {
    expect(serviceControl(g('stopped', ['start']))).toMatchObject({ text: 'Not running', action: 'start', label: 'Start' });
    expect(serviceControl(g('stopped', []))).toBeNull();               // not installed: nothing to start
    expect(serviceControl(g('starting', []))).toMatchObject({ text: 'Loading models…', action: null });
    expect(serviceControl(g('warming', ['stop']))).toMatchObject({ text: 'Loading models…', action: 'stop' });
    expect(serviceControl(g('ready', ['stop']))).toMatchObject({ text: 'Running', action: 'stop', label: 'Stop' });
    expect(serviceControl(g('ready', ['stop'])).title).toMatch(/free its GPU memory/);
    expect(serviceControl(g('stopping', []))).toMatchObject({ text: 'Stopping…', action: null });
    expect(serviceControl(g('cold', ['start', 'stop']))).toMatchObject({ action: 'start' });
    expect(serviceControl(g('failed', ['stop']))).toMatchObject({ text: 'Failed to load', action: 'stop' });
  });

  it('is absent for generators without controls', () => {
    expect(serviceControl({ id: 'rc_gradio', available: true })).toBeNull();
    expect(serviceControl(null)).toBeNull();
  });
});

describe('which generator the panel shows', () => {
  const rc = { id: 'rc_gradio', name: 'RC', capabilities: ['loop'], available: false, reason: 'Gradio is not running' };
  const flash = { id: 'ace_music', name: 'Flash', capabilities: ['song'], available: true };
  const step = { id: 'ace_step', name: 'Step', capabilities: ['song'], available: false };

  it('keeps a saved choice, even when it is not running', () => {
    expect(pickGenerator([rc, flash], 'rc_gradio')).toBe('rc_gradio');
  });

  it('without a choice shows the first available one (ACE Music without Gradio)', () => {
    expect(pickGenerator([rc, flash], null)).toBe('ace_music');
    expect(pickGenerator([rc, flash], 'gone')).toBe('ace_music');
    expect(pickGenerator([{ ...rc, available: true }, flash], null)).toBe('rc_gradio');
  });

  it('falls back to one the panel can start, then to the first listed', () => {
    const stopped = { ...flash, available: false, controls: ['start'], state: 'stopped' };
    expect(pickGenerator([rc, step, stopped], null)).toBe('ace_music');
    expect(pickGenerator([rc, step], null)).toBe('rc_gradio');
    expect(pickGenerator([], null)).toBeNull();
  });
});

describe('mode and prompt defaults per generator', () => {
  it('prefers one take over Variations', () => {
    expect(defaultMode(['variations', 'song'])).toBe('song');
    expect(defaultMode(['loop', 'oneshot', 'variations'])).toBe('loop');
    expect(defaultMode(['variations'])).toBe('variations');
    expect(defaultMode([])).toBeNull();
  });

  it("shows the generator's own prompt example", () => {
    const gen = { params_schema: { properties: { prompt: { 'x-widget': 'prompt', description: "e.g. 'synth pop, bright vocal'" } } } };
    expect(promptPlaceholder(gen)).toBe("Enter prompt... (e.g. 'synth pop, bright vocal')");
    expect(promptPlaceholder({ params_schema: { properties: { prompt: { 'x-widget': 'prompt' } } } })).toBe(DEFAULT_PROMPT_PLACEHOLDER);
    expect(promptPlaceholder(null)).toBe(DEFAULT_PROMPT_PLACEHOLDER);
  });
});

describe('regionRequest (generate into the loop region)', () => {
  const rc = { id: 'rc', name: 'RC', capabilities: ['loop', 'variations'], params_schema: { properties: {
    bars: { type: 'integer', enum: [4, 8] }, count: { type: 'integer', minimum: 2, maximum: 8 } } } };
  const ace = { id: 'ace', name: 'ACE Music', capabilities: ['song', 'variations'], params_schema: { properties: {
    duration: { type: 'number', minimum: 10, maximum: 600 }, count: { type: 'integer', minimum: 2, maximum: 4 } } } };

  it('picks bars that cover the region, a duration, and clamps the takes', () => {
    expect(regionRequest(rc, 6, 2, 4)).toEqual({ mode: 'variations', values: { count: 4, bars: 4 } });   // 3 bars -> 4
    expect(regionRequest(rc, 12, 2, 9)).toEqual({ mode: 'variations', values: { count: 8, bars: 8 } });  // 6 bars -> 8
    expect(regionRequest(rc, 40, 2, 3).values.bars).toBe(8);                                           // 20 bars: the most there is
    expect(regionRequest(ace, 4.2, 2, 6)).toEqual({ mode: 'variations', values: { count: 4, duration: 10 } });
    expect(regionRequest(ace, 30.5, 2, 2).values.duration).toBe(31);
  });

  it('needs a generator with variations', () => {
    expect(regionRequest({ name: 'ACE-Step', capabilities: ['song'] }, 8, 2, 4).error).toMatch(/can't make variations/);
  });
});
