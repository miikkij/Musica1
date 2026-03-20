# Volume Automation — Design Spec

**Date:** 2026-03-20
**Status:** Draft

## Overview

Add a per-track volume automation lane to the Canvas DAW. Each track can be expanded to show a sub-lane below the waveform where users place envelope points to control volume over time. Designed to support future automation parameters (pan, etc.) but only volume is implemented now.

## Data Model

### Track Automation Object

Added to each track:

```js
track.automation = {
  visible: false,       // is the automation lane expanded?
  parameter: 'volume',  // which parameter is shown (only 'volume' for now)
  points: [],           // sorted by time, ascending
}
```

### Automation Point

```js
{ time: 5.0, value: 0.5 }  // time in seconds, value 0-1
```

Points are always kept sorted by `time`.

### Selected Automation Point State

New module-level state variable:

```js
let selectedAutomationPoint = null;  // { trackId, pointIndex } or null
```

- Visually distinct: selected point renders with a white outline ring (2px)
- Cleared by: clicking elsewhere, pressing Escape, switching modes
- Used for Delete key deletion

### Default Behavior

- No points: track uses its base `track.volume` — no automation active
- With points: automation overrides `track.volume` for the duration

### Interpolation

- Between two points: linear interpolation
- Before the first point: flat at the first point's value (extends backwards)
- After the last point: flat at the last point's value (extends forwards)
- A single point at value 0.5 means the entire track plays at 50%

## Dynamic Track Heights

### Layout Constants

| Constant | Value |
|----------|-------|
| `TRACK_HEIGHT` | 90px (unchanged) |
| `AUTOMATION_LANE_HEIGHT` | 40px (new) |

### Effective Track Height

Introduce a helper function used everywhere track height is needed:

```js
function getTrackHeight(track) {
  return TRACK_HEIGHT + (track.automation.visible ? AUTOMATION_LANE_HEIGHT : 0);
}
```

### Cumulative Y Offset Helper

Replace all `index * (TRACK_HEIGHT + TRACK_GAP)` patterns with a helper:

```js
function trackYOffset(index) {
  let y = 0;
  for (let i = 0; i < index; i++) {
    y += getTrackHeight(tracks[i]) + TRACK_GAP;
  }
  return y;
}
```

### Locations That Must Be Updated

The following patterns in `engine.js` currently use fixed `TRACK_HEIGHT` and must use the new helpers:

1. **`trackAtY(y)`** — currently `Math.floor(ty / (TRACK_HEIGHT + TRACK_GAP))`. Must iterate tracks with cumulative height to find which track a Y coordinate falls in. Also returns whether the click is in the automation lane area (relY > TRACK_HEIGHT).
2. **`drawTrack(track, index)`** — track Y position: `RULER_HEIGHT + trackYOffset(index)`
3. **`draw()` ruler/grid lines** — vertical grid lines endpoint must sum all track heights
4. **`draw()` "add new track" drop zone** — Y position after last track must use cumulative sum
5. **`drawClip()`** — clip Y and height use track position, already passed as parameter (no change needed if `drawTrack` passes correct Y)
6. **`onMouseDown/onMouseMove/onMouseUp`** — all hit testing goes through `trackAtY()`, so fixing that function propagates to all interaction handlers
7. **Canvas total height** — `canvas.height` calculation must sum all track effective heights

### Updated `trackAtY` Return Value

Currently returns just a track index. Updated to return more info:

```js
function trackAtY(canvasY) {
  const ty = canvasY - RULER_HEIGHT;
  if (ty < 0) return null;
  let cumY = 0;
  for (let i = 0; i < tracks.length; i++) {
    const h = getTrackHeight(tracks[i]);
    if (ty < cumY + h) {
      const relY = ty - cumY;
      const inAutomationLane = relY >= TRACK_HEIGHT && tracks[i].automation.visible;
      return { index: i, relY, inAutomationLane };
    }
    cumY += h + TRACK_GAP;
  }
  return null; // below all tracks (drop zone for new track)
}
```

