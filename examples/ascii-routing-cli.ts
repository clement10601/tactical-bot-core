import {
  buildTerrainGrid,
  computeContextSteering,
  Simple2DArena,
  SimpleVisibilityOracle,
  TacticalRouter,
  ThreatWindowTracker,
  type TacticalRole,
  type TowerThreatSnapshot,
  type UnitSnapshot,
} from '../src/index.js';

const W = 2000;
const H = 1200;

const arena = new Simple2DArena({
  width: W,
  height: H,
  walls: [
    // Central dividing pillar leaving upper flank and lower lane open
    { x1: 950, y1: 350, x2: 950, y2: 720, radius: 45 },
    { x1: 1220, y1: 680, x2: 1450, y2: 680, radius: 40 },
  ],
  obstacles: [
    { x: 650, y: 420, radius: 48 },
    { x: 1400, y: 380, radius: 45 },
  ],
  concealmentZones: [
    // Northern stealth flank corridor
    { cx: 1000, cy: 170, rx: 360, ry: 90 },
  ],
  bridges: [{ x1: 860, y1: 880, x2: 1120, y2: 880, width: 140 }],
  heightFn: (x, y) => {
    // High-ground ridge in the south-central lane
    const dx = x - 1100;
    const dy = y - 1010;
    return Math.max(0, 120 - Math.hypot(dx * 0.45, dy) * 0.35);
  },
  spawnAnchors: [
    { x: 180, y: 600 },
    { x: 1820, y: 600 },
  ],
});

const grid = buildTerrainGrid(arena, { cellSize: 100, clearance: 24 });

const units: UnitSnapshot[] = [
  {
    id: 1,
    team: 0,
    x: 200,
    y: 600,
    vx: 0,
    vy: 0,
    facing: 0,
    radius: 20,
    hp: 100,
    maxHp: 100,
    resource: 100,
    alive: true,
    deaths: 0,
  },
  // Scout observer granting map vision around the center lane
  {
    id: 2,
    team: 0,
    x: 820,
    y: 640,
    vx: 0,
    vy: 0,
    facing: 0,
    radius: 20,
    hp: 90,
    maxHp: 100,
    resource: 100,
    alive: true,
    deaths: 0,
  },
  // Visible enemy vanguard guarding the center-south approach
  {
    id: 10,
    team: 1,
    x: 1080,
    y: 620,
    vx: -40,
    vy: 0,
    facing: Math.PI,
    radius: 22,
    hp: 100,
    maxHp: 100,
    resource: 80,
    alive: true,
    deaths: 0,
    activeThreatWindup: { remainingSeconds: 0.4, resourceCost: 35, kind: 'disable' },
  },
  // Stealthed enemy flanker in the north that MUST remain invisible to Team 0
  {
    id: 11,
    team: 1,
    x: 1000,
    y: 180,
    vx: 0,
    vy: 0,
    facing: Math.PI,
    radius: 18,
    hp: 100,
    maxHp: 100,
    resource: 100,
    alive: true,
    deaths: 0,
    stealthed: true,
  },
];

const towers: TowerThreatSnapshot[] = [
  { team: 1, x: 1120, y: 650, radius: 340, strength: 1.0, active: true },
];

const visibility = new SimpleVisibilityOracle(arena, { sightRadius: 750, stealthRevealRadius: 120 });
visibility.setUnits(units);

const router = new TacticalRouter();
router.influence.updateTeam({ time: 1.0, units, towers, visibility, terrain: arena }, 0, W, H);

const start = { x: 180, y: 600 };
const goal = { x: 1820, y: 600 };
const layers = router.influence.getTeamLayers(0, W, H);

function renderAscii(pts: readonly [number, number][]): string {
  const pathCells = new Set<string>();
  for (const [px, py] of pts) {
    pathCells.add(`${Math.floor(px / grid.cellSize)},${Math.floor(py / grid.cellSize)}`);
  }
  const sKey = `${Math.floor(start.x / grid.cellSize)},${Math.floor(start.y / grid.cellSize)}`;
  const gKey = `${Math.floor(goal.x / grid.cellSize)},${Math.floor(goal.y / grid.cellSize)}`;

  const lines: string[] = [];
  for (let r = 0; r < grid.rows; r++) {
    let line = '';
    for (let c = 0; c < grid.cols; c++) {
      const idx = r * grid.cols + c;
      const key = `${c},${r}`;
      if (key === sKey) line += 'S';
      else if (key === gKey) line += 'G';
      else if (pathCells.has(key)) line += '*';
      else if (!grid.walkable[idx]) line += '#';
      else if (layers.towerThreat[idx] > 0.35) line += 'T';
      else if (arena.isConcealed((c + 0.5) * grid.cellSize, (r + 0.5) * grid.cellSize)) line += '~';
      else if (grid.elevAdv[idx] > 0.15) line += '^';
      else line += '.';
    }
    lines.push(line);
  }
  return lines.join('\n');
}

console.log('=== tactical-bot-core ASCII Routing Demo ===');
console.log('Legend: S=Start  G=Goal  *=Path  #=Wall  T=Tower Threat  ~=Concealment  ^=High Ground  .=Open');
console.log('Stealthed enemy on north flank leaked into foeForce:', router.influence.sample(layers.foeForce, 1000, 180) > 0);
console.log('');

const roles: TacticalRole[] = ['frontline', 'ranged', 'skirmisher'];
for (const role of roles) {
  const res = router.plan(grid, 0, role, start.x, start.y, goal.x, goal.y, 1.0, 1.0);
  const avgY = res.pts.reduce((sum, p) => sum + p[1], 0) / Math.max(1, res.pts.length);
  console.log(`--- Role: ${role} | waypoints=${res.pts.length} | cost=${res.cost.toFixed(2)} | avgY=${avgY.toFixed(0)} ---`);
  console.log(renderAscii(res.pts));
  console.log('');
}

// Context Steering + ThreatWindow demo
const tracker = new ThreatWindowTracker();
tracker.observe(1.0, units, visibility);
const observer: UnitSnapshot = { ...units[0], x: 960, y: 620 };
const threats = tracker.threatsInRange(1.0, observer, units, 240, visibility, true);
const steer = computeContextSteering({
  x: observer.x,
  y: observer.y,
  radius: observer.radius,
  desiredX: 1,
  desiredY: 0,
  isMelee: false,
  directions: 16,
  threats: tracker.toSteeringThreats(threats, 1.0),
  terrain: arena,
});

console.log('--- Context Steering (16 directions, visible disable wind-up ahead) ---');
console.log(
  `Detected threats: ${threats.length} (phase=${threats[0]?.phase ?? 'none'}, risk=${threats[0]?.risk.toFixed(2) ?? '0.00'})`,
);
console.log(
  `Chosen escape vector: (${steer.x.toFixed(3)}, ${steer.y.toFixed(3)}) | ray=${steer.index}/16 | score=${steer.score.toFixed(2)}`,
);
