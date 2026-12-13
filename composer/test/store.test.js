import { describe, it, expect, beforeEach, vi } from 'vitest';

// The real buffer cache decodes through an AudioContext (browser only). Each fetch here is a
// promise the test resolves by hand, so it controls the order async loads finish in.
const { pendingLoads } = vi.hoisted(() => ({ pendingLoads: [] }));
vi.mock('../src/audio/buffers.js', () => ({
  loadAudioBuffer: vi.fn((filename) => new Promise((resolve, reject) => {
    pendingLoads.push({ filename, resolve: () => resolve({ duration: 4, filename }), reject });
  })),
  getCachedBuffer: vi.fn(() => null),
  clearBufferCache: vi.fn(),
  pinBuffers: vi.fn(),
}));

const store = await import('../src/store.js');
const buffers = await import('../src/audio/buffers.js');
const { deserializeProject } = await import('../src/model/project.js');

const project = (name, files) => deserializeProject({
  version: 2,
  name,
  bpm: 120,
  tracks: files.map((filename, i) => ({
    id: `${name}-t${i}`, name: `${name} ${i}`, volume: 1, pan: 0,
    clips: [{ id: `${name}-c${i}`, filename, startTime: 0, offset: 0, duration: 4, loopCount: 1 }],
  })),
});

/** Resolve every fetch started so far, then let the awaiting code run. */
async function flushLoads() {
  while (pendingLoads.length) pendingLoads.shift().resolve();
  await new Promise((r) => setTimeout(r, 0));
}

beforeEach(async () => {
  pendingLoads.length = 0;
  store.setGestureFinisher(null);
  store.clearDocument();
});

describe('loading', () => {
  it('a load started later wins over an earlier one that finishes last', async () => {
    const first = store.loadDocument(project('A', ['a.wav']));
    const second = store.loadDocument(project('B', ['b.wav']));
    // finish B first, then A
    pendingLoads.find((l) => l.filename === 'b.wav').resolve();
    expect(await second).toEqual({ missing: [] });
    pendingLoads.find((l) => l.filename === 'a.wav').resolve();
    expect(await first).toEqual({ missing: [], stale: true });
    expect(store.doc.tracks.map((t) => t.name)).toEqual(['B 0']);
    expect(store.isRestoring()).toBe(false);
  });

  it('New during a load: the load writes nothing and edits work again at once', async () => {
    const loading = store.loadDocument(project('A', ['a.wav']));
    expect(store.isRestoring()).toBe(true);
    store.clearDocument();
    expect(store.isRestoring()).toBe(false);
    store.addTrack('fresh');
    expect(store.historyInfo().undoLabel).toBe('Add track');
    await flushLoads();
    expect((await loading).stale).toBe(true);
    expect(store.doc.tracks.map((t) => t.name)).toEqual(['fresh']);
  });

  it('commits are ignored while a load runs', async () => {
    const loading = store.loadDocument(project('A', ['a.wav']));
    expect(store.commit('during load')).toBe(false);
    await flushLoads();
    await loading;
    expect(store.doc.tracks).toHaveLength(1);
  });
});

describe('library drops', () => {
  it('a drop whose audio finishes after New is not placed', async () => {
    const drop = store.addClipFromLibrary({ newTrackName: 'x', filename: 'x.wav', startTime: 0 });
    store.clearDocument();
    const refused = expect(drop).rejects.toMatchObject({ stale: true });
    await flushLoads();
    await refused;
    expect(store.doc.tracks).toHaveLength(0);
  });

  it('a drop during a project load is refused', async () => {
    const loading = store.loadDocument(project('A', ['a.wav']));
    await expect(store.addClipFromLibrary({ newTrackName: 'x', filename: 'x.wav', startTime: 0 }))
      .rejects.toMatchObject({ stale: true });
    await flushLoads();
    await loading;
    expect(store.doc.tracks.map((t) => t.name)).toEqual(['A 0']);
  });

  it('a normal drop adds one track and one undo step', async () => {
    const drop = store.addClipFromLibrary({ newTrackName: 'x', filename: 'x.wav', startTime: 2 });
    await flushLoads();
    const { track, clip } = await drop;
    expect(track.clips).toEqual([clip]);
    expect(clip.startTime).toBe(2);
    expect(store.historyInfo().undoLabel).toBe('Add clip');
    store.undo();
    expect(store.doc.tracks).toHaveLength(0);
  });
});

describe('gestures', () => {
  it('commit, undo and redo end the active gesture first, without recursing', () => {
    const order = [];
    let active = false;
    store.setGestureFinisher(() => {
      if (!active) return;
      active = false;
      order.push('finish');
      store.commit('Drag'); // the gesture's own commit must not call the finisher again
    });
    store.addTrack('t');
    const track = store.doc.tracks[0];

    active = true;
    track.volume = 0.5; // the live gesture
    store.commit('External');
    expect(order).toEqual(['finish']);
    expect(store.historyInfo().undoLabel).toBe('Drag'); // External changed nothing more

    active = true;
    store.undo();
    active = true;
    store.redo();
    expect(order).toEqual(['finish', 'finish', 'finish']);
  });

  it('async drops end the gesture before they write', async () => {
    let active = true;
    const seen = [];
    store.setGestureFinisher(() => {
      if (!active) return;
      active = false;
      seen.push(store.doc.tracks.length);
      store.commit('Drag');
    });
    const drop = store.addClipFromLibrary({ newTrackName: 'x', filename: 'x.wav', startTime: 0 });
    await flushLoads();
    await drop;
    expect(seen).toEqual([0]); // finished before the new track existed
    expect(store.historyInfo().undoLabel).toBe('Add clip');
  });
});

describe('audio across undo/redo', () => {
  it('undo and redo reuse the clips\' audio instead of decoding again', async () => {
    const loading = store.loadDocument(project('A', ['a.wav']));
    await flushLoads();
    await loading;
    const clip = store.doc.tracks[0].clips[0];
    const buffer = clip.buffer;
    clip.startTime = 2;
    store.commit('Move clip');
    buffers.loadAudioBuffer.mockClear();
    store.undo();
    expect(store.doc.tracks[0].clips[0].buffer).toBe(buffer);
    store.redo();
    expect(store.doc.tracks[0].clips[0].buffer).toBe(buffer);
    expect(buffers.loadAudioBuffer).not.toHaveBeenCalled();
  });

  it('pins the files on the timeline after every committed change', async () => {
    const loading = store.loadDocument(project('A', ['a.wav', 'b.wav']));
    await flushLoads();
    await loading;
    expect([...buffers.pinBuffers.mock.lastCall[0]].sort()).toEqual(['a.wav', 'b.wav']);
    store.doc.tracks.splice(1, 1);
    store.commit('Delete track');
    expect([...buffers.pinBuffers.mock.lastCall[0]]).toEqual(['a.wav']);
  });

  it('a missing clip loads its audio once its file is listed again', async () => {
    const loading = store.loadDocument(project('A', ['gone.wav']));
    pendingLoads.shift().reject(new Error('HTTP 404'));
    expect((await loading).missing).toEqual(['gone.wav']);
    const clip = store.doc.tracks[0].clips[0];
    expect(clip.missing).toBe(true);
    expect(store.filesAvailable(['other.wav'])).toBe(0);
    expect(store.filesAvailable(['gone.wav'])).toBe(1);
    expect(clip.missing).toBe(false);
    await flushLoads();
    expect(clip.buffer).toEqual({ duration: 4, filename: 'gone.wav' });
  });
});
