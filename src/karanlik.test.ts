import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

/**
 * Extracts and evaluates the exact inline <script> from /index.html inside a
 * lightweight Node VM sandbox so unit tests directly verify the live game code
 * with zero logic duplication.
 */
function loadKaranlikClasses() {
  const htmlPath = path.resolve(process.cwd(), 'index.html');
  const html = fs.readFileSync(htmlPath, 'utf8');
  const match = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(match, 'index.html must contain an inline <script> block');

  const listeners = new Map<string, Set<Function>>();
  const addListener = (target: string, type: string, fn: Function) => {
    const key = `${target}:${type}`;
    if (!listeners.has(key)) listeners.set(key, new Set());
    listeners.get(key)!.add(fn);
  };
  const removeListener = (target: string, type: string, fn: Function) => {
    listeners.get(`${target}:${type}`)?.delete(fn);
  };
  const dispatch = (target: string, type: string, event: Record<string, unknown> = {}) => {
    for (const fn of listeners.get(`${target}:${type}`) ?? []) {
      fn(event);
    }
  };

  const sandbox: Record<string, unknown> = {
    Math,
    Uint8Array,
    Int16Array,
    Set,
    Array,
    URLSearchParams,
    performance: { now: () => 0 },
    window: {
      __KARANLIK_TEST_MODE__: true,
      innerWidth: 1440,
      innerHeight: 900,
      devicePixelRatio: 1,
      location: { search: '' },
      addEventListener: (type: string, fn: Function) => addListener('window', type, fn),
      removeEventListener: (type: string, fn: Function) => removeListener('window', type, fn),
    },
    document: {
      hidden: false,
      body: { dataset: {} },
      activeElement: null,
      getElementById: () => null,
      addEventListener: (type: string, fn: Function) => addListener('document', type, fn),
      removeEventListener: (type: string, fn: Function) => removeListener('document', type, fn),
    },
    HTMLElement: class {},
  };

  const context = vm.createContext(sandbox);
  const exportsSnippet = `
    ${match[1]}
    globalThis.__EXPORTS__ = { CONFIG, Input, Maze, Player, Lighting, Gezgin, AvKopegi, Golge, Game };
  `;
  vm.runInContext(exportsSnippet, context);

  const exported = sandbox.__EXPORTS__ as {
    CONFIG: any;
    Input: any;
    Maze: any;
    Player: any;
    Lighting: any;
    Gezgin: any;
    AvKopegi: any;
    Golge: any;
    Game: any;
  };

  return {
    CONFIG: exported.CONFIG,
    Input: exported.Input,
    Maze: exported.Maze,
    Player: exported.Player,
    Lighting: exported.Lighting,
    Gezgin: exported.Gezgin,
    AvKopegi: exported.AvKopegi,
    Golge: exported.Golge,
    Game: exported.Game,
    dispatch,
  };
}

/** Deterministic PRNG (Mulberry32) so maze tests are 100% reproducible */
function createSeededRng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('CONFIG exposes required tunable constants with sane defaults', () => {
  const { CONFIG } = loadKaranlikClasses();
  assert.equal(CONFIG.baseMazeSize, 11);
  assert.equal(CONFIG.maxMazeSize, 31);
  assert.equal(CONFIG.maxKeys, 5);
  assert.equal(CONFIG.keyHintDelay, 60);
  assert.ok(CONFIG.cellSize > 0);
  assert.ok(CONFIG.playerSpeed > 0);
  assert.ok(CONFIG.sprintMultiplier > 1);
  assert.ok(CONFIG.playerRadius < CONFIG.cellSize * 0.5);
  assert.ok(CONFIG.maxDeltaTime <= 0.05);
  // Step 2 lighting constants
  assert.ok(CONFIG.beamAngle >= 45 && CONFIG.beamAngle <= 90);
  assert.ok(CONFIG.beamRange > CONFIG.ambientRadius);
  assert.ok(CONFIG.ambientRadius > CONFIG.playerRadius);
  assert.ok(CONFIG.lightColor && CONFIG.lightColor.r > 200 && CONFIG.lightColor.g > 180);
});

test('Maze.generate creates a valid, fully connected 15x15 maze with solid borders and loops', () => {
  const { Maze } = loadKaranlikClasses();
  const maze = new Maze(64).generate(15, createSeededRng(42));

  assert.equal(maze.size, 15);
  assert.equal(maze.grid.length, 15);

  // Outer perimeter must be 100% solid walls
  for (let i = 0; i < maze.size; i++) {
    assert.equal(maze.isWall(i, 0), true, `top border (${i},0) must be wall`);
    assert.equal(maze.isWall(i, maze.size - 1), true, `bottom border must be wall`);
    assert.equal(maze.isWall(0, i), true, `left border must be wall`);
    assert.equal(maze.isWall(maze.size - 1, i), true, `right border must be wall`);
  }

  // Start cell must be open and initialFacingAngle must point to an open corridor
  assert.equal(maze.isWall(maze.startCell.col, maze.startCell.row), false);
  const lookCol = maze.startCell.col + Math.round(Math.cos(maze.initialFacingAngle));
  const lookRow = maze.startCell.row + Math.round(Math.sin(maze.initialFacingAngle));
  assert.equal(maze.isWall(lookCol, lookRow), false, 'initial facing direction must point into open corridor');

  // BFS reachability check: every floor cell must be reachable from startCell
  const visited = new Set<string>();
  const queue = [maze.startCell];
  visited.add(`${maze.startCell.col},${maze.startCell.row}`);
  let totalEdges = 0;

  while (queue.length > 0) {
    const { col, row } = queue.shift()!;
    const neighbors = [
      { col: col + 1, row },
      { col: col - 1, row },
      { col, row: row + 1 },
      { col, row: row - 1 },
    ];
    for (const n of neighbors) {
      if (!maze.isWall(n.col, n.row)) {
        totalEdges++;
        const key = `${n.col},${n.row}`;
        if (!visited.has(key)) {
          visited.add(key);
          queue.push(n);
        }
      }
    }
  }

  let totalFloorCells = 0;
  for (let r = 0; r < maze.size; r++) {
    for (let c = 0; c < maze.size; c++) {
      if (!maze.isWall(c, r)) totalFloorCells++;
    }
  }

  assert.equal(visited.size, totalFloorCells, 'all floor cells must be connected');

  // Undirected edge count > (V - 1) proves loops exist!
  const undirectedEdges = totalEdges / 2;
  assert.ok(
    undirectedEdges > totalFloorCells - 1,
    `expected loops (edges ${undirectedEdges} > tree ${totalFloorCells - 1})`
  );
});

test('Maze.generate scales cleanly with size parameter and normalizes even sizes to odd', () => {
  const { Maze } = loadKaranlikClasses();
  const mEven = new Maze(64).generate(14, createSeededRng(7));
  assert.equal(mEven.size, 15);

  const mLarge = new Maze(64).generate(25, createSeededRng(9));
  assert.equal(mLarge.size, 25);
  assert.equal(mLarge.grid.length, 25);
});

test('Player movement normalizes diagonals, applies sprint multiplier, and decelerates via friction', () => {
  const { CONFIG, Input, Maze, Player, dispatch } = loadKaranlikClasses();
  const fakeCanvas = {
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1440, height: 900 }),
  };
  const input = new Input(fakeCanvas);

  // Open 5x5 test room (interior 3x3 open) so walls don't interfere
  const maze = new Maze(64);
  maze.size = 5;
  maze.grid = [
    new Uint8Array([1, 1, 1, 1, 1]),
    new Uint8Array([1, 0, 0, 0, 1]),
    new Uint8Array([1, 0, 0, 0, 1]),
    new Uint8Array([1, 0, 0, 0, 1]),
    new Uint8Array([1, 1, 1, 1, 1]),
  ];

  const player = new Player(160, 160, 0);
  const camera = { x: 160, y: 160 };

  // Diagonal input (W + D) must normalize speed to CONFIG.playerSpeed
  dispatch('window', 'keydown', { code: 'KeyW', preventDefault() {} });
  dispatch('window', 'keydown', { code: 'KeyD', preventDefault() {} });
  for (let i = 0; i < 30; i++) {
    player.update(1 / 60, input, maze, camera, 1440, 900);
    // Keep centered so walls don't interfere
    player.x = 160;
    player.y = 160;
  }
  const diagWalkSpeed = Math.hypot(player.vx, player.vy);
  assert.ok(
    Math.abs(diagWalkSpeed - CONFIG.playerSpeed) < 1,
    `diagonal walk speed (${diagWalkSpeed}) should match playerSpeed (${CONFIG.playerSpeed})`
  );

  // Holding Shift increases top speed by sprintMultiplier
  dispatch('window', 'keydown', { code: 'ShiftLeft', preventDefault() {} });
  for (let i = 0; i < 30; i++) {
    player.update(1 / 60, input, maze, camera, 1440, 900);
    player.x = 160;
    player.y = 160;
  }
  const sprintSpeed = Math.hypot(player.vx, player.vy);
  const expectedSprint = CONFIG.playerSpeed * CONFIG.sprintMultiplier;
  assert.ok(
    Math.abs(sprintSpeed - expectedSprint) < 1,
    `sprint speed (${sprintSpeed}) should match ${expectedSprint}`
  );
  assert.equal(player.isSprinting, true);

  // Window blur clears held keys and friction brings velocity to zero
  dispatch('window', 'blur');
  const clearedMove = input.getMoveVector();
  assert.equal(clearedMove.x, 0);
  assert.equal(clearedMove.y, 0);
  for (let i = 0; i < 60; i++) {
    player.update(1 / 60, input, maze, camera, 1440, 900);
  }
  assert.equal(player.vx, 0);
  assert.equal(player.vy, 0);
});

