# Volume Automation Implementation Plan

> **Status (2026-12-12): historical.** This plan was carried out in March 2026 and later superseded (the composer was rebuilt in the October 2026 sessions; see CHANGELOG.md). The unchecked boxes are not open work. Current plan: the public AIMEAT organism Musica1, workspace Development (see CLAUDE.md).

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add per-track volume automation with an expandable sub-lane, envelope points, linear interpolation, and Web Audio API gain scheduling.

**Architecture:** All changes are in `composer/src/engine.js`. The track data model gains an `automation` object. Dynamic track heights replace the fixed `TRACK_HEIGHT` assumption via `getTrackHeight()` and `trackYOffset()` helpers. The automation lane renders below the waveform area, with point interaction in Move mode and `AudioParam` scheduling during playback.

**Tech Stack:** Vanilla JS, Canvas 2D API, Web Audio API (`linearRampToValueAtTime`).

**Spec:** `docs/superpowers/specs/2026-03-20-volume-automation-design.md`

---

### Task 1: Data Model and Height Helpers

**Files:**
- Modify: `composer/src/engine.js:37` (add selectedAutomationPoint state)
- Modify: `composer/src/engine.js:43-48` (add AUTOMATION_LANE_HEIGHT constant)
- Modify: `composer/src/engine.js:97-111` (add automation to track creation)
- Modify: `composer/src/engine.js:265-305` (serialization)

- [ ] **Step 1: Add new state and constants**

After line 38 (`let selectRegion = null;`), add:

```js
let selectedAutomationPoint = null; // { trackId, pointIndex } or null
let hoveredAutomationPoint = null;  // { trackId, pointIndex } or null
```

After line 48 (`const RESIZE_HANDLE_WIDTH = 8;`), add:

```js
const AUTOMATION_LANE_HEIGHT = 40;
```

- [ ] **Step 2: Add automation to track creation**

In `addTrack()` (line 97-111), add `automation` to the track object after `clips: []`:

```js
    clips: [],
    automation: { visible: false, parameter: 'volume', points: [] },
```

- [ ] **Step 3: Add height helper functions**

After the `TRACK_COLORS` line (line 50), add:

```js
function getTrackHeight(track) {
  return TRACK_HEIGHT + (track.automation.visible ? AUTOMATION_LANE_HEIGHT : 0);
}

function trackYOffset(index) {
  let y = 0;
  for (let i = 0; i < index; i++) {
    y += getTrackHeight(tracks[i]) + TRACK_GAP;
  }
  return y;
}
```

- [ ] **Step 4: Add automation interpolation helper**

After the height helpers, add:

```js
function getAutomationValueAtTime(points, time) {
  if (!points || points.length === 0) return null;
  if (time <= points[0].time) return points[0].value;
  if (time >= points[points.length - 1].time) return points[points.length - 1].value;
  for (let i = 0; i < points.length - 1; i++) {
    if (time >= points[i].time && time <= points[i + 1].time) {
      const t = (time - points[i].time) / (points[i + 1].time - points[i].time);
      return points[i].value + t * (points[i + 1].value - points[i].value);
    }
  }
  return points[points.length - 1].value;
}
```

- [ ] **Step 5: Update serialization — getState()**

In `getState()` (line 244-263), add `automation` to the track serialization after `solo: t.solo,`:

```js
      automation: t.automation ? {
        visible: t.automation.visible,
        parameter: t.automation.parameter,
        points: t.automation.points.map(p => ({ time: p.time, value: p.value })),
      } : undefined,
```

- [ ] **Step 6: Update serialization — restoreState()**

In `restoreState()` (line 272-283), add `automation` to the restored track object after `clips: [],`:

```js
      automation: tData.automation
        ? { visible: tData.automation.visible, parameter: tData.automation.parameter || 'volume', points: tData.automation.points || [] }
        : { visible: false, parameter: 'volume', points: [] },
```

- [ ] **Step 7: Commit**

```bash
git add composer/src/engine.js
git commit -m "feat(automation): add data model, height helpers, and serialization"
```

---

### Task 2: Update trackAtY and All Fixed-Height References