Callers that currently use `trackAtY` as a simple index must be updated to use `result.index`.

## Track Header Layout

### Main Header (0–90px relY)

Existing layout, with one addition:

| Element | Position (relY) |
|---------|----------------|
| Track name | 16px |
| M / S buttons | 24–36px |
| Volume bar | 38–42px |
| **Automation toggle ▸/▼** | **52–64px** (new) |

Toggle button hit area: `relX` 8–24px, `relY` 52–64px within the track header.

- `▸` when collapsed, `▼` when expanded
- Rendered in muted color (`#666`), brighter on hover (`#aaa`)
- Small green dot next to toggle when `automation.points.length > 0` (indicates active automation)

### Automation Header (90–130px relY, only when expanded)

Below the main header, within the track header column:

- Background: `#0d1117`
- "VOL" label at (8px, relY 98px) in blue (`#4dabf7`), font-size 9px
- Future: this becomes a clickable dropdown for parameter selection

### Header Click Handling

The existing header click handler checks `relY` for mute/solo/volume. Updated logic:

```
if relY < TRACK_HEIGHT:
  → existing logic (name, mute, solo, volume bar, automation toggle)
else if relY >= TRACK_HEIGHT and track.automation.visible:
  → automation header clicks (parameter dropdown, future)
```

## Automation Lane Rendering

### Background

- Automation lane background: `#0a0f1a` (slightly darker than track background)
- Separated from waveform area by a 1px dashed border (`#333`)

### Envelope Line

- Green line (`#4caf82`) connecting points with 1.5px stroke
- Filled area below the envelope line with low-opacity green (`rgba(76, 175, 130, 0.1)`) for visual clarity
- When no points exist but lane is visible: show a horizontal dashed line at 100% with hint text "Click to add points"

### Points

- Default: green circles, 4px radius, filled `#4caf82`
- Hovered: 6px radius, brighter green (`#5fc98e`), cursor changes to pointer
- Selected: 4px radius with 2px white outline ring
- Dragging: 6px radius, shows tooltip with value (e.g. "72%")

### Scale Indicators

- Left edge of the lane (in the automation header area): small "100%" label at top, "0%" at bottom, in muted color (`#555`, font-size 8px)

## Interaction

### Adding Points

- In **Move mode**, click on an empty area of the automation lane (not on an existing point) to add a point
- X position = time (snaps to beat grid when Snap BPM is on)
- Y position = volume value (0 at bottom of lane, 1 at top, always free — no snap)
- New point inserted in sorted order by time
- Newly added point becomes `selectedAutomationPoint`

### Moving Points

- Click and drag an existing point to reposition
- X: snaps to beat grid when Snap BPM is on, free when off
- Y: always free
- Point cannot be dragged outside the automation lane bounds
- Value clamped to 0.0–1.0

### Drag State

New drag type added to the existing `dragState` object:

```js
dragState = {
  type: 'automation',
  trackId: track.id,
  pointIndex: 3,       // index in track.automation.points
  offsetX: 0,          // not used (point snaps to cursor)
}
```

`onMouseMove`: when `dragState.type === 'automation'`, update the point's `time` and `value` based on cursor position. Clamp value to 0–1, snap time if Snap BPM is on.