test('Player slides smoothly across multi-tile flat wall seams and rolls around convex corners', () => {
  const { CONFIG, Input, Maze, Player, dispatch } = loadKaranlikClasses();
  const fakeCanvas = {
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1440, height: 900 }),
  };
  const input = new Input(fakeCanvas);

  // Case A: Sliding horizontally across the seam between wall (1,1) and wall (2,1)
  const flatMaze = new Maze(64);
  flatMaze.size = 5;
  flatMaze.grid = [
    new Uint8Array([1, 1, 1, 1, 1]),
    new Uint8Array([1, 1, 1, 1, 1]),
    new Uint8Array([1, 0, 0, 0, 1]),
    new Uint8Array([1, 0, 0, 0, 1]),
    new Uint8Array([1, 1, 1, 1, 1]),
  ];

  const player = new Player(96, 128 + CONFIG.playerRadius + 1, 0);
  const camera = { x: player.x, y: player.y };
  dispatch('window', 'keydown', { code: 'KeyW', preventDefault() {} });
  dispatch('window', 'keydown', { code: 'KeyD', preventDefault() {} });

  for (let i = 0; i < 30; i++) {
    player.update(1 / 60, input, flatMaze, camera, 1440, 900);
  }

  // Must slide cleanly across the x=128 tile seam without snagging or penetrating y<128+r
  assert.ok(player.x > 140, `player should slide cleanly across wall seam (x=${player.x})`);
  assert.ok(
    player.y >= 128 + CONFIG.playerRadius - 0.05,
    `player must stay outside top wall (y=${player.y})`
  );

  // Case B: Approaching an exposed convex corner (128, 128) of wall (2,1) diagonally
  const cornerMaze = new Maze(64);
  cornerMaze.size = 5;
  cornerMaze.grid = [
    new Uint8Array([1, 1, 1, 1, 1]),
    new Uint8Array([1, 0, 1, 0, 1]),
    new Uint8Array([1, 0, 0, 0, 1]),
    new Uint8Array([1, 0, 0, 0, 1]),
    new Uint8Array([1, 1, 1, 1, 1]),
  ];

  player.reset(128 - 4, 128 + CONFIG.playerRadius + 2, 0);
  for (let i = 0; i < 20; i++) {
    player.update(1 / 60, input, cornerMaze, camera, 1440, 900);
  }
  // Must smoothly roll past the corner without getting stuck or entering wall (2,1)
  assert.ok(player.x > 140, `player should roll smoothly past convex corner (x=${player.x})`);
  const closestX = Math.max(128, Math.min(player.x, 192));
  const closestY = Math.max(64, Math.min(player.y, 128));
  const distToCornerWall = Math.hypot(player.x - closestX, player.y - closestY);
  assert.ok(
    distToCornerWall >= CONFIG.playerRadius - 0.05,
    `player must not penetrate wall tile (dist=${distToCornerWall}, r=${CONFIG.playerRadius})`
  );
});

test('Player aims accurately toward mouse cursor world position', () => {
  const { Input, Maze, Player, dispatch } = loadKaranlikClasses();
  const fakeCanvas = {
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 800 }),
  };
  const input = new Input(fakeCanvas);
  const maze = new Maze(64).generate(15, createSeededRng(1));
  const spawn = maze.cellToWorldCenter(1, 1);
  const player = new Player(spawn.x, spawn.y, 0);
  const camera = { x: spawn.x, y: spawn.y };

  // Move mouse strictly below screen center (500, 600) => angle should be +PI/2
  dispatch('window', 'mousemove', { clientX: 500, clientY: 600 });
  player.update(1 / 60, input, maze, camera, 1000, 800);
  assert.ok(Math.abs(player.angle - Math.PI * 0.5) < 1e-4, `expected +PI/2, got ${player.angle}`);

  // Move mouse strictly left of screen center (200, 400) => angle should be PI
  dispatch('window', 'mousemove', { clientX: 200, clientY: 400 });
  player.update(1 / 60, input, maze, camera, 1000, 800);
  assert.ok(Math.abs(Math.abs(player.angle) - Math.PI) < 1e-4, `expected PI, got ${player.angle}`);
});

test('Input fires onKeyAction synchronously once per fresh keypress and ignores repeats', () => {
  const { Input, dispatch } = loadKaranlikClasses();
  const fakeCanvas = {
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 800 }),
  };
  const fired: string[] = [];
  const input = new Input(fakeCanvas, (code: string) => fired.push(code));

  dispatch('window', 'keydown', { code: 'Escape', repeat: false, preventDefault() {} });
  dispatch('window', 'keydown', { code: 'Escape', repeat: true, preventDefault() {} });
  assert.deepEqual(fired, ['Escape']);

  dispatch('window', 'keyup', { code: 'Escape' });
  dispatch('window', 'keydown', { code: 'KeyR', repeat: false, preventDefault() {} });
  assert.deepEqual(fired, ['Escape', 'KeyR']);
  input.destroy();
});

test('Lighting smoothly lags rotation toward cursor angle and wraps shortest arc across +/-PI', () => {
  const { Lighting } = loadKaranlikClasses();
  const lighting = new Lighting();

  // Rotate from 0 toward PI/2 in one 16ms frame: should move partway (slight lag), not snap
  lighting.snapAngle(0);
  lighting.update(1 / 60, Math.PI * 0.5);
  assert.ok(lighting.beamAngle > 0.05 && lighting.beamAngle < Math.PI * 0.45, `expected lagged turn, got ${lighting.beamAngle}`);

  // Shortest-arc wrap across -PI/+PI boundary: from +3.0 rad toward -3.0 rad should cross +PI/-PI
  lighting.snapAngle(3.0);
  lighting.update(1 / 60, -3.0);
  assert.ok(lighting.beamAngle > 3.0 || lighting.beamAngle < -3.0, `expected shortest arc wrap across +/-PI, got ${lighting.beamAngle}`);
});

test('Lighting visibility polygon blocks rays strictly at walls, casts sharp corner shadows, and caps rays', () => {
  const { CONFIG, Maze, Lighting } = loadKaranlikClasses();
  const lighting = new Lighting();

  // Custom 7x7 test chamber with a single interior pillar wall at (3, 3)
  const cs = 64;
  const maze = new Maze(cs);
  maze.size = 7;
  maze.grid = [
    new Uint8Array([1, 1, 1, 1, 1, 1, 1]),
    new Uint8Array([1, 0, 0, 0, 0, 0, 1]),
    new Uint8Array([1, 0, 0, 0, 0, 0, 1]),
    new Uint8Array([1, 0, 0, 1, 0, 0, 1]),
    new Uint8Array([1, 0, 0, 0, 0, 0, 1]),
    new Uint8Array([1, 0, 0, 0, 0, 0, 1]),
    new Uint8Array([1, 1, 1, 1, 1, 1, 1]),
  ];

  // Player sits directly to the left of pillar (3,3) = [192..256] x [192..256]
  const ox = 160;
  const oy = 224;
  const polygon = lighting.computeVisibilityPolygon(maze, ox, oy, 0);

  assert.ok(polygon.length >= 12, 'visibility polygon should have vertices');
  assert.ok(polygon.length <= CONFIG.maxRays, `ray count (${polygon.length}) must respect CONFIG.maxRays (${CONFIG.maxRays})`);

  // Angles must be strictly sorted ascending in [-PI, PI)
  for (let i = 1; i < polygon.length; i++) {
    assert.ok(polygon[i].angle > polygon[i - 1].angle, 'visibility polygon vertices must be sorted by angle');
  }

  // Light must NOT pass through pillar (3,3): any ray aimed within pillar vertical span must stop at x <= 192.05
  const pillarRays = polygon.filter((v: any) => Math.abs(v.angle) < 0.6);
  assert.ok(pillarRays.length > 0, 'expected rays hitting the pillar');
  for (const v of pillarRays) {
    assert.ok(v.x <= 192.05, `ray leaked through wall pillar at (${v.x}, ${v.y}) angle=${v.angle}`);
  }

  // Sharp corner shadow check: rays just past top corner (192, 192) must extend well past x=256 into open room behind pillar
  const pastCornerRays = polygon.filter((v: any) => v.angle < -0.78 && v.angle > -0.95 && v.x > 256);
  assert.ok(pastCornerRays.length > 0, 'rays grazing past the wall corner should extend into the corridor behind it');
});

test('Lighting.extractLocalSegments only includes nearby walls and merges collinear faces', () => {
  const { Maze, Lighting } = loadKaranlikClasses();
  const lighting = new Lighting();
  const maze = new Maze(64).generate(21, createSeededRng(101));

  // Extract segments with a small range around (1,1) vs full maze
  const localSegs = lighting.extractLocalSegments(maze, 96, 96, 120);
  const farSegs = localSegs.filter((s: any) => s.isWall && (s.x1 > 400 || s.y1 > 400));
  assert.equal(farSegs.length, 0, 'distant wall segments outside local range should be culled');

  // Top outer wall border segments exposed to open cells should carry inward normal (0, -1) or (0, +1)
  const wallSegs = localSegs.filter((s: any) => s.isWall);
  assert.ok(wallSegs.length > 0, 'should extract local exposed wall segments');
  for (const seg of wallSegs) {
    assert.equal(Math.abs(seg.inX) + Math.abs(seg.inY), 1, 'each wall segment must have a unit cardinal inward normal');
  }
});

test('Lighting battery drains only when on, shrinks/dims when low, and disables beam at 0%', () => {
  const { CONFIG, Lighting } = loadKaranlikClasses();
  const lighting = new Lighting();

  assert.equal(lighting.battery, CONFIG.batteryMax);
  assert.equal(lighting.flashlightOn, true);

  // Drains while active and flashlight is on
  lighting.update(1.0, 0, 0, 0, true);
  assert.ok(
    Math.abs(lighting.battery - (CONFIG.batteryMax - CONFIG.batteryDrainRate)) < 0.01,
    `expected battery drain of ${CONFIG.batteryDrainRate}, got ${lighting.battery}`
  );

  // Toggle off: beam inactive and zero battery drain
  const afterToggle = lighting.toggleFlashlight();
  assert.equal(afterToggle, false);
  const batBeforeOff = lighting.battery;
  lighting.update(2.0, 0, 0, 0, true);
  assert.equal(lighting.battery, batBeforeOff, 'battery must not drain when flashlight is off');
  assert.equal(lighting.getBeamState().active, false, 'beam must be inactive when toggled off');

  // Turn back on at low battery: rangeScale and brightness must drop below full
  lighting.toggleFlashlight();
  lighting.battery = CONFIG.batteryLowThreshold * 0.25;
  lighting.update(0.05, 0, 0, 0, false);
  const lowBeam = lighting.getBeamState();
  assert.equal(lowBeam.active, true);
  assert.ok(lowBeam.rangeScale < 0.85, `expected shrunk beam at low battery, got ${lowBeam.rangeScale}`);
  assert.ok(lowBeam.brightness < 0.85, `expected dimmer beam at low battery, got ${lowBeam.brightness}`);

  // At 0% battery, beam shuts off completely leaving only ambient circle
  lighting.battery = 0;
  assert.equal(lighting.getBeamState().active, false, 'beam must disable at 0% battery');
});

