# startup-operations-dashboard
Enterprise-grade startup operations dashboard - SaaS platform

## Blockcraft

A Minecraft-style voxel game for the browser, built with one rule: **make no
mistake**. Every failure path is handled — the game degrades gracefully
instead of crashing.

### Play

Open `index.html` in a browser (or serve the folder, e.g.
`python3 -m http.server`, and visit `http://localhost:8000`). No build step,
no network needed — three.js is vendored in `libs/`.

### Controls

| Input | Action |
| --- | --- |
| `W` `A` `S` `D` / arrows | Move |
| Mouse | Look (pointer lock; falls back to drag-look if blocked) |
| Left click | Break block |
| Right click | Place block |
| `1`–`5` / mouse wheel | Select block type |
| `Space` | Jump |
| `R` | Respawn |
| `Esc` | Pause (auto-saves) |

### "Make no mistake" — error handling by design

- **Fail-safe crash trap**: any uncaught error or unhandled rejection stops
  the game, saves the world, and shows a readable error overlay — never a
  frozen black screen. The trap is installed before any game code loads, so
  even a missing `three.min.js` ends in a clear message.
- **WebGL detection**: no WebGL support produces an explanation, not an
  exception; context loss/restore is handled with an autosave.
- **Pointer lock fallback**: if the browser blocks pointer lock (or lacks
  it), the game switches to drag-to-look mode instead of dying.
- **Validated saves**: world saves are versioned JSON in `localStorage`.
  Corrupt JSON, bad keys, unknown block types, or out-of-bounds coordinates
  are skipped entry-by-entry and reported — a bad save can never brick the
  world. `localStorage` itself may throw (private mode, quota); every access
  is wrapped.
- **Physics that can't tunnel**: frame delta is clamped and movement is
  substepped so a lag spike or tab switch can never drop the player through
  the floor. Positions are NaN-guarded with automatic recovery.
- **Bedrock floor + void respawn**: the world's bottom layer is unbreakable
  (saves that claim to delete it are ignored), and falling below the world
  respawns the player instead of falling forever.
- **Bounded everything**: raycasts have hard iteration caps, render
  instancing has capacity limits with a warning instead of overflow, placing
  a block inside yourself is refused, and stale key state is cleared on
  pause/blur so the player never walks on their own.
- **Autosave**: every 20 seconds, plus on pause, tab-hide, page unload, and
  even on the way down during a fatal error.

### Testing

Smoke and gameplay tests run headlessly with Playwright and the game's
`window.__blockcraft` debug handle: boot, corrupt-save resilience, walking,
jumping, block place/break, digging to bedrock, pause/save, and save/load
round trips.
