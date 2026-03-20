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

### Default Behavior

- No points: track uses its base `track.volume` — no automation active
- With points: automation overrides `track.volume` for the duration

### Interpolation

- Between two points: linear interpolation
- Before the first point: flat at the first point's value (extends backwards)
- After the last point: flat at the last point's value (extends forwards)
- A single point at value 0.5 means the entire track plays at 50%

## Track Expansion

### Layout Constants

| State | Height |
|-------|--------|
| Normal (collapsed) | 90px (TRACK_HEIGHT, unchanged) |
| Expanded (automation visible) | 130px (90px + 40px automation lane) |

New constant: `AUTOMATION_LANE_HEIGHT = 40`

### Toggle

- Small `▸`/`▼` toggle button on the track header
- Click to expand/collapse the automation lane
- When collapsed, automation data still applies to playback — it's just not visible
- The volume bar in the track header shows a small colored indicator when automation points exist (to signal that the static volume is being overridden)

### Track Header (Automation Lane Area)

When expanded, the 40px automation lane has its own header section within the 160px track header column:

- Parameter dropdown: `<select>` style label showing "VOL" (future: "PAN", etc.)
- For now, "VOL" is the only option — rendered as a static label, not a real dropdown
- Styled in blue (`#4dabf7`) to match the automation lane theme

## Automation Lane Rendering

### Background

- Automation lane background: `#0a0f1a` (slightly darker than track background)
- Separated from waveform area by a 1px dashed border (`#333`)

### Envelope Line

- Green line (`#4caf82`) connecting points with 1.5px stroke
- Filled area below the envelope line with low-opacity green (`rgba(76, 175, 130, 0.1)`) for visual clarity

### Points

- Default: green circles, 4px radius, filled `#4caf82`
- Hovered: 6px radius, brighter green (`#5fc98e`), cursor changes to pointer
- Dragging: 6px radius, shows tooltip with value (e.g. "72%")

### Scale Indicators

- Left edge of the lane: small "100%" label at top, "0%" at bottom, in muted color (`#555`, font-size 8px)

## Interaction

### Adding Points

- In **Move mode**, click on an empty area of the automation lane to add a point
- X position = time (snaps to beat grid when Snap BPM is on)
- Y position = volume value (0 at bottom, 1 at top, always free — no snap)
- New point inserted in sorted order by time

### Moving Points

- Click and drag an existing point to reposition
- X: snaps to beat grid when Snap BPM is on, free when off
- Y: always free
- Point cannot be dragged outside the automation lane bounds
- Value clamped to 0.0–1.0

### Deleting Points

- Right-click a point: delete it directly (no context menu submenu needed — just remove the point)
- Or: click a point to select it, then press Delete key
- If the last point is deleted, automation becomes inactive and the track reverts to `track.volume`

### Hit Testing

- Point hit radius: 8px (larger than visual radius for easier clicking)
- When multiple points are close, prefer the nearest one
- Hit testing checks automation points before checking clips (automation is on top)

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

## Files Modified

| File | Changes |
|------|---------|
| `composer/src/engine.js` | Automation data model on tracks, `AUTOMATION_LANE_HEIGHT` constant, dynamic track height calculation, automation lane rendering (background, envelope, points, labels), point hit testing, point add/move/delete interaction, gain scheduling with `AudioParam` automation, `getAutomationValueAtTime()` helper, serialization/restore with backwards compat |

No other files need modification — all rendering and interaction is Canvas-based within `engine.js`.

## Out of Scope

- Pan automation or other parameters (UI designed for it, only volume implemented)
- Bezier/curved envelope segments (linear only)
- Copy/paste automation points
- Automation recording (capturing fader movements during playback)
- Automation on the master bus