test('Input right mouse button triggers MouseRight toggle action', () => {
  const { Input, dispatch } = loadKaranlikClasses();
  const fakeCanvas = {
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 800 }),
  };
  const fired: string[] = [];
  const input = new Input(fakeCanvas, (code: string) => fired.push(code));

  dispatch('window', 'mousedown', { button: 2, preventDefault() {} });
  dispatch('window', 'mousedown', { button: 0, preventDefault() {} });
  assert.deepEqual(fired, ['MouseRight']);
  input.destroy();
});

test('Player sprint drains stamina, locks sprint on exhaustion, and regenerates when walking/idle', () => {
  const { CONFIG, Input, Maze, Player, dispatch } = loadKaranlikClasses();
  const fakeCanvas = {
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1440, height: 900 }),
  };
  const input = new Input(fakeCanvas);

  const maze = new Maze(76);
  maze.size = 5;
  maze.grid = [
    new Uint8Array([1, 1, 1, 1, 1]),
    new Uint8Array([1, 0, 0, 0, 1]),
    new Uint8Array([1, 0, 0, 0, 1]),
    new Uint8Array([1, 0, 0, 0, 1]),
    new Uint8Array([1, 1, 1, 1, 1]),
  ];

  const player = new Player(190, 190, 0);
  const camera = { x: 190, y: 190 };

  // Sprint until exhausted
  dispatch('window', 'keydown', { code: 'KeyD', preventDefault() {} });
  dispatch('window', 'keydown', { code: 'ShiftLeft', preventDefault() {} });
  for (let i = 0; i < 300; i++) {
    player.update(1 / 60, input, maze, camera, 1440, 900);
    player.x = 190;
    player.y = 190;
    if (player.staminaExhausted) break;
  }
  assert.equal(player.staminaExhausted, true, 'sprinting continuously should exhaust stamina');
  assert.equal(player.isSprinting, false, 'sprinting must stop when exhausted');

  // Release Shift and stand still: stamina regenerates and clears exhaustion once threshold reached
  dispatch('window', 'keyup', { code: 'ShiftLeft' });
  dispatch('window', 'keyup', { code: 'KeyD' });
  for (let i = 0; i < 120; i++) {
    player.update(1 / 60, input, maze, camera, 1440, 900);
  }
  assert.equal(player.staminaExhausted, false, 'stamina exhaustion should clear after recovery');
  assert.ok(player.stamina >= CONFIG.staminaRecoveryThreshold);
  input.destroy();
});

test('Level scaling grows maze up to 31x31 and caps keys at 5', () => {
  const { Game } = loadKaranlikClasses();
  assert.equal(Game.getMazeSizeForLevel(1), 11);
  assert.equal(Game.getMazeSizeForLevel(2), 13);
  assert.equal(Game.getMazeSizeForLevel(11), 31);
  assert.equal(Game.getMazeSizeForLevel(20), 31);

  assert.equal(Game.getKeyCountForLevel(1), 1);
  assert.equal(Game.getKeyCountForLevel(3), 3);
  assert.equal(Game.getKeyCountForLevel(5), 5);
  assert.equal(Game.getKeyCountForLevel(9), 5);
});

test('Maze.placeLevelGoals places reachable exit far from start plus non-overlapping keys and batteries', () => {
  const { Maze } = loadKaranlikClasses();
  const rng = createSeededRng(2026);
  const maze = new Maze(76).generate(15, rng);
  const goals = maze.placeLevelGoals(3, rng);

  assert.equal(goals.keys.length, 3, 'level 3 should place 3 keys');
  assert.ok(goals.batteries.length >= 2, 'should scatter battery pickups');
  assert.equal(goals.exitDoor.open, false, 'exit door must start locked');

  const dists = maze.computeDistancesFrom(maze.startCell.col, maze.startCell.row);
  const exitDist = dists[goals.exitDoor.row * maze.size + goals.exitDoor.col];
  assert.ok(exitDist >= 6, `exit door must be far from start (bfsDist=${exitDist})`);

  // All goals must be on open, non-overlapping floor cells distinct from start
  const coords = new Set<string>([`${maze.startCell.col},${maze.startCell.row}`]);
  const allGoals = [goals.exitDoor, ...goals.keys, ...goals.batteries];
  for (const item of allGoals) {
    assert.equal(maze.isWall(item.col, item.row), false, 'goal must sit on walkable floor');
    const key = `${item.col},${item.row}`;
    assert.equal(coords.has(key), false, `duplicate goal cell at ${key}`);
    coords.add(key);
  }
});

test('Lighting.isPointLit respects flashlight cone, wall occlusion, and ambient circle', () => {
  const { Maze, Lighting } = loadKaranlikClasses();
  const lighting = new Lighting();
  const cs = 76;
  const maze = new Maze(cs);
  maze.size = 7;
  maze.grid = [
    new Uint8Array([1, 1, 1, 1, 1, 1, 1]),
    new Uint8Array([1, 0, 0, 0, 0, 0, 1]),
    new Uint8Array([1, 0, 0, 0, 0, 0, 1]),
    new Uint8Array([1, 0, 0, 1, 0, 0, 1]),
    new Uint8Array([1, 0, 0, 0, 0, 0, 1]),
    new Uint8Array([1, 0, 0, 0, 0, 0, 1]),
    new Uint8Array([1, 1, 1, 1, 1, 1, 1]),
  ];

  const ox = 1.5 * cs;
  const oy = 3.5 * cs;
  lighting.snapAngle(0); // Facing right (+X)
  lighting.computeVisibilityPolygon(maze, ox, oy, 0);

  // Unoccluded point right in front of player inside beam -> lit
  assert.equal(lighting.isPointLit(2.5 * cs, 3.5 * cs, maze, ox, oy), true);
  // Point directly behind the pillar wall at (3,3) -> occluded, NOT lit
  assert.equal(lighting.isPointLit(4.5 * cs, 3.5 * cs, maze, ox, oy), false);
  // Point far behind player outside ambient circle -> NOT lit
  assert.equal(lighting.isPointLit(1.5 * cs, 1.5 * cs, maze, ox, oy), false);
  // Turning flashlight off hides beam items outside ambient circle
  lighting.toggleFlashlight();
  assert.equal(lighting.isPointLit(2.8 * cs, 3.5 * cs, maze, ox, oy), false);
});

test('Lighting.updateExplored remembers lit corridor and wall tiles and addBattery clamps to max', () => {
  const { CONFIG, Maze, Lighting } = loadKaranlikClasses();
  const lighting = new Lighting();
  const maze = new Maze(76).generate(11, createSeededRng(77));
  const spawn = maze.cellToWorldCenter(maze.startCell.col, maze.startCell.row);

  lighting.snapAngle(maze.initialFacingAngle);
  const poly = lighting.computeVisibilityPolygon(maze, spawn.x, spawn.y, maze.initialFacingAngle);
  lighting.updateExplored(maze, spawn.x, spawn.y, poly);

  assert.equal(maze.isExplored(maze.startCell.col, maze.startCell.row), true, 'spawn cell must be explored');

  let exploredCount = 0;
  for (let r = 0; r < maze.size; r++) {
    for (let c = 0; c < maze.size; c++) {
      if (maze.isExplored(c, r)) exploredCount++;
    }
  }
  assert.ok(exploredCount >= 4, `beam should mark multiple lit cells as explored (got ${exploredCount})`);

  // Battery pickup restoration clamps cleanly at batteryMax
  lighting.battery = 80;
  const restored = lighting.addBattery(CONFIG.batteryPickupAmount);
  assert.equal(lighting.battery, CONFIG.batteryMax);
  assert.equal(restored, 20);
});

test('Player health starts at 3 hearts, grants brief invincibility on hit, and reaches 0 cleanly', () => {
  const { CONFIG, Input, Maze, Player } = loadKaranlikClasses();
  const fakeCanvas = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 800 }) };
  const input = new Input(fakeCanvas);
  const maze = new Maze(76).generate(11, createSeededRng(12));
  const spawn = maze.cellToWorldCenter(maze.startCell.col, maze.startCell.row);
  const player = new Player(spawn.x, spawn.y, 0);

  assert.equal(player.hearts, 3);
  assert.equal(player.takeDamage(spawn.x - 10, spawn.y), true);
  assert.equal(player.hearts, 2);
  assert.ok(player.invincibilityTimer > 0);
  assert.ok(player.vx > 0, 'knockback should push player away from attacker');

  // Immediate follow-up hit during invincibility must be ignored
  assert.equal(player.takeDamage(spawn.x - 10, spawn.y), false);
  assert.equal(player.hearts, 2);

  // Advance past invincibility duration
  const camera = { x: player.x, y: player.y };
  for (let i = 0; i < Math.ceil((CONFIG.invincibilityDuration + 0.1) * 60); i++) {
    player.update(1 / 60, input, maze, camera, 1000, 800);
  }
  assert.equal(player.invincibilityTimer, 0);
  assert.equal(player.takeDamage(player.x - 10, player.y), true);
  assert.equal(player.hearts, 1);

  player.invincibilityTimer = 0;
  assert.equal(player.takeDamage(player.x - 10, player.y), true);
  assert.equal(player.hearts, 0);
  input.destroy();
});