**Files:**
- Modify: `composer/src/engine.js:402-408` (trackAtY)
- Modify: `composer/src/engine.js:442` (add track drop zone Y)
- Modify: `composer/src/engine.js:526` (BPM grid lines endpoint)
- Modify: `composer/src/engine.js:533` (drawTrack Y position)
- Modify: `composer/src/engine.js:694` (header click relY)
- Modify: `composer/src/engine.js:869` (drop handler trackAtY usage)

- [ ] **Step 1: Rewrite trackAtY()**

Replace lines 402-408:

```js
function trackAtY(y) {
  const ty = y - RULER_HEIGHT;
  if (ty < 0) return { track: null, index: -1 };
  let cumY = 0;
  for (let i = 0; i < tracks.length; i++) {
    const h = getTrackHeight(tracks[i]);
    if (ty < cumY + h) {
      const relY = ty - cumY;
      const inAutomationLane = relY >= TRACK_HEIGHT && tracks[i].automation.visible;
      return { track: tracks[i], index: i, relY, inAutomationLane };
    }
    cumY += h + TRACK_GAP;
  }
  // Below all tracks
  return { track: null, index: tracks.length, relY: 0, inAutomationLane: false };
}
```

- [ ] **Step 2: Update "Add Track" drop zone Y**

In `draw()`, change line 442 from:

```js
  const addTrackY = RULER_HEIGHT + tracks.length * (TRACK_HEIGHT + TRACK_GAP);
```

to:

```js
  const addTrackY = RULER_HEIGHT + trackYOffset(tracks.length);
```

- [ ] **Step 3: Update BPM grid lines endpoint**

In `drawRuler()`, change line 526 from:

```js
      ctx.lineTo(x, RULER_HEIGHT + tracks.length * (TRACK_HEIGHT + TRACK_GAP));
```

to:

```js
      ctx.lineTo(x, RULER_HEIGHT + trackYOffset(tracks.length));
```

- [ ] **Step 4: Update drawTrack() Y position**

In `drawTrack()`, change line 533 from:

```js
  const y = RULER_HEIGHT + index * (TRACK_HEIGHT + TRACK_GAP);
```

to:

```js
  const y = RULER_HEIGHT + trackYOffset(index);
```

- [ ] **Step 5: Update header click relY calculation**

In `onMouseDown()`, change lines 691-694 from:

```js
  if (pos.x < TRACK_HEADER_WIDTH) {
    const { track } = trackAtY(pos.y);
    if (track) {
      const relY = (pos.y - RULER_HEIGHT) % (TRACK_HEIGHT + TRACK_GAP);
```

to:

```js
  if (pos.x < TRACK_HEADER_WIDTH) {
    const { track, relY } = trackAtY(pos.y);
    if (track) {
```

The updated `trackAtY` returns `relY` directly, removing the fixed-height modulo calculation.

- [ ] **Step 6: Update clipAtPos to ignore automation lane**

In `clipAtPos()` (line 410-421), update to check `inAutomationLane`:

Change:
```js
function clipAtPos(x, y) {
  const { track } = trackAtY(y);
  if (!track) return null;
```

to:
```js
function clipAtPos(x, y) {
  const { track, inAutomationLane } = trackAtY(y);
  if (!track || inAutomationLane) return null;
```

This prevents clips from being "hit" when clicking in the automation lane area.

- [ ] **Step 6: Verify drop handler still works**

The `onDrop()` handler at line 869 calls `trackAtY(pos.y)` and uses `track` and `index`. The updated `trackAtY` returns the same shape (with extra fields), so `index >= tracks.length` still works for the "below all tracks" case. No changes needed.

- [ ] **Step 7: Manual test**

Build (`cd composer && npm run build`) and verify:
- Existing tracks render at correct positions
- Click mute/solo still works
- Volume bar click still works
- Dropping clips still works
- No visual glitches

- [ ] **Step 8: Commit**

```bash
git add composer/src/engine.js
git commit -m "feat(automation): replace fixed track heights with dynamic helpers"
```

---

### Task 3: Automation Toggle and Track Header

**Files:**
- Modify: `composer/src/engine.js` — `drawTrack()` function and `onMouseDown()` header handler

