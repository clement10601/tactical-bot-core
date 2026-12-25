import {
  distToSegment,
  type BridgeSpan,
  type CircleObstacle,
  type ConcealmentZone,
  type TeamId,
  type TerrainQuery,
  type UnitSnapshot,
  type Vec2,
  type VisibilityOracle,
  type WallSegment,
} from '../types.js';

export interface SimpleArenaOptions {
  width: number;
  height: number;
  mapVersion?: number;
  obstacleKey?: string;
  walls?: WallSegment[];
  obstacles?: CircleObstacle[];
  concealmentZones?: ConcealmentZone[];
  bridges?: BridgeSpan[];
  spawnAnchors?: Vec2[];
  /** Optional custom height sampler (default: flat 0). */
  heightFn?: (x: number, y: number) => number;
  /** Optional dynamic hazard predicate. */
  hazardFn?: (x: number, y: number, time: number) => boolean;
}

/**
 * Lightweight 2D arena adapter implementing `TerrainQuery` out of the box.
 * Useful for unit tests, CLI demos, and rapid prototyping before wiring a game engine.
 */
export class Simple2DArena implements TerrainQuery {
  readonly width: number;
  readonly height: number;
  mapVersion: number;
  obstacleKey: string;
  readonly walls: WallSegment[];
  readonly obstacles: CircleObstacle[];
  readonly concealmentZones: ConcealmentZone[];
  readonly bridges: BridgeSpan[];
  readonly spawnAnchors: Vec2[];

  private readonly heightFn: (x: number, y: number) => number;
  private readonly hazardFn?: (x: number, y: number, time: number) => boolean;

  constructor(options: SimpleArenaOptions) {
    this.width = options.width;
    this.height = options.height;
    this.mapVersion = options.mapVersion ?? 1;
    this.obstacleKey = options.obstacleKey ?? 'default';
    this.walls = options.walls ? [...options.walls] : [];
    this.obstacles = options.obstacles ? [...options.obstacles] : [];
    this.concealmentZones = options.concealmentZones ? [...options.concealmentZones] : [];
    this.bridges = options.bridges ? [...options.bridges] : [];
    this.spawnAnchors = options.spawnAnchors ? [...options.spawnAnchors] : [];
    this.heightFn = options.heightFn ?? (() => 0);
    this.hazardFn = options.hazardFn;
  }

  outsideBounds(x: number, y: number): number {
    return Math.max(-x, x - this.width, -y, y - this.height);
  }

  groundHeight(x: number, y: number): number {
    return this.heightFn(x, y);
  }

  slopeAt(x: number, y: number): number {
    const eps = 10;
    const gx = (this.heightFn(x + eps, y) - this.heightFn(x - eps, y)) / (2 * eps);
    const gy = (this.heightFn(x, y + eps) - this.heightFn(x, y - eps)) / (2 * eps);
    return Math.hypot(gx, gy);
  }

  isSegmentBlocked(ax: number, ay: number, bx: number, by: number, pad = 0): boolean {
    const len = Math.hypot(bx - ax, by - ay);
    const steps = Math.max(2, Math.ceil(len / 16));
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const px = ax + (bx - ax) * t;
      const py = ay + (by - ay) * t;
      if (this.outsideBounds(px, py) > -pad) return true;
      for (const w of this.walls) {
        if (distToSegment(px, py, w.x1, w.y1, w.x2, w.y2) < w.radius + pad) return true;
      }
      for (const o of this.obstacles) {
        if (Math.hypot(px - o.x, py - o.y) < o.radius + pad) return true;
      }
    }
    return false;
  }

  isConcealed(x: number, y: number): boolean {
    for (const z of this.concealmentZones) {
      const dx = x - z.cx;
      const dy = y - z.cy;
      const c = Math.cos(-(z.rotation ?? 0));
      const s = Math.sin(-(z.rotation ?? 0));
      const lx = dx * c - dy * s;
      const ly = dx * s + dy * c;
      if ((lx * lx) / Math.max(1, z.rx * z.rx) + (ly * ly) / Math.max(1, z.ry * z.ry) <= 1) {
        return true;
      }
    }
    return false;
  }

  isHazard(x: number, y: number, time: number): boolean {
    return this.hazardFn ? this.hazardFn(x, y, time) : false;
  }
}

export interface SimpleVisibilityOptions {
  /** Radius around each friendly unit granting direct sight (default: 450). */
  sightRadius?: number;
  /** Radius within which stealth is revealed (default: 120). */
  stealthRevealRadius?: number;
}

/**
 * Simple distance, concealment, and stealth `VisibilityOracle` for demos and unit tests.
 * Note: does NOT perform wall raycasting / line-of-sight blocking; implement a custom
 * `VisibilityOracle` if your game requires wall-occluded vision checks.
 */
export class SimpleVisibilityOracle implements VisibilityOracle {
  readonly sightRadius: number;
  readonly stealthRevealRadius: number;

  private units: readonly UnitSnapshot[] = [];

  constructor(
    private readonly arena: Simple2DArena,
    options: SimpleVisibilityOptions = {},
  ) {
    this.sightRadius = options.sightRadius ?? 450;
    this.stealthRevealRadius = options.stealthRevealRadius ?? 120;
  }

  /** Refresh the snapshot list before running influence updates or threat checks. */
  setUnits(units: readonly UnitSnapshot[]): void {
    this.units = units;
  }

  canTeamSee(team: TeamId, x: number, y: number): boolean {
    const r2 = this.sightRadius * this.sightRadius;
    for (const u of this.units) {
      if (!u.alive || u.team !== team || u.benched) continue;
      if ((u.x - x) ** 2 + (u.y - y) ** 2 <= r2) {
        return true;
      }
    }
    return false;
  }

  isUnitVisibleToTeam(team: TeamId, target: UnitSnapshot): boolean {
    if (target.team === team) return true;
    if (target.revealed) return true;
    if (!this.canTeamSee(team, target.x, target.y)) return false;

    const targetConcealed = target.concealed || this.arena.isConcealed(target.x, target.y);
    for (const ally of this.units) {
      if (!ally.alive || ally.team !== team || ally.benched) continue;
      const d = Math.hypot(ally.x - target.x, ally.y - target.y);
      if (target.stealthed && d > this.stealthRevealRadius) continue;
      if (targetConcealed && !this.arena.isConcealed(ally.x, ally.y) && d > this.stealthRevealRadius) continue;
      if (d <= this.sightRadius) return true;
    }
    return false;
  }

  isUnitHiddenFromPoint(target: UnitSnapshot, ox: number, oy: number): boolean {
    if (target.revealed) return false;
    const d = Math.hypot(ox - target.x, oy - target.y);
    if (d > this.sightRadius) return true;
    if (target.stealthed && d > this.stealthRevealRadius) return true;
    if ((target.concealed || this.arena.isConcealed(target.x, target.y)) && !this.arena.isConcealed(ox, oy) && d > this.stealthRevealRadius) {
      return true;
    }
    return false;
  }
}