test('Gezgin notices player farther with flashlight on, chases, searches last known spot, and returns to wander', () => {
  const { CONFIG, Maze, Player, Lighting, Gezgin } = loadKaranlikClasses();
  const cs = 76;
  const maze = new Maze(cs);
  maze.size = 9;
  // Straight open hallway along row 4 from col 1..7, with a side alcove at (6, 2..3) behind wall (5, 3)
  maze.grid = [
    new Uint8Array([1, 1, 1, 1, 1, 1, 1, 1, 1]),
    new Uint8Array([1, 1, 1, 1, 1, 1, 1, 1, 1]),
    new Uint8Array([1, 1, 1, 1, 1, 1, 0, 1, 1]),
    new Uint8Array([1, 1, 1, 1, 1, 1, 0, 1, 1]),
    new Uint8Array([1, 0, 0, 0, 0, 0, 0, 0, 1]),
    new Uint8Array([1, 1, 1, 1, 1, 1, 1, 1, 1]),
    new Uint8Array([1, 1, 1, 1, 1, 1, 1, 1, 1]),
    new Uint8Array([1, 1, 1, 1, 1, 1, 1, 1, 1]),
    new Uint8Array([1, 1, 1, 1, 1, 1, 1, 1, 1]),
  ];

  const lighting = new Lighting();
  const player = new Player(1.5 * cs, 4.5 * cs, 0);
  // Place Gezgin ~260px down the corridor (beyond light-off range 150, within light-on range 360)
  const gezgin = new Gezgin(4.9 * cs, 4.5 * cs, 1);

  // Flashlight OFF: should NOT spot player at ~260px
  lighting.flashlightOn = false;
  assert.equal(gezgin.canSeePlayer(player, maze, lighting), false);

  // Flashlight ON: SHOULD spot player and enter chase state
  lighting.flashlightOn = true;
  assert.equal(gezgin.canSeePlayer(player, maze, lighting), true);
  gezgin.update(0.05, player, maze, lighting);
  assert.equal(gezgin.state, 'chase');

  // Move player out of sight into alcove behind wall corner (6,2) & turn off flashlight
  lighting.flashlightOn = false;
  player.x = 6.5 * cs;
  player.y = 2.5 * cs;
  assert.equal(maze.hasLineOfSight(gezgin.x, gezgin.y, player.x, player.y), false);

  // Tick past loseSightGrace -> transitions to 'search'
  for (let i = 0; i < 40; i++) {
    gezgin.update(0.05, player, maze, lighting);
  }
  assert.equal(gezgin.state, 'search', `expected Gezgin to search last known spot, got ${gezgin.state}`);

  // Keep updating until it reaches last known spot and finishes searching -> returns to 'wander'
  for (let i = 0; i < 240; i++) {
    gezgin.update(0.05, player, maze, lighting);
    if (gezgin.state === 'wander') break;
  }
  assert.equal(gezgin.state, 'wander', 'Gezgin should return to wander after searching last known spot');
  assert.ok(CONFIG.gezginDetectLightOn > CONFIG.gezginDetectLightOff);
});

test('Monster count keeps Level 1 easy (1 monster far from start) and scales up in later levels', () => {
  const { CONFIG, Maze, Game } = loadKaranlikClasses();
  assert.equal(Game.getMonsterCountForLevel(1), 1);
  assert.ok(Game.getMonsterCountForLevel(2) > 1);
  assert.ok(Game.getMonsterCountForLevel(5) > Game.getMonsterCountForLevel(2));
  assert.equal(Game.getMonsterCountForLevel(20), CONFIG.maxMonsters);

  const rng = createSeededRng(333);
  const maze = new Maze(76).generate(11, rng);
  const spawns = maze.findMonsterSpawns(1, 1, rng);
  assert.equal(spawns.length, 1);
  const dists = maze.computeDistancesFrom(maze.startCell.col, maze.startCell.row);
  const spawnDist = dists[spawns[0].row * maze.size + spawns[0].col];
  assert.ok(spawnDist >= 5, `Level 1 Gezgin must spawn safely far from start (bfsDist=${spawnDist})`);
});

test('AvKopegi investigates nearby noise, ignores distant noise, and chases on sight', () => {
  const { CONFIG, Maze, Player, Lighting, AvKopegi } = loadKaranlikClasses();
  const cs = 76;
  const maze = new Maze(cs);
  maze.size = 9;
  // Open hallway on row 4 (col 1..7) plus hidden side room at (2, 2) connected via (2, 3)
  maze.grid = [
    new Uint8Array([1, 1, 1, 1, 1, 1, 1, 1, 1]),
    new Uint8Array([1, 1, 1, 1, 1, 1, 1, 1, 1]),
    new Uint8Array([1, 1, 0, 1, 1, 1, 1, 1, 1]),
    new Uint8Array([1, 1, 0, 1, 1, 1, 1, 1, 1]),
    new Uint8Array([1, 0, 0, 0, 0, 0, 0, 0, 1]),
    new Uint8Array([1, 1, 1, 1, 1, 1, 1, 1, 1]),
    new Uint8Array([1, 1, 1, 1, 1, 1, 1, 1, 1]),
    new Uint8Array([1, 1, 1, 1, 1, 1, 1, 1, 1]),
    new Uint8Array([1, 1, 1, 1, 1, 1, 1, 1, 1]),
  ];

  const lighting = new Lighting();
  lighting.flashlightOn = false;
  const player = new Player(2.5 * cs, 2.5 * cs, 0); // Hidden out of sight in side alcove
  const hound = new AvKopegi(6.5 * cs, 4.5 * cs, 1);

  // Noise out of radius must be ignored
  assert.equal(hound.onNoise(player.x, player.y, 120, maze), false);
  assert.equal(hound.state, 'wander');

  // Noise within sprint/pickup hearing radius triggers 'investigate' and moves hound toward origin
  const startDist = Math.hypot(hound.x - player.x, hound.y - player.y);
  assert.equal(hound.onNoise(player.x, player.y, CONFIG.noiseSprintRadius, maze), true);
  assert.equal(hound.state, 'investigate');
  for (let i = 0; i < 25; i++) {
    hound.update(0.05, player, maze, lighting);
  }
  const afterDist = Math.hypot(hound.x - player.x, hound.y - player.y);
  assert.ok(afterDist < startDist - 40, `Av Köpeği should run toward noise source (${startDist} -> ${afterDist})`);

  // Stepping into direct line-of-sight with flashlight on switches Av Köpeği into 'chase'
  lighting.flashlightOn = true;
  player.x = hound.x - cs * 1.8;
  player.y = 4.5 * cs;
  hound.update(0.05, player, maze, lighting);
  assert.equal(hound.state, 'chase');
});

test('Golge freezes completely when flashlight shines on it and stalks fast in the dark', () => {
  const { Maze, Player, Lighting, Golge } = loadKaranlikClasses();
  const cs = 76;
  const maze = new Maze(cs);
  maze.size = 7;
  maze.grid = [
    new Uint8Array([1, 1, 1, 1, 1, 1, 1]),
    new Uint8Array([1, 1, 1, 1, 1, 1, 1]),
    new Uint8Array([1, 1, 1, 1, 1, 1, 1]),
    new Uint8Array([1, 0, 0, 0, 0, 0, 1]),
    new Uint8Array([1, 1, 1, 1, 1, 1, 1]),
    new Uint8Array([1, 1, 1, 1, 1, 1, 1]),
    new Uint8Array([1, 1, 1, 1, 1, 1, 1]),
  ];

  const lighting = new Lighting();
  const player = new Player(1.5 * cs, 3.5 * cs, 0);
  const golge = new Golge(4.5 * cs, 3.5 * cs, 1);

  // Aim flashlight directly at Gölge (angle 0 -> +X)
  lighting.flashlightOn = true;
  lighting.snapAngle(0);
  const frozenX = golge.x;
  const frozenY = golge.y;
  for (let i = 0; i < 20; i++) {
    golge.update(0.05, player, maze, lighting);
  }
  assert.equal(golge.frozen, true, 'Gölge must freeze when illuminated by flashlight beam');
  assert.equal(golge.state, 'frozen');
  assert.equal(golge.x, frozenX, 'Frozen Gölge must not move horizontally');
  assert.equal(golge.y, frozenY, 'Frozen Gölge must not move vertically');

  // Aim flashlight away (angle PI -> -X): Gölge unfreezes and rushes toward player
  lighting.snapAngle(Math.PI);
  for (let i = 0; i < 15; i++) {
    golge.update(0.05, player, maze, lighting);
  }
  assert.equal(golge.frozen, false, 'Gölge must unfreeze when out of flashlight beam');
  assert.equal(golge.state, 'stalk');
  assert.ok(golge.x < frozenX - 80, `Gölge should rush rapidly toward player in the dark (${frozenX} -> ${golge.x})`);
});

test('Monster roster introduces AvKopegi at L3, Golge at L5, and stays fairly capped', () => {
  const { CONFIG, Game } = loadKaranlikClasses();
  assert.deepEqual([...Game.getMonsterRosterForLevel(1)], ['gezgin']);
  assert.deepEqual([...Game.getMonsterRosterForLevel(2)], ['gezgin', 'gezgin']);
  assert.ok(Game.getMonsterRosterForLevel(3).includes('avkopegi'), 'Level 3 must introduce Av Köpeği');
  assert.equal(Game.getMonsterRosterForLevel(3).includes('golge'), false, 'Gölge should not appear before Level 5');
  assert.ok(Game.getMonsterRosterForLevel(5).includes('golge'), 'Level 5 must introduce Gölge');
  assert.ok(Game.getMonsterRosterForLevel(5).includes('avkopegi'), 'Level 5 should include Av Köpeği');
  assert.equal(Game.getMonsterRosterForLevel(12).length, CONFIG.maxMonsters);
});

test('Maze.placeLevelGoals builds closets flush against walls on free, reachable floor cells', () => {
  const { CONFIG, Maze } = loadKaranlikClasses();
  const rng = createSeededRng(77);
  const maze = new Maze(76).generate(21, rng);
  const goals = maze.placeLevelGoals(4, rng);
  const cs = maze.cellSize;

  assert.equal(goals.hidingSpots.length, 4, 'level 4 should build 2 + floor(4/2) = 4 closets');
  const taken = new Set<string>(
    [goals.exitDoor, ...goals.keys, ...goals.batteries, ...goals.noteSpots].map((g: any) => `${g.col},${g.row}`)
  );
  const dists = maze.computeDistancesFrom(maze.startCell.col, maze.startCell.row);

  for (const s of goals.hidingSpots) {
    assert.equal(maze.isWall(s.col, s.row), false, 'closet cell must be floor');
    assert.ok(dists[s.row * maze.size + s.col] > 0, 'closet must be reachable from start');
    assert.equal(maze.isWall(s.col + s.dirX, s.row + s.dirY), true, 'closet must back onto a solid wall');
    assert.equal(taken.has(`${s.col},${s.row}`), false, 'closet must not share a cell with another goal');
    // Hiding point stays inside its own floor cell; exit point is the cell center
    const hideCell = maze.worldToCell(s.x, s.y);
    assert.equal(hideCell.col, s.col);
    assert.equal(hideCell.row, s.row);
    assert.equal(s.exitX, (s.col + 0.5) * cs);
    assert.equal(s.exitY, (s.row + 0.5) * cs);
    assert.equal(s.occupied, false);
  }

  const late = new Maze(76).generate(31, createSeededRng(5)).placeLevelGoals(20, createSeededRng(6));
  assert.ok(late.hidingSpots.length <= CONFIG.hideMaxSpots, 'closet count must stay capped');
});