- [ ] **Step 1: Add automation toggle to drawTrack()**

In `drawTrack()`, after the volume bar drawing (after line 561), add the automation toggle button and active indicator:

```js
  // Automation toggle
  const autoToggle = track.automation.visible ? '\u25BC' : '\u25B8'; // ▼ or ▸
  ctx.fillStyle = '#666';
  ctx.font = '10px sans-serif';
  ctx.fillText(autoToggle, 10, y + 58);
  // "Auto" label
  ctx.fillStyle = '#555';
  ctx.font = '8px sans-serif';
  ctx.fillText('Auto', 22, y + 58);
  // Green dot if automation has points
  if (track.automation.points.length > 0) {
    ctx.fillStyle = '#4caf82';
    ctx.beginPath();
    ctx.arc(55, y + 55, 3, 0, Math.PI * 2);
    ctx.fill();
  }
```

- [ ] **Step 2: Draw automation lane header when expanded**

Still in `drawTrack()`, after the track bottom border (after line 578), add the automation lane rendering when visible:

```js
  // Automation lane (when expanded)
  if (track.automation.visible) {
    const autoY = y + TRACK_HEIGHT;

    // Dashed separator
    ctx.strokeStyle = '#333';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(0, autoY);
    ctx.lineTo(displayW, autoY);
    ctx.stroke();
    ctx.setLineDash([]);

    // Automation header
    ctx.fillStyle = '#0d1117';
    ctx.fillRect(0, autoY, TRACK_HEADER_WIDTH, AUTOMATION_LANE_HEIGHT);
    ctx.fillStyle = '#4dabf7';
    ctx.font = '9px sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('VOL', 10, autoY + 14);

    // Scale labels
    ctx.fillStyle = '#555';
    ctx.font = '8px sans-serif';
    ctx.fillText('100%', 10, autoY + 26);
    ctx.fillText('0%', 10, autoY + AUTOMATION_LANE_HEIGHT - 2);

    // Automation lane body background
    ctx.fillStyle = '#0a0f1a';
    ctx.fillRect(TRACK_HEADER_WIDTH, autoY, displayW - TRACK_HEADER_WIDTH, AUTOMATION_LANE_HEIGHT);

    // Draw automation envelope
    drawAutomationEnvelope(track, autoY, displayW);
  }

  // Update bottom border to use full track height
  ctx.strokeStyle = '#222';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, y + getTrackHeight(track));
  ctx.lineTo(displayW, y + getTrackHeight(track));
  ctx.stroke();
```

**Important:** Remove the existing bottom border drawing (lines 573-578) — replace these lines:

```js
  // Track bottom border
  ctx.strokeStyle = '#222';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, y + TRACK_HEIGHT);
  ctx.lineTo(displayW, y + TRACK_HEIGHT);
  ctx.stroke();
```

with nothing (delete them). The new bottom border code above (at `y + getTrackHeight(track)`) replaces them and accounts for dynamic height.

- [ ] **Step 3: Handle automation toggle click**

In `onMouseDown()`, inside the header click handler (the `if (pos.x < TRACK_HEADER_WIDTH)` block), add after the volume bar handler (after the `relY >= 36 && relY <= 44` block):

```js
      // Automation toggle
      if (relY >= 48 && relY <= 65 && pos.x < 60) {
        track.automation.visible = !track.automation.visible;
        notifyChange();
        draw();
        return;
      }
```

- [ ] **Step 4: Manual test**

Build and verify:
- Each track shows a ▸ Auto toggle at ~y+55 in the header
- Clicking the toggle expands the track to show a 40px automation lane below
- Clicking again collapses it
- The "VOL" label and scale indicators appear in the automation header
- BPM grid lines extend through expanded tracks correctly
- Tracks below an expanded track render at the correct position

- [ ] **Step 6: Commit**

```bash
git add composer/src/engine.js
git commit -m "feat(automation): add toggle button and automation lane rendering"
```

---

### Task 4: Draw Automation Envelope

**Files:**
- Modify: `composer/src/engine.js` — add `drawAutomationEnvelope()` function

- [ ] **Step 1: Add the drawAutomationEnvelope function**

Add after the `drawClip()` function:

