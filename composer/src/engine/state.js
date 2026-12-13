/**
 * Shared mutable view and interaction state of the timeline (engine/*.js modules read and
 * write it as S.x). Nothing here is part of the document: that lives in store.js.
 */
import { DEFAULT_SNAP } from '../model/timebase.js';

export const S = {
  pixelsPerSecond: 80,
  scrollX: 0,
  scrollY: 0, // vertical scroll of the track area (the ruler stays fixed)
  snapDivision: DEFAULT_SNAP, // 'bar' | '1/2' | '1/4' | '1/8' | '1/16' | 'off' (view pref)
  mode: 'cursor', // 'cursor' | 'move' | 'select'
  selection: new Set(), // selected clip ids
  primaryClipId: null, // last clicked clip: what single-clip features act on
  selectedTrack: null,
  headerSelected: false, // the last click was on a track header (paste goes there)
  clipboard: null, // model/clipboard.js copyClips() result
  dragState: null,
  selectRegion: null, // { start, end }
  selectedAutomationPoint: null, // { trackId, pointIndex } or null
  takeSelection: null, // { trackId, takeId, clipId }: the take clip last clicked in a take lane
  hoveredAutomationPoint: null, // { trackId, pointIndex } or null
  hoveredEdge: null, // { clipId, edge: 'start' | 'end' } under the pointer (Move mode)
  hoveredClipId: null, // clip under the pointer in Move mode (shows its fade handles)
  hoveredFade: null, // { clipId, which: 'in' | 'out' } fade handle under the pointer
  rulerMode: 'bars', // 'bars' | 'time' (view pref)
  followPlayhead: false, // auto-scroll while playing (view pref)
  onMarkerDblClick: null,
  onRulerModeChange: null,
  onTrackColorClick: null, // fn(track, clientX, clientY): open the colour palette
  onSelectCallback: null,
  onChangeCallback: null,
  clipDecorator: null, // features can draw extras (badges) on top of each clip
  container: null,
  canvas: null, // static layer: ruler, tracks, clips, regions
  ctx: null,
  overlay: null, // playhead layer, redrawn every frame during playback
  octx: null,
  drawQueued: false,
  overlayQueued: false,
  renderVersion: 0, // bumps on every static redraw
  trackLayoutCache: null,
  trackMeterPainter: null,
  fileDropHandler: null,
};