test('Player hidden in a closet stays still, holds breath, and steps out to the cell center', () => {
  const { CONFIG, Input, Player } = loadKaranlikClasses();
  const input = new Input();
  const player = new Player(100, 100, 0);
  const spot = { x: 140, y: 100, exitX: 114, exitY: 100, occupied: false };

  player.enterHiding(spot);
  assert.equal(player.hidden, true);
  assert.equal(player.x, 140);

  input.keysHeld.add('KeyD');
  input.keysHeld.add('ShiftLeft');
  const before = player.stamina;
  player.update(1, input, null, { x: 0, y: 0 }, 800, 600);
  assert.equal(player.x, 140, 'movement keys must not move a hidden player');
  assert.equal(player.isSprinting, false);
  assert.ok(
    Math.abs(before - player.stamina - CONFIG.hideStaminaDrain) < 1e-6,
    'stamina must drain at hideStaminaDrain while hiding'
  );

  const left = player.exitHiding();
  assert.equal(left, spot);
  assert.equal(player.hidden, false);
  assert.equal(player.x, 114);
  assert.equal(player.y, 100);
});

test('Gezgin and AvKopegi cannot see a hidden player; Golge loses them unless it witnessed the hiding', () => {
  const { Maze, Player, Lighting, Gezgin, AvKopegi, Golge } = loadKaranlikClasses();
  const cs = 76;
  const maze = new Maze(cs);
  maze.size = 7;
  maze.grid = [
    new Uint8Array([1, 1, 1, 1, 1, 1, 1]),
    new Uint8Array([1, 1, 1, 1, 1, 1, 1]),
    new Uint8Array([1, 1, 1, 1, 1, 1, 1]),
    new Uint8Array([1, 0, 0, 0, 0, 0, 1]),
    new Uint8Array([1, 1, 1, 1, 1, 1, 1]),
    new Uint8Array([1, 1, 1, 1, 1, 1, 1]),
    new Uint8Array([1, 1, 1, 1, 1, 1, 1]),
  ];
  const lighting = new Lighting();
  lighting.flashlightOn = false;
  const player = new Player(1.5 * cs, 3.5 * cs, 0);
  const gezgin = new Gezgin(2.3 * cs, 3.5 * cs, 1);
  const kopek = new AvKopegi(2.3 * cs, 3.5 * cs, 1);

  assert.equal(gezgin.canSeePlayer(player, maze, lighting), true, 'sanity: visible when not hidden');
  assert.equal(kopek.canSeePlayer(player, maze, lighting), true);
  player.hidden = true;
  assert.equal(gezgin.canSeePlayer(player, maze, lighting), false, 'Gezgin must not see a hidden player');
  assert.equal(kopek.canSeePlayer(player, maze, lighting), false, 'Av Köpeği must not see a hidden player');

  const golge = new Golge(4.5 * cs, 3.5 * cs, 1);
  const startX = golge.x;
  for (let i = 0; i < 20; i++) golge.update(0.05, player, maze, lighting);
  assert.ok(Math.abs(golge.x - startX) < 1, 'Gölge must stop hunting a hidden player it did not see hide');

  golge.knowsHidingSpot = true;
  for (let i = 0; i < 15; i++) golge.update(0.05, player, maze, lighting);
  assert.ok(golge.x < startX - 80, 'Gölge that witnessed the hiding keeps closing in');
});

/** Minimal stand-in for Game so closet logic runs without a DOM, canvas, or audio context */
function makeHidingHarness(Game: any, Player: any, monsters: any[], spot: any) {
  const events: string[] = [];
  const player = new Player(spot.exitX, spot.exitY, 0);
  const harness: any = {
    player,
    monsters,
    hidingSpots: [spot],
    nearbyHidingSpot: null,
    _hideCooldown: 0,
    _hideSniffTimer: 0,
    _flashlightBeforeHide: false,
    maze: { hasLineOfSight: () => true },
    lighting: { flashlightOn: true, battery: 80 },
    audio: {
      playClosetDoor: (opening: boolean) => events.push(opening ? 'open' : 'close'),
      playGasp: () => events.push('gasp'),
    },
    emitNoise: (_x: number, _y: number, r: number) => events.push(`noise:${r}`),
    _syncHUD: () => {},
    _applyMonsterHit: (m: any) => {
      events.push(`hit:${m.type}`);
      return false;
    },
  };
  for (const name of ['_enterHiding', '_exitHiding', '_updateHiding', '_updateHidingFor', '_hideState', '_anyoneHidden']) {
    harness[name] = Game.prototype[name].bind(harness);
  }
  return { harness, events };
}

test('Game closet flow: prompt, enter, witness drags player out, flashlight restored', () => {
  const { CONFIG, Game, Player } = loadKaranlikClasses();
  const spot = { x: 140, y: 100, exitX: 114, exitY: 100, occupied: false };
  const witness: any = {
    type: 'gezgin',
    x: 300,
    y: 100,
    frozen: false,
    attackCooldown: 0,
    knowsHidingSpot: false,
    lastKnownX: 0,
    lastKnownY: 0,
    canSeePlayer: (p: any) => !p.hidden,
  };
  const { harness, events } = makeHidingHarness(Game, Player, [witness], spot);

  harness._updateHiding(0.016);
  assert.equal(harness.nearbyHidingSpot, spot, 'free closet in reach must be offered');

  harness._enterHiding(spot);
  assert.equal(harness.player.hidden, true);
  assert.equal(spot.occupied, true);
  assert.equal(harness.lighting.flashlightOn, false, 'flashlight must switch off inside');
  assert.equal(witness.knowsHidingSpot, true, 'monster that saw the player must remember the closet');
  assert.equal(witness.lastKnownX, spot.x);
  assert.ok(events.includes(`noise:${CONFIG.hideCreakNoiseRadius}`), 'door creak must make noise');

  // Witness walks up to the door and tears it open
  witness.x = spot.x + CONFIG.hideDiscoverRange - 2;
  harness._updateHiding(0.016);
  assert.equal(harness.player.hidden, false, 'witness must drag the player out');
  assert.equal(spot.occupied, false);
  assert.ok(events.includes('hit:gezgin'));
  assert.equal(witness.knowsHidingSpot, false);
  assert.equal(harness.lighting.flashlightOn, true, 'flashlight state must be restored on exit');
  assert.equal(harness.nearbyHidingSpot, null);
  assert.ok(harness._hideCooldown > 0, 'brief re-enter cooldown after leaving');
});

test('Game closet flow: unseen monsters pass by, hounds sniff the player out, empty lungs force a gasp', () => {
  const { CONFIG, Game, Player } = loadKaranlikClasses();
  const spot = { x: 140, y: 100, exitX: 114, exitY: 100, occupied: false };
  const gezgin: any = { type: 'gezgin', x: 900, y: 100, frozen: false, attackCooldown: 0, canSeePlayer: () => false };
  const hound: any = { type: 'avkopegi', x: 900, y: 100, frozen: false, attackCooldown: 0, canSeePlayer: () => false };
  const { harness, events } = makeHidingHarness(Game, Player, [gezgin, hound], spot);

  harness._enterHiding(spot);
  assert.equal(gezgin.knowsHidingSpot, false);

  // Gezgin brushing right past the closet without having seen the hiding does nothing
  gezgin.x = spot.x + 5;
  for (let i = 0; i < 30; i++) harness._updateHiding(0.1);
  assert.equal(harness.player.hidden, true, 'unaware Gezgin must not find the player');
  gezgin.x = 900;

  // Hound lingering at the door sniffs the player out after hideSniffTime
  hound.x = spot.x + CONFIG.hideSniffRange - 4;
  harness._updateHiding(CONFIG.hideSniffTime * 0.5);
  assert.equal(harness.player.hidden, true, 'hound needs time to sniff');
  assert.ok(harness._hideSniffTimer > 0);
  harness._updateHiding(CONFIG.hideSniffTime * 0.6);
  assert.equal(harness.player.hidden, false, 'hound must sniff out the hidden player');
  assert.ok(events.includes('hit:avkopegi'));

  // Out of breath: burst out gasping with a loud noise
  hound.x = 900;
  harness._hideCooldown = 0;
  harness._enterHiding(spot);
  harness.player.stamina = 0;
  harness._updateHiding(0.016);
  assert.equal(harness.player.hidden, false);
  assert.ok(events.includes('gasp'));
  assert.ok(events.includes(`noise:${CONFIG.hideGaspNoiseRadius}`));
});

/** Same 9x9 test hallway as the Gezgin test: row 4 open (col 1..7) plus an alcove at (6, 2..3) */
function makeHallwayMaze(Maze: any, cs = 76) {
  const maze = new Maze(cs);
  maze.size = 9;
  maze.grid = [
    new Uint8Array([1, 1, 1, 1, 1, 1, 1, 1, 1]),
    new Uint8Array([1, 1, 1, 1, 1, 1, 1, 1, 1]),
    new Uint8Array([1, 1, 1, 1, 1, 1, 0, 1, 1]),
    new Uint8Array([1, 1, 1, 1, 1, 1, 0, 1, 1]),
    new Uint8Array([1, 0, 0, 0, 0, 0, 0, 0, 1]),
    new Uint8Array([1, 1, 1, 1, 1, 1, 1, 1, 1]),
    new Uint8Array([1, 1, 1, 1, 1, 1, 1, 1, 1]),
    new Uint8Array([1, 1, 1, 1, 1, 1, 1, 1, 1]),
    new Uint8Array([1, 1, 1, 1, 1, 1, 1, 1, 1]),
  ];
  return maze;
}