```js
function drawAutomationEnvelope(track, autoY, displayW) {
  const points = track.automation.points;
  const laneTop = autoY + 2;
  const laneBottom = autoY + AUTOMATION_LANE_HEIGHT - 2;
  const laneH = laneBottom - laneTop;

  function valueToY(val) {
    return laneBottom - val * laneH; // 0 = bottom, 1 = top
  }

  function timeToLaneX(time) {
    return timeToX(time);
  }

  if (points.length === 0) {
    // Hint text
    ctx.fillStyle = '#444';
    ctx.font = '9px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Click to add points (Move mode)', (TRACK_HEADER_WIDTH + displayW) / 2, autoY + AUTOMATION_LANE_HEIGHT / 2 + 3);
    ctx.textAlign = 'left';
    return;
  }

  // Draw filled area under envelope
  ctx.beginPath();
  const startX = Math.max(TRACK_HEADER_WIDTH, timeToLaneX(0));
  ctx.moveTo(startX, laneBottom);

  // Extend first point backwards
  if (points[0].time > 0) {
    ctx.lineTo(startX, valueToY(points[0].value));
  }

  for (const p of points) {
    const px = timeToLaneX(p.time);
    ctx.lineTo(px, valueToY(p.value));
  }

  // Extend last point forwards
  ctx.lineTo(displayW, valueToY(points[points.length - 1].value));
  ctx.lineTo(displayW, laneBottom);
  ctx.closePath();
  ctx.fillStyle = 'rgba(76, 175, 130, 0.1)';
  ctx.fill();

  // Draw envelope line
  ctx.beginPath();
  if (points[0].time > 0) {
    ctx.moveTo(startX, valueToY(points[0].value));
  } else {
    ctx.moveTo(timeToLaneX(points[0].time), valueToY(points[0].value));
  }
  for (const p of points) {
    ctx.lineTo(timeToLaneX(p.time), valueToY(p.value));
  }
  ctx.lineTo(displayW, valueToY(points[points.length - 1].value));
  ctx.strokeStyle = '#4caf82';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Draw points
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const px = timeToLaneX(p.time);
    const py = valueToY(p.value);

    const isSelected = selectedAutomationPoint?.trackId === track.id && selectedAutomationPoint?.pointIndex === i;
    const isHovered = hoveredAutomationPoint?.trackId === track.id && hoveredAutomationPoint?.pointIndex === i;
    const radius = (isHovered || isSelected) ? 6 : 4;

    ctx.beginPath();
    ctx.arc(px, py, radius, 0, Math.PI * 2);
    ctx.fillStyle = isHovered ? '#5fc98e' : '#4caf82';
    ctx.fill();

    // Selected ring
    if (isSelected) {
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    // Tooltip on hover/drag
    if (isHovered || (dragState?.type === 'automation' && dragState.trackId === track.id && dragState.pointIndex === i)) {
      ctx.fillStyle = '#ddd';
      ctx.font = '9px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(`${Math.round(p.value * 100)}%`, px, py - 10);
      ctx.textAlign = 'left';
    }
  }
}
```

- [ ] **Step 2: Manual test**

