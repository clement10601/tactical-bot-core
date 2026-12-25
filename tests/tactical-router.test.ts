import { describe, expect, it } from 'vitest';
import {
  buildTerrainGrid,
  Simple2DArena,
  SimpleVisibilityOracle,
  TacticalRouter,
  TerrainGridCache,
  type TowerThreatSnapshot,
  type UnitSnapshot,
} from '../src/index.js';

function makeUnit(partial: Partial<UnitSnapshot> & Pick<UnitSnapshot, 'id' | 'team' | 'x' | 'y'>): UnitSnapshot {
  return {
    vx: 0,
    vy: 0,
    facing: 0,
    radius: 20,
    hp: 100,
    maxHp: 100,
    resource: 100,
    alive: true,
    deaths: 0,
    ...partial,
  };
}

describe('TacticalRouter & DynamicInfluence', () => {
  it('never leaks stealthed or out-of-sight enemies into team influence layers', () => {
    const arena = new Simple2DArena({
      width: 1600,
      height: 1000,
      concealmentZones: [{ cx: 800, cy: 200, rx: 180, ry: 90 }],
    });
    const visibility = new SimpleVisibilityOracle(arena, { sightRadius: 450, stealthRevealRadius: 100 });
    const units: UnitSnapshot[] = [
      makeUnit({ id: 1, team: 0, x: 200, y: 500 }),
      makeUnit({ id: 2, team: 0, x: 650, y: 200 }),
      makeUnit({ id: 10, team: 1, x: 800, y: 200, stealthed: true }),
      makeUnit({ id: 11, team: 1, x: 1400, y: 800 }),
      makeUnit({ id: 12, team: 1, x: 420, y: 500 }),
    ];
    visibility.setUnits(units);

    const router = new TacticalRouter();
    router.influence.updateTeam({ time: 1, units, towers: [], visibility, terrain: arena }, 0, 1600, 1000);
    const layers = router.influence.getTeamLayers(0, 1600, 1000);

    expect(router.influence.sample(layers.foeForce, 800, 200)).toBe(0);
    expect(router.influence.sample(layers.foeForce, 1400, 800)).toBe(0);
    expect(router.influence.sample(layers.foeForce, 420, 500)).toBeGreaterThan(0);
  });

  it('produces role-differentiated routes around tower threat and concealment', () => {
    const arena = new Simple2DArena({
      width: 2000,
      height: 1200,
      walls: [{ x1: 950, y1: 360, x2: 950, y2: 700, radius: 40 }],
      concealmentZones: [{ cx: 1000, cy: 160, rx: 380, ry: 90 }],
      heightFn: (x, y) => Math.max(0, 120 - Math.hypot((x - 1100) * 0.4, y - 1020) * 0.35),
      spawnAnchors: [
        { x: 180, y: 600 },
        { x: 1820, y: 600 },
      ],
    });
    const grid = buildTerrainGrid(arena, { cellSize: 100, clearance: 24 });
    const visibility = new SimpleVisibilityOracle(arena, { sightRadius: 1200 });
    const units = [makeUnit({ id: 1, team: 0, x: 180, y: 600 }), makeUnit({ id: 2, team: 0, x: 900, y: 620 })];
    const towers: TowerThreatSnapshot[] = [
      { team: 1, x: 1080, y: 620, radius: 340, strength: 1.0, active: true },
    ];
    visibility.setUnits(units);

    const router = new TacticalRouter();
    router.influence.updateTeam({ time: 1, units, towers, visibility, terrain: arena }, 0, 2000, 1200);

    const frontline = router.plan(grid, 0, 'frontline', 180, 600, 1820, 600);
    const skirmisher = router.plan(grid, 0, 'skirmisher', 180, 600, 1820, 600);
    const ranged = router.plan(grid, 0, 'ranged', 180, 600, 1820, 600);
    expect(Number.isFinite(frontline.cost)).toBe(true);
    expect(Number.isFinite(skirmisher.cost)).toBe(true);
    expect(Number.isFinite(ranged.cost)).toBe(true);

    const skirmMinY = Math.min(...skirmisher.pts.map((p) => p[1]));
    const frontAvgY = frontline.pts.reduce((s, p) => s + p[1], 0) / frontline.pts.length;
    const skirmAvgY = skirmisher.pts.reduce((s, p) => s + p[1], 0) / skirmisher.pts.length;
    // Skirmisher leverages concealed north corridor; frontline pushes the lower lane
    expect(skirmMinY).toBeLessThan(350);
    expect(frontAvgY).toBeGreaterThan(700);
    expect(skirmAvgY).toBeLessThan(frontAvgY - 250);
  });

  it('enforces tick replan budget and 20% path hysteresis', () => {
    const router = new TacticalRouter({ hysteresisRatio: 0.2, normalBudget: 3 });
    router.beginTick(6);
    expect(router.consumeBudget()).toBe(true);
    expect(router.consumeBudget()).toBe(true);
    expect(router.consumeBudget()).toBe(true);
    expect(router.consumeBudget()).toBe(false);

    expect(router.shouldReplacePath(10, 8.5)).toBe(false);
    expect(router.shouldReplacePath(10, 7.9)).toBe(true);
    expect(router.shouldReplacePath(Infinity, 12)).toBe(true);
  });

  it('decays friendly deathHeat over time and caches TerrainGrid by mapVersion', () => {
    const arena = new Simple2DArena({ width: 1000, height: 600 });
    const cache = new TerrainGridCache({ cellSize: 100 });
    const g1 = cache.get(arena);
    const g2 = cache.get(arena);
    expect(g1).toBe(g2);

    arena.mapVersion = 2;
    expect(cache.get(arena)).not.toBe(g1);

    const visibility = new SimpleVisibilityOracle(arena);
    const router = new TacticalRouter();
    const alive = [makeUnit({ id: 1, team: 0, x: 350, y: 350, alive: true, deaths: 0 })];
    router.influence.recordDeaths(alive, 1000, 600);
    const fallen = [makeUnit({ id: 1, team: 0, x: 350, y: 350, alive: false, deaths: 1 })];
    router.influence.recordDeaths(fallen, 1000, 600);

    router.influence.updateTeam({ time: 0, units: fallen, towers: [], visibility }, 0, 1000, 600);
    const initialHeat = router.influence.sample(router.influence.getTeamLayers(0, 1000, 600).deathHeat, 350, 350);
    expect(initialHeat).toBeCloseTo(1.0, 4);

    router.influence.updateTeam({ time: 30, units: fallen, towers: [], visibility }, 0, 1000, 600);
    const decayedHeat = router.influence.sample(router.influence.getTeamLayers(0, 1000, 600).deathHeat, 350, 350);
    expect(decayedHeat).toBeCloseTo(Math.exp(-1), 3);
  });

  it('handles non-finite coordinates, prunes vanished unitDeaths, and filters hidden hazards', () => {
    const arena = new Simple2DArena({ width: 1000, height: 600 });
    const grid = buildTerrainGrid(arena, { cellSize: 100 });
    const router = new TacticalRouter({
      roleWeights: { frontline: undefined },
    });
    expect(router.roleWeights.frontline.alpha).toBeGreaterThan(0);

    // Non-finite inputs must fail gracefully without corrupting scratch heap
    expect(router.plan(grid, 0, 'frontline', Number.NaN, 100, 900, 100)).toEqual({ pts: [], cost: Infinity });
    expect(router.plan(grid, 0, 'frontline', 100, 100, Number.POSITIVE_INFINITY, 100)).toEqual({
      pts: [],
      cost: Infinity,
    });
    expect(Number.isFinite(router.plan(grid, 0, 'frontline', 100, 100, 900, 100).cost)).toBe(true);

    // Vanished unit IDs are pruned from death-event tracker
    const u1 = makeUnit({ id: 1, team: 0, x: 200, y: 200 });
    const u2 = makeUnit({ id: 2, team: 0, x: 300, y: 200 });
    router.influence.recordDeaths([u1, u2], 1000, 600);
    expect(router.influence.trackedUnitCount).toBe(2);
    router.influence.recordDeaths([u1], 1000, 600);
    expect(router.influence.trackedUnitCount).toBe(1);

    // Hidden enemy hazards (visibleToAll: false) do not leak into opposing team layer
    const visibility = new SimpleVisibilityOracle(arena);
    router.influence.updateTeam(
      {
        time: 1,
        units: [u1],
        towers: [],
        visibility,
        hazards: [
          { x: 500, y: 300, radius: 100, severity: 5, team: 1, visibleToAll: false },
          { x: 800, y: 300, radius: 100, severity: 4, team: 1, visibleToAll: true },
        ],
      },
      0,
      1000,
      600,
    );
    const layers = router.influence.getTeamLayers(0, 1000, 600);
    expect(router.influence.sample(layers.hazard, 500, 300)).toBe(0);
    expect(router.influence.sample(layers.hazard, 800, 300)).toBe(4);

    // cellSize <= 0 throws RangeError
    expect(() => buildTerrainGrid(arena, { cellSize: 0 })).toThrow(RangeError);
    expect(() => router.influence.maybeUpdate({ time: 0, units: [], towers: [], visibility }, 0, 1, 1000, 600)).not.toThrow();
  });

  it('computes dynamicPushGoal on arbitrary map sizes and prevents cutting thin walls', () => {
    const arena = new Simple2DArena({
      width: 1600,
      height: 1000,
      walls: [{ x1: 800, y1: 0, x2: 800, y2: 1000, radius: 10 }],
    });
    const grid = buildTerrainGrid(arena, { cellSize: 100, clearance: 20 });
    const router = new TacticalRouter();
    const res = router.plan(grid, 0, 'frontline', 300, 500, 1300, 500);
    expect(res.cost).toBe(Infinity);

    const openArena = new Simple2DArena({ width: 2400, height: 1400 });
    const openGrid = buildTerrainGrid(openArena, { cellSize: 100 });
    const anchor = router.dynamicPushGoal(openGrid, { x: 200, y: 700 }, { x: 2200, y: 700 }, { x: 200, y: 700 }, 'north');
    expect(anchor[1]).toBeGreaterThan(700);
  });
});