test('Gezgin walks over to search a shattered bottle within earshot', () => {
  const { CONFIG, Maze, Player, Lighting, Gezgin } = loadKaranlikClasses();
  const cs = 76;
  const maze = makeHallwayMaze(Maze, cs);
  const lighting = new Lighting();
  lighting.flashlightOn = false;
  const player = new Player(6.5 * cs, 2.5 * cs, 0); // tucked away in the alcove, out of sight
  const gezgin = new Gezgin(1.5 * cs, 4.5 * cs, 1);
  const bottleX = 5.5 * cs;
  const bottleY = 4.5 * cs;

  assert.equal(gezgin.onDistraction(bottleX, bottleY, 100, maze), false, 'too far away to hear it');
  assert.equal(gezgin.state, 'wander');

  gezgin.knowsHidingSpot = true;
  assert.equal(gezgin.onDistraction(bottleX, bottleY, CONFIG.bottleShatterRadius, maze), true);
  assert.equal(gezgin.state, 'search');
  assert.equal(gezgin.lastKnownX, bottleX);
  assert.equal(gezgin.knowsHidingSpot, false, 'a lured Gezgin forgets the closet it saw');

  const startDist = Math.hypot(gezgin.x - bottleX, gezgin.y - bottleY);
  for (let i = 0; i < 30; i++) gezgin.update(0.05, player, maze, lighting);
  const afterDist = Math.hypot(gezgin.x - bottleX, gezgin.y - bottleY);
  assert.ok(afterDist < startDist - 100, `Gezgin should head to the shards (${startDist} -> ${afterDist})`);

});

test('A chasing monster that still sees you only flinches at a bottle; one that lost you goes to the shards', () => {
  const { CONFIG, Maze, Player, Lighting, Gezgin, AvKopegi } = loadKaranlikClasses();
  const cs = 76;
  const maze = makeHallwayMaze(Maze, cs);
  const lighting = new Lighting();
  const player = new Player(1.5 * cs, 4.5 * cs, 0);
  const bottleX = 6.5 * cs;
  const bottleY = 3.5 * cs; // in the alcove, behind the chaser

  for (const make of [
    () => new Gezgin(3.5 * cs, 4.5 * cs, 1),
    () => new AvKopegi(3.5 * cs, 4.5 * cs, 1),
  ]) {
    // In sight: chase continues after a brief freeze facing the crash
    const m = make();
    m.update(0.05, player, maze, lighting);
    assert.equal(m.state, 'chase');
    assert.equal(m.seesPlayer, true);
    assert.equal(m.onDistraction(bottleX, bottleY, CONFIG.bottleShatterRadius, maze), true);
    assert.equal(m.state, 'chase', `${m.name} keeps hunting a player it can see`);
    assert.ok(m.distractTimer > 0);
    const frozenX = m.x;
    for (let t = 0; t < CONFIG.bottleStaggerDuration - 0.1; t += 0.05) m.update(0.05, player, maze, lighting);
    assert.ok(Math.abs(m.x - frozenX) < 12, `${m.name} stays put while startled`);
    const facing = Math.atan2(bottleY - m.y, bottleX - m.x);
    assert.ok(Math.abs(Math.atan2(Math.sin(m.angle - facing), Math.cos(m.angle - facing))) < 0.4, 'looks at the noise');
    for (let i = 0; i < 6; i++) m.update(0.05, player, maze, lighting);
    assert.equal(m.distractTimer, 0);
    assert.ok(m.x < frozenX - 5, `${m.name} resumes the chase afterwards`);

    // Out of sight (still in the chase grace period): abandons you for the shards
    const lost = make();
    lost.update(0.05, player, maze, lighting);
    lighting.flashlightOn = false;
    player.x = 6.5 * cs;
    player.y = 2.5 * cs;
    lost.update(0.05, player, maze, lighting);
    assert.equal(lost.seesPlayer, false);
    assert.equal(lost.state, 'chase', 'still inside lose-sight grace');
    assert.equal(lost.onDistraction(1.5 * cs, 4.5 * cs, CONFIG.bottleShatterRadius, maze), true);
    assert.notEqual(lost.state, 'chase', `${lost.name} drops the chase`);
    assert.equal(lost.distractTimer, 0);
    lighting.flashlightOn = true;
    player.x = 1.5 * cs;
    player.y = 4.5 * cs;
  }
});

test('A monster startled by a bottle cannot hit the player', () => {
  const { Game, Player } = loadKaranlikClasses();
  const player = new Player(100, 100, 0);
  let hits = 0;
  const startled: any = {
    type: 'gezgin', x: 104, y: 100, radius: 15, state: 'chase', attackCooldown: 0, distractTimer: 0.5,
    update() {},
  };
  const harness: any = {
    player,
    monsters: [startled],
    maze: {},
    lighting: { battery: 100 },
    audio: { playMonsterGrowl() {}, update() {} },
    _applyMonsterHit: () => (hits++, false),
    getPlayers: () => [player],
    _pickMonsterTarget: () => player,
    isCoop: () => false,
    _triggerGlitch() {},
    _wasMonsterVeryClose: true,
    _proximityGlitchCooldown: 1,
  };
  Game.prototype._updateMonsters.call(harness, 0.016);
  assert.equal(hits, 0);
  startled.distractTimer = 0;
  Game.prototype._updateMonsters.call(harness, 0.016);
  assert.equal(hits, 1);
});

function makeBottleHarness(Game: any, Player: any, Maze: any, monsters: any[]) {
  const events: string[] = [];
  const cs = 76;
  const maze = makeHallwayMaze(Maze, cs);
  const harness: any = {
    state: 'playing',
    player: new Player(1.5 * cs, 4.5 * cs, 0),
    maze,
    monsters,
    bottleCount: 2,
    thrownBottles: [],
    _bottleCooldown: 0,
    audio: {
      playBottleThrow: () => events.push('throw'),
      playBottleShatter: () => events.push('shatter'),
    },
    _syncHUD: () => {},
  };
  for (const name of [
    'throwBottle',
    '_updateThrownBottles',
    '_shatterBottle',
    'emitDistraction',
    '_spawnNoiseRipple',
  ]) {
    harness[name] = Game.prototype[name].bind(harness);
  }
  return { harness, events, cs };
}

test('Thrown bottle flies toward the cursor, stops at walls, shatters and lures Gezgin and Av Köpeği but not Gölge', () => {
  const { CONFIG, Game, Player, Maze } = loadKaranlikClasses();
  const calls: string[] = [];
  const gezgin: any = { type: 'gezgin', onDistraction: () => (calls.push('gezgin'), true) };
  const hound: any = { type: 'avkopegi', onNoise: (_x: number, _y: number, r: number) => (calls.push(`hound:${r}`), true) };
  const golge: any = { type: 'golge' };
  const { harness, events, cs } = makeBottleHarness(Game, Player, Maze, [gezgin, hound, golge]);

  // Aim straight down the hallway, far beyond max range: it lands after bottleThrowMaxDist
  assert.equal(harness.throwBottle(harness.player.x + 2000, harness.player.y), true);
  assert.equal(harness.bottleCount, 1);
  assert.ok(events.includes('throw'));
  assert.equal(harness.throwBottle(harness.player.x + 2000, harness.player.y), false, 'cooldown blocks a second throw');

  for (let i = 0; i < 60 && harness.thrownBottles.length > 0; i++) harness._updateThrownBottles(1 / 60);
  assert.equal(harness.thrownBottles.length, 0, 'bottle must land');
  assert.ok(events.includes('shatter'));
  assert.deepEqual(calls, ['gezgin', `hound:${CONFIG.bottleShatterRadius}`], 'Gölge has no ears for it');

  // Throwing into the wall right above the player shatters on the wall face, never inside it
  calls.length = 0;
  harness._bottleCooldown = 0;
  assert.equal(harness.throwBottle(harness.player.x, harness.player.y - 300), true);
  let landed: any = null;
  const origShatter = harness._shatterBottle;
  harness._shatterBottle = (x: number, y: number) => {
    landed = { x, y };
    return origShatter(x, y);
  };
  for (let i = 0; i < 60 && harness.thrownBottles.length > 0; i++) harness._updateThrownBottles(1 / 60);
  assert.ok(landed, 'bottle must shatter on the wall');
  const cell = harness.maze.worldToCell(landed.x, landed.y);
  assert.equal(harness.maze.isWall(cell.col, cell.row), false, 'shards must land on the floor side');
  assert.ok(landed.y > 4 * cs - 1 && landed.y <= 4.5 * cs, 'stopped at the wall face above the corridor');
  assert.equal(harness.bottleCount, 0);

  // Out of bottles, or hiding in a closet: nothing to throw
  harness._bottleCooldown = 0;
  assert.equal(harness.throwBottle(harness.player.x + 200, harness.player.y), false);
  harness.bottleCount = 1;
  harness.player.hidden = true;
  assert.equal(harness.throwBottle(harness.player.x + 200, harness.player.y), false);
});

test('Maze.placeLevelGoals leaves bottles on free floor cells, more of them in later levels', () => {
  const { CONFIG, Maze } = loadKaranlikClasses();
  const rng = createSeededRng(77);
  const maze = new Maze(76).generate(21, rng);
  const goals = maze.placeLevelGoals(6, rng);
  assert.equal(goals.bottles.length, Math.min(CONFIG.bottleMaxPickups, 3));

  const taken = new Set<string>([`${maze.startCell.col},${maze.startCell.row}`]);
  for (const item of [goals.exitDoor, ...goals.keys, ...goals.batteries, ...goals.noteSpots]) {
    taken.add(`${item.col},${item.row}`);
  }
  for (const b of goals.bottles) {
    assert.equal(maze.isWall(b.col, b.row), false);
    assert.equal(taken.has(`${b.col},${b.row}`), false, 'bottle must not share a cell with another goal');
    assert.equal(b.collected, false);
  }

  const early = new Maze(76).generate(11, createSeededRng(5)).placeLevelGoals(1, createSeededRng(6));
  assert.equal(early.bottles.length, 1, 'level 1 leaves a single bottle');
});