Build and verify:
- Expand a track's automation lane — should show "Click to add points" hint
- (No points can be added yet — that's the next task)

- [ ] **Step 3: Commit**

```bash
git add composer/src/engine.js
git commit -m "feat(automation): draw envelope line, filled area, and point circles"
```

---

### Task 5: Point Interaction — Add, Move, Delete

**Files:**
- Modify: `composer/src/engine.js` — `onMouseDown()`, `onMouseMove()`, `onMouseUp()`, context menu handler

- [ ] **Step 1: Add automation point hit test helper**

Add after `drawAutomationEnvelope()`:

```js
function automationPointAtPos(x, y) {
  for (let i = 0; i < tracks.length; i++) {
    const track = tracks[i];
    if (!track.automation.visible || track.automation.points.length === 0) continue;
    const trackY = RULER_HEIGHT + trackYOffset(i);
    const autoY = trackY + TRACK_HEIGHT;
    const laneTop = autoY + 2;
    const laneBottom = autoY + AUTOMATION_LANE_HEIGHT - 2;
    const laneH = laneBottom - laneTop;

    for (let j = 0; j < track.automation.points.length; j++) {
      const p = track.automation.points[j];
      const px = timeToX(p.time);
      const py = laneBottom - p.value * laneH;
      const dist = Math.sqrt((x - px) ** 2 + (y - py) ** 2);
      if (dist <= 8) {
        return { track, trackIndex: i, pointIndex: j, point: p };
      }
    }
  }
  return null;
}
```

- [ ] **Step 2: Update onMouseDown for automation interaction**

In `onMouseDown()`, after the header click handler block and the ruler click block, but **before** the existing `const clip = clipAtPos(pos.x, pos.y);` line (line 724), add automation point handling:

```js
  // Automation point interaction (Move mode)
  if (mode === 'move') {
    const autoHit = automationPointAtPos(pos.x, pos.y);
    if (autoHit) {
      // Right-click = delete point
      if (e.button === 2) {
        autoHit.track.automation.points.splice(autoHit.pointIndex, 1);
        if (selectedAutomationPoint?.trackId === autoHit.track.id && selectedAutomationPoint?.pointIndex === autoHit.pointIndex) {
          selectedAutomationPoint = null;
        }
        notifyChange();
        draw();
        return;
      }
      // Left-click = select and start drag
      selectedAutomationPoint = { trackId: autoHit.track.id, pointIndex: autoHit.pointIndex };
      selectedClip = null;
      dragState = {
        type: 'automation',
        trackId: autoHit.track.id,
        pointIndex: autoHit.pointIndex,
      };
      draw();
      return;
    }

    // Click in automation lane (not on a point) = add new point
    const { track: clickTrack, inAutomationLane } = trackAtY(pos.y);
    if (clickTrack && inAutomationLane) {
      const time = snap(xToTime(pos.x));
      const trackY = RULER_HEIGHT + trackYOffset(tracks.indexOf(clickTrack));
      const autoY = trackY + TRACK_HEIGHT;
      const laneTop = autoY + 2;
      const laneBottom = autoY + AUTOMATION_LANE_HEIGHT - 2;
      const value = Math.max(0, Math.min(1, (laneBottom - pos.y) / (laneBottom - laneTop)));

      clickTrack.automation.points.push({ time, value });
      clickTrack.automation.points.sort((a, b) => a.time - b.time);
      const newIdx = clickTrack.automation.points.findIndex(p => p.time === time && p.value === value);
      selectedAutomationPoint = { trackId: clickTrack.id, pointIndex: newIdx };
      selectedClip = null;
      notifyChange();
      draw();
      return;
    }
  }

  // Clear automation selection when clicking elsewhere
  if (selectedAutomationPoint) {
    const { inAutomationLane } = trackAtY(pos.y);
    if (!inAutomationLane) {
      selectedAutomationPoint = null;
    }
  }
```

- [ ] **Step 3: Update onMouseMove for automation drag and hover**

In `onMouseMove()`, inside the `if (dragState)` block, add a new case before the existing `} else if (selectRegion && mode === 'select')` line:

```js
    } else if (dragState.type === 'automation') {
      const track = tracks.find(t => t.id === dragState.trackId);
      if (track) {
        const time = snap(xToTime(pos.x));
        const trackIdx = tracks.indexOf(track);
        const trackY = RULER_HEIGHT + trackYOffset(trackIdx);
        const autoY = trackY + TRACK_HEIGHT;
        const laneTop = autoY + 2;
        const laneBottom = autoY + AUTOMATION_LANE_HEIGHT - 2;
        const value = Math.max(0, Math.min(1, (laneBottom - pos.y) / (laneBottom - laneTop)));

        track.automation.points[dragState.pointIndex].time = Math.max(0, time);
        track.automation.points[dragState.pointIndex].value = value;
        draw();
      }
```

Add hover detection in the cursor-style section at the bottom of `onMouseMove()`. Replace the entire cursor style block (lines 804-816) with:

```js
  // Cursor style and automation hover
  if (!dragState) {
    const autoHit = (mode === 'move') ? automationPointAtPos(pos.x, pos.y) : null;
    if (autoHit) {
      hoveredAutomationPoint = { trackId: autoHit.track.id, pointIndex: autoHit.pointIndex };
      canvas.style.cursor = 'pointer';
    } else {
      if (hoveredAutomationPoint) {
        hoveredAutomationPoint = null;
      }
      if (mode === 'move') {
        const clip = clipAtPos(pos.x, pos.y);
        if (clip) {
          const clipEndX = timeToX(clip.startTime + clip.duration * clip.loopCount);
          if (pos.x >= clipEndX - RESIZE_HANDLE_WIDTH && pos.x <= clipEndX) {
            canvas.style.cursor = 'ew-resize';
          } else {
            canvas.style.cursor = 'grab';
          }
        } else {
          const { inAutomationLane } = trackAtY(pos.y);
          canvas.style.cursor = inAutomationLane ? 'crosshair' : 'default';
        }
      } else {
        canvas.style.cursor = mode === 'cursor' ? 'default' : 'crosshair';
      }
    }
    draw();
  }
```

- [ ] **Step 4: Update onMouseUp for automation drag**

In `onMouseUp()`, update the `if (dragState)` block to handle automation re-sorting:

```js
function onMouseUp(e) {
  if (dragState) {
    if (dragState.type === 'automation') {
      // Re-sort points after drag (point may have crossed another)
      const track = tracks.find(t => t.id === dragState.trackId);
      if (track) {
        const point = track.automation.points[dragState.pointIndex];
        track.automation.points.sort((a, b) => a.time - b.time);
        // Update selectedAutomationPoint index after sort
        const newIdx = track.automation.points.indexOf(point);
        if (selectedAutomationPoint?.trackId === track.id) {
          selectedAutomationPoint.pointIndex = newIdx;
        }
      }
    }
    notifyChange();
    dragState = null;
    draw();
  }
  if (selectRegion && mode === 'select') {
    if (selectRegion.end < selectRegion.start) {
      [selectRegion.start, selectRegion.end] = [selectRegion.end, selectRegion.start];
    }
    if (onSelectCallback && selectRegion.end > selectRegion.start) {
      onSelectCallback(selectRegion.start, selectRegion.end);
    }
  }
}
```

- [ ] **Step 5: Handle right-click suppression for automation points**

The existing `contextmenu` handler (line 667) already calls `e.preventDefault()`. The right-click deletion in Step 2 uses `e.button === 2` in `onMouseDown`. This works because `contextmenu` is prevented globally on the canvas. No additional changes needed.

- [ ] **Step 6: Clear automation selection on Escape and mode switch**

In `engine.js`, update `setMode()` to clear automation selection:

Change:
```js
export function setMode(m) { mode = m; draw(); }
```

to:
```js
export function setMode(m) { mode = m; selectedAutomationPoint = null; hoveredAutomationPoint = null; draw(); }
```

In `main.js`, add an Escape key handler in the keyboard shortcuts (inside the `switch (e.key)` block):

```js
    case 'Escape':
      selectedAutomationPoint = null; // Can't access directly — need engine export
      break;
```

Actually, since `selectedAutomationPoint` is internal to engine.js, export a clear function:

In `engine.js`, add:

```js
export function clearAutomationSelection() {
  selectedAutomationPoint = null;
  hoveredAutomationPoint = null;
  draw();
}
```

In `main.js`, import `clearAutomationSelection` and add to the keyboard handler:

```js
    case 'Escape':
      clearAutomationSelection();
      break;
```

- [ ] **Step 7: Handle Delete key for selected automation point**

In `main.js`, the keyboard handler for Delete/Backspace currently removes selected clips. The automation point deletion needs to be handled inside `engine.js` or exposed via a function. Add an export to `engine.js`:

```js
export function deleteSelectedAutomationPoint() {
  if (!selectedAutomationPoint) return false;
  const track = tracks.find(t => t.id === selectedAutomationPoint.trackId);
  if (track) {
    track.automation.points.splice(selectedAutomationPoint.pointIndex, 1);
    selectedAutomationPoint = null;
    notifyChange();
    draw();
    return true;
  }
  return false;
}
```

In `main.js`, import this function and update the Delete/Backspace handler:

Change from:
```js
    case 'Delete':
    case 'Backspace':
      e.preventDefault();
      const clip = getSelectedClip();
      if (clip) { removeClip(clip.id); autoSave(); }
      break;
```

to:
```js
    case 'Delete':
    case 'Backspace':
      e.preventDefault();
      if (deleteSelectedAutomationPoint()) {
        autoSave();
      } else {
        const clip = getSelectedClip();
        if (clip) { removeClip(clip.id); autoSave(); }
      }
      break;
```

- [ ] **Step 7: Manual test**

Build and verify:
1. Expand a track's automation lane
2. Switch to Move mode
3. Click in the automation lane — a green point should appear
4. Click elsewhere to add more points — they should be connected by green lines
5. Drag a point to a new position
6. Hover a point — should enlarge and show percentage
7. Right-click a point — should delete it
8. Click a point, press Delete — should delete it
9. With Snap BPM on, points should snap to beat positions horizontally

- [ ] **Step 8: Commit**

```bash
git add composer/src/engine.js composer/src/main.js
git commit -m "feat(automation): add/move/delete envelope points with drag and keyboard support"
```

---

### Task 6: Audio Playback Integration

**Files:**
- Modify: `composer/src/engine.js:312-357` (play function)

- [ ] **Step 1: Update gain scheduling in play()**

In `play()`, replace the static gain setup (lines 327-329):

```js
    const trackGain = audioCtx.createGain();
    trackGain.gain.value = track.volume;
    trackGain.connect(masterGain);
```

with:

```js
    const trackGain = audioCtx.createGain();
    const autoPoints = track.automation.points;
    if (autoPoints.length > 0) {
      const startValue = getAutomationValueAtTime(autoPoints, startFrom);
      trackGain.gain.setValueAtTime(startValue, audioCtx.currentTime);
      for (const point of autoPoints) {
        if (point.time > startFrom) {
          const when = audioCtx.currentTime + (point.time - startFrom);
          trackGain.gain.linearRampToValueAtTime(point.value, when);
        }
      }
    } else {
      trackGain.gain.setValueAtTime(track.volume, audioCtx.currentTime);
    }
    trackGain.connect(masterGain);
```

- [ ] **Step 2: Manual test**

Build and verify:
1. Add a track with a clip
2. Expand automation and add points: e.g. start at 100%, ramp down to 0% at 5s
3. Press Play — audio should fade out
4. Add a fade-in: 0% at 0s, 100% at 3s — audio should fade in
5. Seek to middle of a ramp and play — should start at correct interpolated volume

- [ ] **Step 3: Commit**

```bash
git add composer/src/engine.js
git commit -m "feat(automation): schedule gain automation via Web Audio API AudioParam"
```

---

### Task 7: Build and Final Verification

**Files:**
- None (build/test only)

- [ ] **Step 1: Build production frontend**

```bash
cd composer && npm run build
```

Verify no build errors.

- [ ] **Step 2: Verify minimap compatibility**

Check `composer/src/minimap.js` — it reads track data via `getTracks()` and renders proportionally. It does NOT use `TRACK_HEIGHT` from engine.js. Verify it still renders correctly with expanded tracks — it should show all tracks at equal proportional height regardless of automation expansion. No code changes expected.

- [ ] **Step 3: Full verification**

Open `http://localhost:8000` and verify:
1. Tracks render correctly — no visual glitches
2. Automation toggle appears on each track header
3. Expanding one track pushes tracks below it down correctly
4. Adding/moving/deleting points works smoothly
5. Envelope renders with fill, line, and points
6. Hover shows percentage tooltip
7. Selected point has white ring outline
8. Playback applies volume automation
9. Seeking mid-ramp starts at correct volume
10. Save/load project preserves automation data
11. Page refresh (autosave) preserves automation data
12. Minimap still renders correctly
13. Clips still work: drag, drop, resize, duplicate, delete
14. All three modes (cursor/move/select) work correctly

- [ ] **Step 4: Commit build and final changes**

```bash
git add composer/src/engine.js composer/src/main.js
git commit -m "feat: volume automation — expandable lane with envelope points and gain scheduling"
```
