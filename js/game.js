'use strict';
/*
 * Blockcraft — a small Minecraft-style voxel game built around one rule:
 * make no mistake. Every external input (storage, pointer lock, WebGL,
 * saved data, frame timing) is treated as hostile until validated, and
 * every failure path degrades gracefully instead of crashing.
 */
(function () {
  // ---------------------------------------------------------------- config
  var WORLD_SIZE = 64;        // blocks along x and z
  var WORLD_HEIGHT = 40;      // blocks along y
  var SEED = 1337;
  var REACH = 6;              // block interaction distance
  var GRAVITY = -24;
  var JUMP_SPEED = 8.2;
  var WALK_SPEED = 5.2;
  var TERMINAL_VELOCITY = -50;
  var MAX_FRAME_DT = 0.1;     // clamp long frames (tab switches, GC pauses);
                              // substepping below keeps physics safe anyway
  var MAX_STEP_MOVE = 0.4;    // physics substep so fast falls can't tunnel
  var VOID_Y = -30;           // falling past this respawns the player
  var PLAYER_RADIUS = 0.3;
  var PLAYER_HEIGHT = 1.8;
  var EYE_HEIGHT = 1.62;
  var INSTANCE_CAPACITY = 16384; // per block type; placement refused beyond it
  var SAVE_KEY = 'blockcraft-world-v1';
  var AUTOSAVE_MS = 20000;

  var BLOCK_AIR = 0;
  var BLOCK_TYPES = {
    1: { name: 'Grass',   color: 0x5daa3c, placeable: true },
    2: { name: 'Dirt',    color: 0x8b5a2b, placeable: true },
    3: { name: 'Stone',   color: 0x8a8a8a, placeable: true },
    4: { name: 'Wood',    color: 0x7a5230, placeable: true },
    5: { name: 'Leaves',  color: 0x2e8b2e, placeable: true },
    6: { name: 'Bedrock', color: 0x3a3a42, placeable: false }
  };
  var HOTBAR = [1, 2, 3, 4, 5];

  // ---------------------------------------------------------------- state
  var blocks = new Map();   // "x,y,z" -> type
  var edits = {};           // player changes vs. generated terrain (saved)
  var scene, camera, renderer, typeMeshes = {}, highlight;
  var playing = false, dragLook = false, fatal = false;
  var yaw = 0, pitch = 0;
  var pos = { x: 0, y: 0, z: 0 };
  var vel = { x: 0, y: 0, z: 0 };
  var onGround = false;
  var keys = new Set();
  var selectedSlot = 0;
  var worldDirty = false;   // save pending
  var meshesDirty = false;
  var lastFrame = 0;
  var frameCount = 0;
  var toastTimer = null;

  var canvas = document.getElementById('game-canvas');
  var startOverlay = document.getElementById('start-overlay');
  var startHint = document.getElementById('start-hint');
  var crosshair = document.getElementById('crosshair');
  var hotbarEl = document.getElementById('hotbar');
  var toastEl = document.getElementById('toast');

  // ---------------------------------------------------------------- utils
  function key(x, y, z) { return x + ',' + y + ',' + z; }

  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function toast(message) {
    toastEl.textContent = message;
    toastEl.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.remove('show'); }, 2200);
  }

  // localStorage can throw (privacy mode, quota, disabled); never let it
  // take the game down.
  function storageGet(k) {
    try { return window.localStorage.getItem(k); } catch (e) { return null; }
  }
  function storageSet(k, v) {
    try { window.localStorage.setItem(k, v); return true; } catch (e) { return false; }
  }

  // ---------------------------------------------------------------- world
  function inBounds(x, y, z) {
    return x >= 0 && x < WORLD_SIZE && z >= 0 && z < WORLD_SIZE && y >= 0 && y < WORLD_HEIGHT;
  }

  function getBlock(x, y, z) {
    if (!inBounds(x, y, z)) return BLOCK_AIR;
    return blocks.get(key(x, y, z)) || BLOCK_AIR;
  }

  function isSolid(x, y, z) { return getBlock(x, y, z) !== BLOCK_AIR; }

  function terrainHeight(x, z) {
    var h = 9
      + 4 * Math.sin(x * 0.18 + SEED * 0.001)
      + 4 * Math.cos(z * 0.15)
      + 2 * Math.sin((x + z) * 0.07)
      + 1.5 * Math.cos((x - z) * 0.11);
    h = Math.round(h);
    if (h < 2) h = 2;
    if (h > WORLD_HEIGHT - 10) h = WORLD_HEIGHT - 10;
    return h;
  }

  function generateTerrain() {
    blocks.clear();
    for (var x = 0; x < WORLD_SIZE; x++) {
      for (var z = 0; z < WORLD_SIZE; z++) {
        var h = terrainHeight(x, z);
        blocks.set(key(x, 0, z), 6); // bedrock: an unbreakable floor
        for (var y = 1; y <= h; y++) {
          var type = y === h ? 1 : (y >= h - 2 ? 2 : 3);
          blocks.set(key(x, y, z), type);
        }
      }
    }
    plantTrees();
  }

  function plantTrees() {
    var rng = mulberry32(SEED);
    for (var i = 0; i < 36; i++) {
      var tx = 3 + Math.floor(rng() * (WORLD_SIZE - 6));
      var tz = 3 + Math.floor(rng() * (WORLD_SIZE - 6));
      var base = terrainHeight(tx, tz);
      var trunkTop = base + 4;
      if (trunkTop + 2 >= WORLD_HEIGHT) continue;
      for (var y = base + 1; y <= trunkTop; y++) blocks.set(key(tx, y, tz), 4);
      for (var lx = tx - 1; lx <= tx + 1; lx++) {
        for (var lz = tz - 1; lz <= tz + 1; lz++) {
          for (var ly = trunkTop; ly <= trunkTop + 1; ly++) {
            if (inBounds(lx, ly, lz) && !(lx === tx && lz === tz && ly === trunkTop)) {
              blocks.set(key(lx, ly, lz), 5);
            }
          }
        }
      }
      blocks.set(key(tx, trunkTop + 2, tz), 5);
    }
  }

  // Edits are applied on top of freshly generated terrain, so a corrupt
  // save can never leave the world half-built: bad entries are skipped
  // one by one and reported, not fatal.
  function applyEdits(rawEdits) {
    var applied = 0, skipped = 0;
    var keyPattern = /^-?\d+,-?\d+,-?\d+$/;
    for (var k in rawEdits) {
      if (!Object.prototype.hasOwnProperty.call(rawEdits, k)) continue;
      var type = rawEdits[k];
      if (!keyPattern.test(k) || typeof type !== 'number' || !isFinite(type)) { skipped++; continue; }
      var parts = k.split(',');
      var x = parseInt(parts[0], 10), y = parseInt(parts[1], 10), z = parseInt(parts[2], 10);
      if (!inBounds(x, y, z) || y === 0) { skipped++; continue; } // never let a save delete bedrock
      if (type !== BLOCK_AIR && !BLOCK_TYPES[type]) { skipped++; continue; }
      if (type === BLOCK_AIR) blocks.delete(key(x, y, z));
      else blocks.set(key(x, y, z), type);
      edits[k] = type;
      applied++;
    }
    if (skipped > 0) toast('Ignored ' + skipped + ' corrupt saved block(s)');
    return applied;
  }

  function setBlock(x, y, z, type) {
    if (!inBounds(x, y, z)) { toast('Out of world bounds'); return false; }
    if (getBlock(x, y, z) === 6) { toast('Bedrock is unbreakable'); return false; }
    if (type === BLOCK_AIR) blocks.delete(key(x, y, z));
    else blocks.set(key(x, y, z), type);
    edits[key(x, y, z)] = type;
    worldDirty = true;
    meshesDirty = true;
    return true;
  }

  // ------------------------------------------------------------- save/load
  function saveWorld() {
    var payload = {
      version: 1,
      edits: edits,
      player: { x: pos.x, y: pos.y, z: pos.z, yaw: yaw, pitch: pitch }
    };
    var json;
    try { json = JSON.stringify(payload); } catch (e) { return false; }
    var ok = storageSet(SAVE_KEY, json);
    if (ok) worldDirty = false;
    return ok;
  }

  function loadWorld() {
    var raw = storageGet(SAVE_KEY);
    if (!raw) return;
    var data;
    try { data = JSON.parse(raw); } catch (e) {
      toast('Saved world was corrupt — starting fresh');
      return;
    }
    if (!data || data.version !== 1 || typeof data.edits !== 'object' || data.edits === null) {
      toast('Saved world had an unknown format — starting fresh');
      return;
    }
    var applied = applyEdits(data.edits);
    var p = data.player;
    if (p && [p.x, p.y, p.z, p.yaw, p.pitch].every(Number.isFinite) &&
        p.x >= 0 && p.x <= WORLD_SIZE && p.z >= 0 && p.z <= WORLD_SIZE &&
        p.y > 0 && p.y < WORLD_HEIGHT) {
      pos.x = p.x; pos.y = p.y; pos.z = p.z;
      yaw = p.yaw; pitch = Math.max(-1.55, Math.min(1.55, p.pitch));
      if (collides(pos.x, pos.y, pos.z)) respawn(); // saved spot became solid
    }
    if (applied > 0) toast('Loaded world (' + applied + ' saved changes)');
  }

  // ---------------------------------------------------------------- meshes
  function buildMeshes() {
    var geometry = new THREE.BoxGeometry(1, 1, 1);
    for (var t in BLOCK_TYPES) {
      var material = new THREE.MeshLambertMaterial({ color: BLOCK_TYPES[t].color });
      var mesh = new THREE.InstancedMesh(geometry, material, INSTANCE_CAPACITY);
      mesh.count = 0;
      scene.add(mesh);
      typeMeshes[t] = mesh;
    }

    var edges = new THREE.EdgesGeometry(new THREE.BoxGeometry(1.002, 1.002, 1.002));
    highlight = new THREE.LineSegments(edges, new THREE.LineBasicMaterial({ color: 0x111111 }));
    highlight.visible = false;
    scene.add(highlight);
  }

  function isExposed(x, y, z) {
    // Below the world counts as solid so bedrock undersides aren't drawn;
    // every other out-of-bounds neighbor counts as air so edges render.
    if (y > 0 && !isSolid(x, y - 1, z)) return true;
    if (!isSolid(x, y + 1, z)) return true;
    return !isSolid(x - 1, y, z) || !isSolid(x + 1, y, z) ||
           !isSolid(x, y, z - 1) || !isSolid(x, y, z + 1);
  }

  var _matrix = null;
  function rebuildInstances() {
    if (!_matrix) _matrix = new THREE.Matrix4();
    var counts = {};
    var t;
    for (t in typeMeshes) counts[t] = 0;
    var overflowed = false;
    blocks.forEach(function (type, k) {
      var mesh = typeMeshes[type];
      if (!mesh) return; // unknown type in memory: skip rather than crash
      var parts = k.split(',');
      var x = +parts[0], y = +parts[1], z = +parts[2];
      if (!isExposed(x, y, z)) return;
      if (counts[type] >= INSTANCE_CAPACITY) { overflowed = true; return; }
      _matrix.makeTranslation(x + 0.5, y + 0.5, z + 0.5);
      mesh.setMatrixAt(counts[type]++, _matrix);
    });
    for (t in typeMeshes) {
      typeMeshes[t].count = counts[t];
      typeMeshes[t].instanceMatrix.needsUpdate = true;
    }
    if (overflowed) toast('Render limit reached for a block type');
    meshesDirty = false;
  }

  // --------------------------------------------------------------- physics
  function collides(px, py, pz) {
    var minX = Math.floor(px - PLAYER_RADIUS), maxX = Math.floor(px + PLAYER_RADIUS);
    var minY = Math.floor(py), maxY = Math.floor(py + PLAYER_HEIGHT);
    var minZ = Math.floor(pz - PLAYER_RADIUS), maxZ = Math.floor(pz + PLAYER_RADIUS);
    for (var x = minX; x <= maxX; x++) {
      for (var y = minY; y <= maxY; y++) {
        for (var z = minZ; z <= maxZ; z++) {
          if (isSolid(x, y, z)) return true;
        }
      }
    }
    return false;
  }

  function respawn() {
    var sx = Math.floor(WORLD_SIZE / 2), sz = Math.floor(WORLD_SIZE / 2);
    var sy = terrainHeight(sx, sz) + 1;
    // Walk upward until the spawn cell is actually free (a tree or player
    // build could occupy it).
    var guard = WORLD_HEIGHT;
    while (guard-- > 0 && collides(sx + 0.5, sy, sz + 0.5)) sy++;
    pos.x = sx + 0.5; pos.y = sy + 0.01; pos.z = sz + 0.5;
    vel.x = 0; vel.y = 0; vel.z = 0;
  }

  function stepPhysics(dt) {
    // Intent from keys, projected on the yaw plane.
    var forward = (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0) - (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0);
    var strafe = (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) - (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0);
    var sin = Math.sin(yaw), cos = Math.cos(yaw);
    var wishX = (-sin * forward + cos * strafe);
    var wishZ = (-cos * forward - sin * strafe);
    var len = Math.hypot(wishX, wishZ);
    if (len > 1) { wishX /= len; wishZ /= len; }
    vel.x = wishX * WALK_SPEED;
    vel.z = wishZ * WALK_SPEED;

    vel.y += GRAVITY * dt;
    if (vel.y < TERMINAL_VELOCITY) vel.y = TERMINAL_VELOCITY;
    if ((keys.has('Space')) && onGround) { vel.y = JUMP_SPEED; onGround = false; }

    // Substep so no axis ever moves more than MAX_STEP_MOVE per collision
    // check — a long frame can't tunnel the player through a floor.
    var maxSpeed = Math.max(Math.abs(vel.x), Math.abs(vel.y), Math.abs(vel.z));
    var steps = Math.max(1, Math.ceil((maxSpeed * dt) / MAX_STEP_MOVE));
    if (steps > 40) steps = 40;
    var sdt = dt / steps;

    for (var i = 0; i < steps; i++) {
      var old;

      old = pos.x;
      pos.x += vel.x * sdt;
      if (collides(pos.x, pos.y, pos.z)) { pos.x = old; vel.x = 0; }

      old = pos.z;
      pos.z += vel.z * sdt;
      if (collides(pos.x, pos.y, pos.z)) { pos.z = old; vel.z = 0; }

      old = pos.y;
      pos.y += vel.y * sdt;
      if (collides(pos.x, pos.y, pos.z)) {
        if (vel.y < 0) {
          // Landing: snap feet to the top of the block we hit.
          pos.y = Math.floor(pos.y) + 1 + 1e-4;
          if (collides(pos.x, pos.y, pos.z)) pos.y = old;
          onGround = true;
        } else {
          pos.y = old; // head bump
        }
        vel.y = 0;
      } else if (vel.y < -0.01 || vel.y > 0.01) {
        onGround = false;
      }
    }

    if (pos.y < VOID_Y) {
      respawn();
      toast('You fell out of the world — respawned');
    }

    // NaN guard: if anything ever poisons the position, recover instead of
    // rendering a black void forever.
    if (!isFinite(pos.x) || !isFinite(pos.y) || !isFinite(pos.z)) {
      respawn();
      toast('Recovered from an invalid position');
    }
  }

  // -------------------------------------------------------------- raycast
  // Amanatides & Woo voxel traversal: exact cell-by-cell ray walk.
  function raycastVoxel(ox, oy, oz, dx, dy, dz, maxDist) {
    var cx = Math.floor(ox), cy = Math.floor(oy), cz = Math.floor(oz);
    if (isSolid(cx, cy, cz)) return null; // camera inside a block: no target

    var stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0;
    var stepY = dy > 0 ? 1 : dy < 0 ? -1 : 0;
    var stepZ = dz > 0 ? 1 : dz < 0 ? -1 : 0;
    var tDeltaX = stepX !== 0 ? Math.abs(1 / dx) : Infinity;
    var tDeltaY = stepY !== 0 ? Math.abs(1 / dy) : Infinity;
    var tDeltaZ = stepZ !== 0 ? Math.abs(1 / dz) : Infinity;
    var tMaxX = stepX > 0 ? (cx + 1 - ox) * tDeltaX : stepX < 0 ? (ox - cx) * tDeltaX : Infinity;
    var tMaxY = stepY > 0 ? (cy + 1 - oy) * tDeltaY : stepY < 0 ? (oy - cy) * tDeltaY : Infinity;
    var tMaxZ = stepZ > 0 ? (cz + 1 - oz) * tDeltaZ : stepZ < 0 ? (oz - cz) * tDeltaZ : Infinity;

    var nx = 0, ny = 0, nz = 0;
    var guard = 3 * (REACH + 2); // hard cap: the loop can never spin forever
    while (guard-- > 0) {
      var t;
      if (tMaxX < tMaxY && tMaxX < tMaxZ) {
        cx += stepX; t = tMaxX; tMaxX += tDeltaX; nx = -stepX; ny = 0; nz = 0;
      } else if (tMaxY < tMaxZ) {
        cy += stepY; t = tMaxY; tMaxY += tDeltaY; nx = 0; ny = -stepY; nz = 0;
      } else {
        cz += stepZ; t = tMaxZ; tMaxZ += tDeltaZ; nx = 0; ny = 0; nz = -stepZ;
      }
      if (t > maxDist) return null;
      if (isSolid(cx, cy, cz)) return { x: cx, y: cy, z: cz, nx: nx, ny: ny, nz: nz };
    }
    return null;
  }

  function currentTarget() {
    var dir = new THREE.Vector3();
    camera.getWorldDirection(dir);
    return raycastVoxel(camera.position.x, camera.position.y, camera.position.z,
                        dir.x, dir.y, dir.z, REACH);
  }

  function blockIntersectsPlayer(x, y, z) {
    return x + 1 > pos.x - PLAYER_RADIUS && x < pos.x + PLAYER_RADIUS &&
           z + 1 > pos.z - PLAYER_RADIUS && z < pos.z + PLAYER_RADIUS &&
           y + 1 > pos.y && y < pos.y + PLAYER_HEIGHT;
  }

  function breakBlock() {
    var hit = currentTarget();
    if (!hit) return;
    setBlock(hit.x, hit.y, hit.z, BLOCK_AIR);
  }

  function placeBlock() {
    var hit = currentTarget();
    if (!hit) return;
    var px = hit.x + hit.nx, py = hit.y + hit.ny, pz = hit.z + hit.nz;
    if (!inBounds(px, py, pz)) { toast('Out of world bounds'); return; }
    if (isSolid(px, py, pz)) return;
    if (blockIntersectsPlayer(px, py, pz)) { toast("Can't place a block inside yourself"); return; }
    setBlock(px, py, pz, HOTBAR[selectedSlot]);
  }

  // ---------------------------------------------------------------- input
  function selectSlot(index) {
    selectedSlot = ((index % HOTBAR.length) + HOTBAR.length) % HOTBAR.length;
    var slots = hotbarEl.children;
    for (var i = 0; i < slots.length; i++) {
      slots[i].classList.toggle('selected', i === selectedSlot);
    }
  }

  function buildHotbar() {
    hotbarEl.innerHTML = '';
    for (var i = 0; i < HOTBAR.length; i++) {
      var slot = document.createElement('div');
      slot.className = 'slot';
      slot.style.background = '#' + BLOCK_TYPES[HOTBAR[i]].color.toString(16).padStart(6, '0');
      var label = document.createElement('span');
      label.textContent = String(i + 1);
      slot.appendChild(label);
      hotbarEl.appendChild(slot);
    }
    selectSlot(0);
  }

  function enableDragLook(reason) {
    if (dragLook) return;
    dragLook = true;
    playing = true;
    startOverlay.classList.add('hidden');
    crosshair.classList.remove('hidden');
    hotbarEl.classList.remove('hidden');
    toast(reason + ' — drag with the mouse to look around');
  }

  function requestLock() {
    if (fatal) return;
    if (!canvas.requestPointerLock) {
      enableDragLook('Pointer lock is not supported here');
      return;
    }
    try {
      // Some browsers return a promise that rejects (e.g. user gesture
      // expired, iframe policy); a rejection must not hit the fatal trap.
      var result = canvas.requestPointerLock();
      if (result && typeof result.catch === 'function') {
        result.catch(function () { enableDragLook('Pointer lock was blocked'); });
      }
    } catch (e) {
      enableDragLook('Pointer lock was blocked');
    }
  }

  function isLocked() { return document.pointerLockElement === canvas; }

  function setupInput() {
    startOverlay.addEventListener('click', requestLock);
    canvas.addEventListener('click', function () {
      if (!playing && !dragLook) requestLock();
    });

    document.addEventListener('pointerlockchange', function () {
      if (isLocked()) {
        playing = true;
        startOverlay.classList.add('hidden');
        crosshair.classList.remove('hidden');
        hotbarEl.classList.remove('hidden');
      } else if (!dragLook) {
        playing = false;
        keys.clear(); // don't keep walking while paused
        if (!fatal) {
          startHint.textContent = 'Paused — click anywhere to resume';
          startOverlay.classList.remove('hidden');
        }
        if (worldDirty) saveWorld();
      }
    });
    document.addEventListener('pointerlockerror', function () {
      enableDragLook('Pointer lock was blocked by the browser');
    });

    document.addEventListener('mousemove', function (ev) {
      if (fatal) return;
      var lookActive = isLocked() || (dragLook && dragging);
      if (!lookActive) return;
      // Some browsers emit one wild movementX spike on lock; clamp it.
      var mx = Math.max(-60, Math.min(60, ev.movementX || 0));
      var my = Math.max(-60, Math.min(60, ev.movementY || 0));
      yaw -= mx * 0.0025;
      pitch -= my * 0.0025;
      pitch = Math.max(-1.55, Math.min(1.55, pitch));
    });

    var dragging = false, dragMoved = 0;
    canvas.addEventListener('mousedown', function (ev) {
      if (!playing || fatal) return;
      if (isLocked()) {
        if (ev.button === 0) breakBlock();
        else if (ev.button === 2) placeBlock();
      } else if (dragLook) {
        if (ev.button === 0) { dragging = true; dragMoved = 0; }
        else if (ev.button === 2) placeBlock();
      }
    });
    document.addEventListener('mousemove', function (ev) {
      if (dragging) dragMoved += Math.abs(ev.movementX || 0) + Math.abs(ev.movementY || 0);
    });
    document.addEventListener('mouseup', function (ev) {
      if (dragging && ev.button === 0) {
        dragging = false;
        if (dragMoved < 4) breakBlock(); // a click, not a look-drag
      }
    });
    canvas.addEventListener('contextmenu', function (ev) { ev.preventDefault(); });

    document.addEventListener('keydown', function (ev) {
      if (fatal) return;
      if (ev.code.indexOf('Digit') === 0) {
        var n = parseInt(ev.code.slice(5), 10);
        if (n >= 1 && n <= HOTBAR.length) selectSlot(n - 1);
        return;
      }
      if (ev.code === 'KeyR' && playing) { respawn(); toast('Respawned'); return; }
      if (ev.code === 'Space') ev.preventDefault();
      keys.add(ev.code);
    });
    document.addEventListener('keyup', function (ev) { keys.delete(ev.code); });

    canvas.addEventListener('wheel', function (ev) {
      if (!playing) return;
      ev.preventDefault();
      selectSlot(selectedSlot + (ev.deltaY > 0 ? 1 : -1));
    }, { passive: false });

    window.addEventListener('blur', function () { keys.clear(); });
  }

  // ---------------------------------------------------------------- frame
  function frame(now) {
    if (fatal) return; // stop the loop after a fatal error
    requestAnimationFrame(frame);
    frameCount++;

    var dt = (now - lastFrame) / 1000;
    lastFrame = now;
    if (!isFinite(dt) || dt < 0) dt = 0;
    if (dt > MAX_FRAME_DT) dt = MAX_FRAME_DT;

    if (playing) stepPhysics(dt);

    if (meshesDirty) rebuildInstances();

    camera.position.set(pos.x, pos.y + EYE_HEIGHT, pos.z);
    camera.rotation.set(0, 0, 0);
    camera.rotateY(yaw);
    camera.rotateX(pitch);

    var hit = playing ? currentTarget() : null;
    if (hit) {
      highlight.visible = true;
      highlight.position.set(hit.x + 0.5, hit.y + 0.5, hit.z + 0.5);
    } else {
      highlight.visible = false;
    }

    renderer.render(scene, camera);
  }

  // ----------------------------------------------------------------- init
  function init() {
    if (typeof THREE === 'undefined') {
      window.showFatalError('three.js failed to load (libs/three.min.js missing?)');
      return;
    }

    try {
      renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: true });
    } catch (e) {
      window.showFatalError('WebGL is not available in this browser.\n' + e.message);
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(window.innerWidth, window.innerHeight);

    canvas.addEventListener('webglcontextlost', function (ev) {
      ev.preventDefault();
      if (worldDirty) saveWorld();
      toast('Graphics context lost — waiting for the browser to restore it');
    });
    canvas.addEventListener('webglcontextrestored', function () {
      meshesDirty = true;
      toast('Graphics restored');
    });

    scene = new THREE.Scene();
    scene.background = new THREE.Color(0x87ceeb);
    scene.fog = new THREE.Fog(0x87ceeb, 30, 90);

    camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.1, 300);

    scene.add(new THREE.AmbientLight(0xffffff, 0.65));
    var sun = new THREE.DirectionalLight(0xfff4d6, 0.6);
    sun.position.set(40, 80, 25);
    scene.add(sun);

    buildMeshes();
    generateTerrain();
    respawn();
    loadWorld();
    meshesDirty = true;
    buildHotbar();
    setupInput();

    window.addEventListener('resize', function () {
      camera.aspect = window.innerWidth / window.innerHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(window.innerWidth, window.innerHeight);
    });

    setInterval(function () { if (worldDirty) saveWorld(); }, AUTOSAVE_MS);
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden' && worldDirty) saveWorld();
    });
    window.addEventListener('beforeunload', function () {
      if (worldDirty) saveWorld();
    });

    // The fatal trap saves the world on the way down, so a crash costs
    // no progress.
    window.__onFatalError = function () {
      fatal = true;
      if (worldDirty) saveWorld();
      if (document.exitPointerLock) { try { document.exitPointerLock(); } catch (e) { /* ignore */ } }
    };

    lastFrame = performance.now();
    requestAnimationFrame(frame);

    // Tiny debug/test handle (used by the automated smoke test and handy
    // from the browser console). Read-mostly; setLook validates its input.
    window.__blockcraft = {
      countBlocks: function () { return blocks.size; },
      getBlock: getBlock,
      getFrames: function () { return frameCount; },
      getPlayer: function () {
        return { x: pos.x, y: pos.y, z: pos.z, yaw: yaw, pitch: pitch, onGround: onGround, playing: playing };
      },
      setLook: function (newYaw, newPitch) {
        if (Number.isFinite(newYaw)) yaw = newYaw;
        if (Number.isFinite(newPitch)) pitch = Math.max(-1.55, Math.min(1.55, newPitch));
      }
    };
    window.__gameReady = true;
  }

  try {
    init();
  } catch (e) {
    window.showFatalError('Failed to start: ' + (e && e.stack ? e.stack : e));
  }
})();