test('Difficulty presets scale hearts, battery drain, bottles, monster speed/vision and Kabus roster', () => {
  const { CONFIG, Game, Player, Lighting, Maze, Gezgin } = loadKaranlikClasses();
  const { kolay, normal, kabus } = Game.DIFFICULTY_PRESETS;
  assert.ok(kolay.hearts > normal.hearts && normal.hearts > kabus.hearts);
  assert.ok(kolay.batteryDrain < 1 && kabus.batteryDrain > 1);
  assert.ok(kolay.monsterSpeed < 1 && kabus.monsterSpeed > 1);
  assert.equal(normal.monsterSpeed, 1);
  assert.equal(Game.getDifficultyPreset('bogus').id, 'normal');

  // Normal keeps the original best-level key so existing records survive
  assert.equal(Game.getBestLevelStorageKey('normal'), 'karanlik_best_level');
  assert.equal(Game.getBestLevelStorageKey('kabus'), 'karanlik_best_level_kabus');

  // Kabus adds one Gezgin from level 2, still capped at maxMonsters
  assert.deepEqual(Game.getMonsterRosterForLevel(1, 'kabus'), Game.getMonsterRosterForLevel(1));
  assert.equal(Game.getMonsterCountForLevel(2, 'kabus'), Game.getMonsterCountForLevel(2) + 1);
  assert.equal(Game.getMonsterCountForLevel(30, 'kabus'), CONFIG.maxMonsters);
  assert.deepEqual(Game.getMonsterRosterForLevel(4, 'kolay'), Game.getMonsterRosterForLevel(4));

  // A new run applies the chosen preset
  for (const preset of [kolay, normal, kabus]) {
    const harness: any = { difficulty: preset.id, player: new Player(0, 0, 0), lighting: new Lighting() };
    Game.prototype._resetRunUpgrades.call(harness);
    assert.equal(harness.player.maxHearts, preset.hearts);
    assert.equal(harness.player.hearts, preset.hearts);
    assert.equal(harness.lighting.batteryDrainScale, preset.batteryDrain);
    assert.equal(harness.bottleCount, preset.bottles);
  }

  // Lower vision on Kolay: a Gezgin that would just spot the lit player no longer does
  const cs = 76;
  const maze = makeHallwayMaze(Maze, cs);
  const lighting = new Lighting();
  const player = new Player(1.5 * cs, 4.5 * cs, 0);
  const gezgin = new Gezgin(player.x + CONFIG.gezginDetectLightOn - 20, player.y, 1);
  assert.equal(gezgin.canSeePlayer(player, maze, lighting), true);
  gezgin.detectScale = kolay.monsterDetect;
  assert.equal(gezgin.canSeePlayer(player, maze, lighting), false);
});

test('Difficulty can only change on the title screen', () => {
  const { Game } = loadKaranlikClasses();
  const harness: any = {
    state: 'playing',
    difficulty: 'normal',
    dom: {},
    _loadBestLevel: () => 1,
    _syncBestLevelUI: () => {},
    _syncDifficultyUI: () => {},
  };
  assert.equal(Game.prototype.setDifficulty.call(harness, 'kabus'), false);
  assert.equal(harness.difficulty, 'normal');
  harness.state = 'title';
  assert.equal(Game.prototype.setDifficulty.call(harness, 'kabus'), true);
  assert.equal(harness.difficulty, 'kabus');
  assert.equal(Game.prototype.setDifficulty.call(harness, 'nope'), false);
  harness._cycleDifficulty = Game.prototype._cycleDifficulty.bind(harness);
  harness.setDifficulty = Game.prototype.setDifficulty.bind(harness);
  harness._cycleDifficulty(1);
  assert.equal(harness.difficulty, 'kolay', 'cycling wraps around');
});

test('Input left click throws only when it lands on the game canvas, not on HUD buttons', () => {
  const { Input, dispatch } = loadKaranlikClasses();
  const fakeCanvas = {
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 800 }),
  };
  const fired: string[] = [];
  const input = new Input(fakeCanvas, (code: string) => fired.push(code));

  dispatch('window', 'mousedown', { button: 0, target: { id: 'btn-mute' }, preventDefault() {} });
  dispatch('window', 'mousedown', { button: 0, target: fakeCanvas, preventDefault() {} });
  assert.deepEqual(fired, ['MouseLeft']);
  input.destroy();
});

test('Daily maze: same date builds the identical maze, goals and spawns; another date differs', () => {
  const { Maze, Game } = loadKaranlikClasses();
  assert.equal(Game.getDailyKey(new Date(2026, 11, 9, 23, 59)), '2026-12-09');
  assert.equal(Game.formatDailyDate('2026-12-09'), '9 Aralık 2026');

  const build = (key: string) => {
    const rng = Game.createSeededRng(Game.getDailySeed(key));
    const maze = new Maze(76);
    maze.generate(Game.getMazeSizeForLevel(Game.DAILY_LEVEL), rng);
    const goals = maze.placeLevelGoals(Game.DAILY_LEVEL, rng);
    const damp = maze.generateDampZones(rng);
    const spawns = maze.findMonsterSpawns(Game.getMonsterCountForLevel(Game.DAILY_LEVEL), Game.DAILY_LEVEL, rng);
    return JSON.stringify({
      grid: maze.grid.map((row: Uint8Array) => Array.from(row).join('')),
      start: maze.startCell,
      exit: [goals.exitDoor.col, goals.exitDoor.row],
      keys: goals.keys.map((k: any) => [k.col, k.row]),
      batteries: goals.batteries.map((b: any) => [b.col, b.row]),
      bottles: goals.bottles.map((b: any) => [b.col, b.row]),
      closets: goals.hidingSpots.map((h: any) => [h.x, h.y]),
      puddles: damp.dampPuddles.length,
      spawns: spawns.map((sp: any) => [sp.col, sp.row]),
    });
  };

  assert.equal(build('2026-12-09'), build('2026-12-09'), 'same day must be byte-for-byte identical');
  assert.notEqual(build('2026-12-09'), build('2026-12-10'), 'next day must be a different maze');
  assert.notEqual(Game.getDailySeed('2026-12-09'), Game.getDailySeed('2026-12-10'));
});

test('Daily maze records the best time of the day, counts attempts, and always plays on Normal', () => {
  const { Game, Player, Lighting } = loadKaranlikClasses();
  assert.equal(Game.formatRunTime(83.47), '01:23.4');
  assert.equal(Game.formatRunTime(null), '—');

  const states: string[] = [];
  const today = Game.getDailyKey();
  const harness: any = {
    mode: 'daily',
    dailyKey: today,
    dailyRecord: { date: today, best: null, attempts: 2, completions: 0 },
    elapsedPlayTime: 95.2,
    dom: {},
    setState: (s: string) => states.push(s),
  };
  for (const name of ['_completeDaily', '_ensureDailyRecordForToday', '_saveDailyRecord']) {
    harness[name] = Game.prototype[name].bind(harness);
  }

  assert.equal(harness._completeDaily(), true, 'first finish is a new best');
  assert.equal(harness.dailyRecord.best, 95.2);
  assert.deepEqual(states, ['daily']);

  harness.elapsedPlayTime = 120;
  assert.equal(harness._completeDaily(), false, 'a slower run keeps the old best');
  assert.equal(harness.dailyRecord.best, 95.2);

  harness.elapsedPlayTime = 61.9;
  assert.equal(harness._completeDaily(), true);
  assert.equal(harness.dailyRecord.best, 61.9);
  assert.equal(harness.dailyRecord.completions, 3);

  // A record left over from another day is discarded
  harness.dailyRecord = { date: '2000-01-01', best: 10, attempts: 9, completions: 9 };
  harness._ensureDailyRecordForToday();
  assert.equal(JSON.stringify(harness.dailyRecord), JSON.stringify({ date: today, best: null, attempts: 0, completions: 0 }));

  // Daily runs ignore the menu difficulty: Kabus selected, Normal rules applied
  const run: any = { mode: 'daily', difficulty: 'kabus', player: new Player(0, 0, 0), lighting: new Lighting() };
  Game.prototype._resetRunUpgrades.call(run);
  assert.equal(run.player.maxHearts, Game.DIFFICULTY_PRESETS.normal.hearts);
  assert.equal(run.lighting.batteryDrainScale, 1);
});

function makeNoteHarness(Game: any, collected: number[]) {
  const events: string[] = [];
  const harness: any = {
    collectedNoteIds: collected.slice(),
    _noteReturnState: 'playing',
    _pendingEnding: false,
    dom: {},
    audio: { playPaperRustle() {} },
    _saveCollectedNoteIds() {},
    setState: (s: string) => events.push(`state:${s}`),
    _openEnding: (ret: string) => events.push(`ending:${ret}`),
  };
  for (const name of ['_collectAndOpenNote', '_closeNote', 'isSecretEndingUnlocked']) {
    harness[name] = Game.prototype[name].bind(harness);
  }
  return { harness, events };
}