`onMouseUp`: when `dragState.type === 'automation'`, re-sort points array (in case the point was dragged past another point's time), clear `dragState`.

### Deleting Points

- **Right-click on a point**: delete it directly. Suppress the normal context menu (`e.preventDefault()` on `contextmenu` event when the right-click hits an automation point). The regular clip context menu only shows when right-clicking on a clip, not an automation point.
- **Delete key**: if `selectedAutomationPoint` is set, delete that point and clear the selection.
- If the last point is deleted, automation becomes inactive and the track reverts to `track.volume`.

### Hit Testing

- Point hit radius: 8px (larger than visual radius for easier clicking)
- When multiple points are close, prefer the nearest one
- Hit testing priority order: automation points → clip edges (resize) → clips → track header → empty track area

### Mode Behavior

- **Cursor mode**: clicking in the automation lane seeks the playhead (same as clicking the waveform area)
- **Move mode**: clicking in the automation lane adds/moves points
- **Select mode**: no special behavior in the automation lane (select region works as usual)

## Audio Playback Integration

### Current State

In `play()`, each track creates a `GainNode` set to `track.volume` (static value).

### With Automation

Use Web Audio API's `AudioParam` scheduling for sample-accurate automation:

```js
const gainNode = audioCtx.createGain();
const points = track.automation.points;

if (points.length > 0) {
  // Start at the interpolated value at playhead position
  const startValue = getAutomationValueAtTime(points, playStartOffset);
  gainNode.gain.setValueAtTime(startValue, audioCtx.currentTime);

  // Schedule ramps for all points ahead of the playhead
  for (const point of points) {
    if (point.time > playStartOffset) {
      const when = audioCtx.currentTime + (point.time - playStartOffset);
      gainNode.gain.linearRampToValueAtTime(point.value, when);
    }
  }
} else {
  // No automation — use static track volume
  gainNode.gain.setValueAtTime(track.volume, audioCtx.currentTime);
}
```

`getAutomationValueAtTime(points, time)` performs the linear interpolation:
- Before first point: returns first point's value
- After last point: returns last point's value
- Between points: linear interpolation
- No points: returns `null` (caller uses `track.volume`)

### Editing During Playback

Editing automation points while playback is active does NOT live-update the audio. Web Audio `AudioParam` schedules are immutable once set. The user must stop and restart playback to hear changes. This is acceptable for v1 — live editing would require re-scheduling the entire gain node which adds complexity.

### Mute/Solo

Unchanged — muted tracks are skipped entirely during playback scheduling. Solo logic works the same.

## Serialization & Persistence

### getState()

The `automation` object is included in each track's serialized state:

```js
{
  id, name, color, volume, muted, solo,
  automation: { visible, parameter, points },
  clips: [...]
}
```

### restoreState()

When loading, if a track has `automation` data, restore it. If absent (old saves, backwards compatibility), initialize with defaults:

```js
automation: { visible: false, parameter: 'volume', points: [] }
```

### localStorage autosave

No additional changes needed — the autosave already serializes the full engine state via `getState()`.

## Minimap

The minimap (`minimap.js`) renders a proportional overview of all tracks. With dynamic track heights, the minimap should **ignore** automation lane expansion and render all tracks at equal proportional height. This keeps the minimap simple and avoids visual confusion when some tracks are expanded.

## Files Modified

| File | Changes |
|------|---------|
| `composer/src/engine.js` | `AUTOMATION_LANE_HEIGHT` constant, `getTrackHeight()` / `trackYOffset()` helpers, updated `trackAtY()` with `inAutomationLane` flag, automation data model on tracks, `selectedAutomationPoint` state, automation toggle in track header, automation lane rendering (background, envelope, points, labels, scale), point hit testing, point add/move/delete interaction, new `'automation'` drag type, right-click suppression for automation points, gain scheduling with `AudioParam` automation, `getAutomationValueAtTime()` helper, serialization/restore with backwards compat, canvas height calculation updated |

No other files need modification — all rendering and interaction is Canvas-based within `engine.js`. The minimap already reads track data dynamically and does not need changes (it uses proportional rendering, not pixel heights from engine).

## Out of Scope

- Pan automation or other parameters (UI designed for it, only volume implemented)
- Bezier/curved envelope segments (linear only)
- Copy/paste automation points
- Automation recording (capturing fader movements during playback)
- Automation on the master bus
- Live-updating audio during playback when editing points (v1: stop/restart required)
