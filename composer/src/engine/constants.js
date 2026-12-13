/** Timeline layout constants (CSS px) shared by the engine modules. e2e mirrors some of them in e2e/fixtures.js LAYOUT. */
import { TRACK_HEIGHT_DEFAULT } from '../model/trackheader.js';

export const TRACK_HEIGHT = TRACK_HEIGHT_DEFAULT; // default; a track may carry its own `height`
export const TRACK_HEADER_WIDTH = 160;
export const TRACK_GAP = 2;
export const RULER_HEIGHT = 40;
export const MARKER_LANE_H = 15; // top strip of the ruler: section marker flags
export const LOOP_BAND_TOP = MARKER_LANE_H;
export const CLIP_PADDING = 2;
export const RESIZE_HANDLE_WIDTH = 8;
export const LOOP_BAND_HEIGHT = 6;
export const VSCROLL_WIDTH = 6;
export const LOOP_EDGE_GRAB = 5;
export const AUTOMATION_LANE_HEIGHT = 40;
export const TAKE_LANE_HEIGHT = 44; // one take lane (model/comp.js) under a track
export const FADE_HANDLE_GRAB = 6; // px around a fade handle
export const FADE_HANDLE_BAND = 12; // px from the clip top where fade handles are grabbed
export const MARKER_FONT = 'bold 11px sans-serif';

export const HEADER_TITLES = {
  color: 'Track colour', delete: 'Delete track', mute: 'Mute', solo: 'Solo', auto: 'Show / hide the volume automation lane',
  pan: 'Pan: drag up/down, double-click to centre', volume: 'Volume: click or drag, double-click for 0 dB',
  resize: 'Drag to resize the track, double-click to reset', name: 'Double-click to rename, right-click for track actions',
};