test('Reading the last missing lost note unlocks and plays the secret ending once', () => {
  const { Game } = loadKaranlikClasses();
  const total = Game.LOST_NOTES_CATALOG.length;
  assert.equal(total, 10);
  const ending = Game.SECRET_ENDING;
  assert.ok(ending.title && ending.lines.length >= 4 && ending.finalLine);

  // Nine notes read: the tenth completes the set and the ending follows the note
  const { harness, events } = makeNoteHarness(Game, [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.equal(harness.isSecretEndingUnlocked(), false);
  harness._collectAndOpenNote(10, 'playing');
  assert.equal(harness.isSecretEndingUnlocked(), true);
  assert.deepEqual(events, ['state:note']);
  harness._closeNote();
  assert.deepEqual(events, ['state:note', 'ending:playing']);

  // Re-reading a note later (from the pause list) never replays it
  harness._noteReturnState = 'paused';
  harness._collectAndOpenNote(3, 'paused');
  harness._closeNote();
  assert.deepEqual(events.slice(2), ['state:note', 'state:paused']);

  // Collecting a non-final note just closes normally
  const partial = makeNoteHarness(Game, [1, 2]);
  partial.harness._collectAndOpenNote(5, 'playing');
  partial.harness._closeNote();
  assert.deepEqual(partial.events, ['state:note', 'state:playing']);
});

test('Secret ending timeline: one line at a time, blackout, eyes, then the whisper and the close button', () => {
  const { Game } = loadKaranlikClasses();
  const ending = Game.SECRET_ENDING;
  const tl = Game.buildEndingTimeline(ending);

  assert.equal(tl.slots.length, ending.lines.length);
  for (let i = 1; i < tl.slots.length; i++) {
    assert.ok(tl.slots[i].start >= tl.slots[i - 1].end, 'lines never overlap on screen');
  }
  assert.ok(tl.slots[0].start >= tl.titleEnd, 'title clears before the first line');
  assert.ok(tl.blackoutAt > tl.slots[tl.slots.length - 1].end);
  assert.equal(tl.eyesAt.length, ending.eyes.length);
  assert.ok(tl.eyesAt[0] > tl.blackoutAt && tl.finalAt > tl.eyesAt[tl.eyesAt.length - 1]);
  assert.ok(tl.actionsAt > tl.finalAt);
  assert.ok(tl.actionsAt < 50, `the whole scene stays under 50 s (${tl.actionsAt.toFixed(1)} s)`);
  assert.equal(ending.eyes[ending.eyes.length - 1].color, 'player', "the last eyes are the player's own");
  assert.equal(ending.lines[ending.lines.length - 1].light, 1, 'daylight peaks right before the blackout');

  assert.equal(Game.fadeWindow(0.5, 1, 1, 2, 1), 0);
  assert.equal(Game.fadeWindow(1.5, 1, 1, 2, 1), 0.5);
  assert.equal(Game.fadeWindow(3, 1, 1, 2, 1), 1);
  assert.equal(Game.fadeWindow(5.5, 1, 1, 2, 1), 0);

  // Playback: cues fire once in order; a key press skips to the end, the next one closes
  const sounds: string[] = [];
  const states: string[] = [];
  const harness: any = {
    dom: {},
    audio: {
      playDoorOpen: () => sounds.push('door'),
      playMonsterGrowl: () => sounds.push('growl'),
      playWhisper: () => sounds.push('whisper'),
      playHeartbeat: () => sounds.push('beat'),
    },
    setState: (st: string) => states.push(st),
    _syncTitleExtras() {},
  };
  for (const name of ['_openEnding', '_updateEnding', '_fireEndingCue', '_renderEndingFrame', '_advanceEnding', '_closeEnding']) {
    harness[name] = Game.prototype[name].bind(harness);
  }
  harness._openEnding('playing');
  assert.deepEqual(states, ['ending']);
  for (let t = 0; t < tl.blackoutAt - 0.5; t += 0.1) harness._updateEnding(0.1);
  assert.deepEqual(sounds, ['door', 'growl']);
  assert.ok(harness._endingLight > 0.5, 'daylight has risen');
  harness._updateEnding(1);
  assert.equal(harness._endingLight, 0, 'hard cut to black');

  harness._advanceEnding();
  assert.equal(harness._endingTime, tl.actionsAt, 'first press skips to the final moment');
  assert.equal(sounds.filter((x) => x === 'whisper').length, 1);
  harness._advanceEnding();
  assert.deepEqual(states, ['ending', 'playing'], 'second press returns to where the ending started');
});

test('Co-op input: P1 moves with WASD + left Shift, P2 with arrows + right Shift and faces where it walks', () => {
  const { Input, Player, Maze, dispatch } = loadKaranlikClasses();
  const canvas = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }) };
  const input = new Input(canvas);
  dispatch('window', 'keydown', { code: 'KeyD', preventDefault() {} });
  dispatch('window', 'keydown', { code: 'ArrowUp', preventDefault() {} });
  dispatch('window', 'keydown', { code: 'ShiftRight', preventDefault() {} });
  assert.deepEqual(JSON.parse(JSON.stringify(input.getMoveVector('wasd'))), { x: 1, y: 0 });
  assert.deepEqual(JSON.parse(JSON.stringify(input.getMoveVector('arrows'))), { x: 0, y: -1 });
  assert.equal(input.isSprinting('wasd'), false);
  assert.equal(input.isSprinting('arrows'), true);
  const all = input.getMoveVector('all');
  assert.ok(all.x > 0 && all.y < 0, 'single player still reads both key sets');

  const maze = makeHallwayMaze(Maze);
  const p2 = new Player(3.5 * 76, 4.5 * 76, 0);
  p2.controls = 'arrows';
  p2.aimMode = 'move';
  input.hasMouseMoved = true;
  dispatch('window', 'keyup', { code: 'ArrowUp' });
  dispatch('window', 'keydown', { code: 'ArrowLeft', preventDefault() {} });
  for (let i = 0; i < 30; i++) p2.update(1 / 60, input, maze, { x: 0, y: 0 }, 800, 600);
  assert.ok(p2.x < 3.5 * 76 - 20, 'P2 walks left with the arrow key');
  assert.ok(Math.abs(Math.abs(p2.angle) - Math.PI) < 0.2, `P2 faces left (${p2.angle})`);
  input.destroy();
});

function makeCoopHarness(Game: any, Player: any, Maze: any) {
  const cs = 76;
  const maze = makeHallwayMaze(Maze, cs);
  const p1 = new Player(1.5 * cs, 4.5 * cs, 0);
  const p2 = new Player(2.5 * cs, 4.5 * cs, 0);
  p2.hasFlashlight = false;
  const held = new Set<string>();
  const states: string[] = [];
  const harness: any = {
    mode: 'coop',
    state: 'playing',
    player: p1,
    player2: p2,
    maze,
    monsters: [],
    lighting: { getBeamState: () => ({ active: true, brightness: 1 }), isPointLit: () => false },
    input: { isHeld: (c: string) => held.has(c) },
    audio: { playBatteryPickup() {}, playPlayerHit() {} },
    exitDoor: { x: 6.5 * cs, y: 4.5 * cs, open: true },
    setState: (st: string) => states.push(st),
    _syncHUD() {},
    _spawnPickupBurst() {},
    _triggerGlitch() {},
  };
  for (const name of [
    'getPlayers', 'isCoop', '_partnerOf', '_applyCoopTether', '_updateRevive', '_isInteractHeld',
    '_canReviveFrom', '_applyMonsterHit', '_pickMonsterTarget', '_isExitReached', '_isWaitingForPartnerAtDoor',
  ]) {
    harness[name] = Game.prototype[name].bind(harness);
  }
  return { harness, held, states, p1, p2, cs };
}

test('Co-op: players are tethered to one screen, and a downed player is anchored', () => {
  const { CONFIG, Game, Player, Maze } = loadKaranlikClasses();
  const { harness, p1, p2, cs } = makeCoopHarness(Game, Player, Maze);
  // The test hallway is open from x=91 to x=593, so keep both inside it
  p1.x = 1.2 * cs;
  p2.x = p1.x + CONFIG.coopTetherDist + 30;
  harness._applyCoopTether();
  assert.ok(Math.abs(Math.hypot(p2.x - p1.x, p2.y - p1.y) - CONFIG.coopTetherDist) < 1);
  assert.ok(p1.x > 1.2 * cs, 'both give way');

  p1.x = 1.2 * cs;
  p1.downed = true;
  p2.x = p1.x + CONFIG.coopTetherDist + 30;
  harness._applyCoopTether();
  assert.equal(p1.x, 1.2 * cs, 'downed player does not get dragged');
  assert.ok(Math.abs(p2.x - p1.x - CONFIG.coopTetherDist) < 1);
});

test('Co-op: running out of hearts downs a player, the partner revives them, both down ends the run', () => {
  const { CONFIG, Game, Player, Maze } = loadKaranlikClasses();
  const { harness, held, states, p1, p2 } = makeCoopHarness(Game, Player, Maze);
  const monster: any = { x: p2.x + 10, y: p2.y, attackCooldown: 0 };

  p2.hearts = 1;
  assert.equal(harness._applyMonsterHit(monster, p2), false, 'one player down is not game over');
  assert.equal(p2.downed, true);
  assert.deepEqual(states, []);

  // P1 walks over and holds E
  p1.x = p2.x - 20;
  held.add('KeyE');
  harness._updateRevive(CONFIG.coopReviveTime * 0.5);
  assert.equal(p2.downed, true, 'reviving takes time');
  held.delete('KeyE');
  harness._updateRevive(0.2);
  assert.ok(p2.reviveProgress < CONFIG.coopReviveTime * 0.5, 'letting go loses progress');
  held.add('KeyE');
  harness._updateRevive(CONFIG.coopReviveTime);
  assert.equal(p2.downed, false);
  assert.equal(p2.hearts, CONFIG.coopReviveHearts);
  held.delete('KeyE');

  // P2 revives P1 with Enter
  p1.invincibilityTimer = 0;
  p1.hearts = 1;
  harness._applyMonsterHit(monster, p1);
  assert.equal(p1.downed, true);
  assert.equal(harness._canReviveFrom(p2), true);
  held.add('Enter');
  harness._updateRevive(CONFIG.coopReviveTime + 0.01);
  assert.equal(p1.downed, false);
  held.delete('Enter');

  // Both down: game over
  p1.invincibilityTimer = 0;
  p2.invincibilityTimer = 0;
  p1.hearts = 1;
  p2.hearts = 1;
  harness._applyMonsterHit(monster, p1);
  assert.equal(harness._applyMonsterHit(monster, p2), true);
  assert.deepEqual(states, ['gameover']);
});

test('Co-op: monsters hunt the nearest player they can see; Rehber without the light is harder to spot', () => {
  const { CONFIG, Game, Player, Maze, Gezgin, Lighting } = loadKaranlikClasses();
  const { harness, p1, p2, cs } = makeCoopHarness(Game, Player, Maze);
  const lighting = new Lighting();
  harness.lighting = lighting;

  // Same distance: lit Fener is spotted from where unlit Rehber is not
  const g = new Gezgin(0, 4.5 * cs, 1);
  p1.x = 1.5 * cs;
  g.x = p1.x + CONFIG.gezginDetectLightOff + 80;
  assert.equal(g.canSeePlayer(p1, harness.maze, lighting), true);
  p2.x = p1.x;
  assert.equal(g.canSeePlayer(p2, harness.maze, lighting), false, 'no flashlight: only the short range applies');

  // Target selection: the visible one; never a downed one
  p2.x = g.x - 60;
  assert.equal(harness._pickMonsterTarget(g), p2, 'nearest visible player');
  p2.downed = true;
  assert.equal(harness._pickMonsterTarget(g), p1, 'a downed player is left alone');
  harness.mode = 'normal';
  assert.equal(harness._pickMonsterTarget(g), p1, 'single player always targets P1');
});

test('Co-op: the exit needs every standing player gathered at the door', () => {
  const { CONFIG, Game, Player, Maze } = loadKaranlikClasses();
  const { harness, p1, p2 } = makeCoopHarness(Game, Player, Maze);
  const door = harness.exitDoor;
  p1.x = door.x;
  p1.y = door.y;
  p2.x = door.x - CONFIG.coopDoorGatherRadius - 50;
  p2.y = door.y;
  assert.equal(harness._isExitReached(), false);
  assert.equal(harness._isWaitingForPartnerAtDoor(), true);
  p2.x = door.x - CONFIG.coopDoorGatherRadius + 10;
  assert.equal(harness._isExitReached(), true);
  p2.x = door.x - 400;
  p2.downed = true;
  assert.equal(harness._isExitReached(), true, 'a downed partner is carried through');
  door.open = false;
  assert.equal(harness._isExitReached(), false);
});
