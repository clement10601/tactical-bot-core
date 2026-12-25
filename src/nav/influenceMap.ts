import {
  clamp,
  type HazardSnapshot,
  type TeamId,
  type TerrainQuery,
  type TowerThreatSnapshot,
  type UnitSnapshot,
  type VisibilityOracle,
} from '../types.js';
import { DEFAULT_TACTICAL_CELL_SIZE, DIRS_8 } from './terrainGrid.js';

/**
 * Five-layer team-scoped influence map aligned to the tactical terrain grid.
 */
export interface TeamInfluenceLayers {
  allyForce: Float32Array;
  foeForce: Float32Array;
  towerThreat: Float32Array;
  deathHeat: Float32Array;
  hazard: Float32Array;
}

export interface InfluenceUpdateContext {
  readonly time: number;
  readonly units: readonly UnitSnapshot[];
  readonly towers: readonly TowerThreatSnapshot[];
  readonly visibility: VisibilityOracle;
  readonly terrain?: TerrainQuery;
  /**
   * Publicly visible environmental hazards (storm zones, denial fields, etc.).
   * If you have hidden traps, either filter them out before passing them here or
   * set `visibleToAll: false` with the owning `team`.
   */
  readonly hazards?: readonly HazardSnapshot[];
}

/**
 * Neutral demonstration defaults for influence map decay and update cadence.
 * Tune these values for your simulation tick rate and match size.
 */
export interface DynamicInfluenceOptions {
  /** Grid cell size matching the TerrainGrid (default: 100). */
  cellSize?: number;
  /** Exponential decay time constant for friendly deathHeat in seconds (default: 30). */
  deathDecayTau?: number;
  /** Update cadence in ticks when perTeam < largeMatchThreshold (default: 20, must be >= 2). */
  normalPeriodTicks?: number;
  /** Update cadence in ticks when perTeam >= largeMatchThreshold (default: 40, must be >= 2). */
  largePeriodTicks?: number;
  /** Team-size threshold switching to the slower cadence (default: 20). */
  largeMatchThreshold?: number;
}

function makeLayers(size: number): TeamInfluenceLayers {
  return {
    allyForce: new Float32Array(size),
    foeForce: new Float32Array(size),
    towerThreat: new Float32Array(size),
    deathHeat: new Float32Array(size),
    hazard: new Float32Array(size),
  };
}

/**
 * Staggered, fog-of-war-safe dynamic influence map.
 * Updates only from strictly team-visible observations provided by `VisibilityOracle`
 * and friendly death events (zero hidden enemy state leakage).
 */
export class DynamicInfluence {
  readonly cellSize: number;
  readonly deathDecayTau: number;
  readonly normalPeriodTicks: number;
  readonly largePeriodTicks: number;
  readonly largeMatchThreshold: number;

  cols = 0;
  rows = 0;
  private layers: [TeamInfluenceLayers, TeamInfluenceLayers] | null = null;
  private lastUpdateAt: [number, number] = [-1, -1];
  private unitDeaths = new Map<number, { alive: boolean; deaths: number }>();

  constructor(options: DynamicInfluenceOptions = {}) {
    const cellSize = options.cellSize ?? DEFAULT_TACTICAL_CELL_SIZE;
    if (!Number.isFinite(cellSize) || cellSize <= 0) {
      throw new RangeError(`DynamicInfluence cellSize must be a positive finite number, got ${cellSize}`);
    }
    this.cellSize = cellSize;
    this.deathDecayTau = Math.max(1e-3, options.deathDecayTau ?? 30);
    this.normalPeriodTicks = Math.max(2, Math.floor(options.normalPeriodTicks ?? 20));
    this.largePeriodTicks = Math.max(2, Math.floor(options.largePeriodTicks ?? 40));
    this.largeMatchThreshold = Math.max(1, Math.floor(options.largeMatchThreshold ?? 20));
  }

  /**
   * Ensure team layers are allocated to match `(worldWidth, worldHeight)`.
   */
  ensureSize(worldWidth: number, worldHeight: number): [TeamInfluenceLayers, TeamInfluenceLayers] {
    const cols = Math.max(1, Math.ceil(worldWidth / this.cellSize));
    const rows = Math.max(1, Math.ceil(worldHeight / this.cellSize));
    const n = cols * rows;
    if (!this.layers || this.cols !== cols || this.rows !== rows) {
      this.cols = cols;
      this.rows = rows;
      this.layers = [makeLayers(n), makeLayers(n)];
      this.lastUpdateAt = [-1, -1];
    }
    return this.layers;
  }

  /** Retrieve the current influence layers for `team`. */
  getTeamLayers(team: TeamId, worldWidth: number, worldHeight: number): TeamInfluenceLayers {
    return this.ensureSize(worldWidth, worldHeight)[team];
  }

  /**
   * Reset all accumulated heat and tracking state.
   */
  reset(): void {
    this.layers = null;
    this.lastUpdateAt = [-1, -1];
    this.unitDeaths.clear();
  }

  /**
   * Detect friendly deaths and add heat solely to the fallen unit's team layer.
   * Automatically prunes tracked IDs that are no longer present in `units`.
   */
  recordDeaths(units: readonly UnitSnapshot[], worldWidth: number, worldHeight: number): void {
    const both = this.ensureSize(worldWidth, worldHeight);
    const { cols, rows, cellSize } = this;
    const seen = new Set<number>();

    for (const u of units) {
      if (u.benched) continue;
      seen.add(u.id);
      const prev = this.unitDeaths.get(u.id);
      if (prev) {
        const died = (prev.alive && !u.alive) || u.deaths > prev.deaths;
        if (died) {
          const c = clamp(Math.floor(u.x / cellSize), 0, cols - 1);
          const r = clamp(Math.floor(u.y / cellSize), 0, rows - 1);
          const heat = both[u.team].deathHeat;
          heat[r * cols + c] += 1.0;
          for (let k = 0; k < 4; k++) {
            const cc = c + DIRS_8[k][0];
            const rr = r + DIRS_8[k][1];
            if (cc >= 0 && rr >= 0 && cc < cols && rr < rows) {
              heat[rr * cols + cc] += 0.3;
            }
          }
        }
        prev.alive = u.alive;
        prev.deaths = u.deaths;
      } else {
        this.unitDeaths.set(u.id, { alive: u.alive, deaths: u.deaths });
      }
    }

    for (const id of this.unitDeaths.keys()) {
      if (!seen.has(id)) this.unitDeaths.delete(id);
    }
  }

  /**
   * Number of unit IDs currently tracked for death-event edge detection.
   */
  get trackedUnitCount(): number {
    return this.unitDeaths.size;
  }

  /**
   * Staggered team update schedule: team 0 updates at `tickNo % period === 0`,
   * team 1 updates half a period later so frame spikes stay halved.
   */
  maybeUpdate(
    ctx: InfluenceUpdateContext,
    tickNo: number,
    perTeam: number,
    worldWidth: number,
    worldHeight: number,
  ): void {
    this.recordDeaths(ctx.units, worldWidth, worldHeight);
    const period = Math.max(2, perTeam >= this.largeMatchThreshold ? this.largePeriodTicks : this.normalPeriodTicks);
    const half = period >> 1;
    if (tickNo % period === 0) this.updateTeam(ctx, 0, worldWidth, worldHeight);
    if (tickNo % period === half) this.updateTeam(ctx, 1, worldWidth, worldHeight);
  }

  /**
   * Recompute one team's influence layers strictly from visible entities.
   */
  updateTeam(
    ctx: InfluenceUpdateContext,
    team: TeamId,
    worldWidth: number,
    worldHeight: number,
  ): void {
    const both = this.ensureSize(worldWidth, worldHeight);
    const layer = both[team];
    const { cols, rows, cellSize } = this;
    const n = cols * rows;

    const prevT = this.lastUpdateAt[team];
    const dt = prevT >= 0 ? Math.max(0, ctx.time - prevT) : 0;
    this.lastUpdateAt[team] = ctx.time;
    if (dt > 0) {
      const decay = Math.exp(-dt / this.deathDecayTau);
      for (let i = 0; i < n; i++) layer.deathHeat[i] *= decay;
    }

    layer.allyForce.fill(0);
    layer.foeForce.fill(0);
    layer.towerThreat.fill(0);
    layer.hazard.fill(0);

    const splat = (arr: Float32Array, x: number, y: number, value: number): void => {
      const c = clamp(Math.floor(x / cellSize), 0, cols - 1);
      const r = clamp(Math.floor(y / cellSize), 0, rows - 1);
      for (let dr = -1; dr <= 1; dr++) {
        const rr = r + dr;
        if (rr < 0 || rr >= rows) continue;
        for (let dc = -1; dc <= 1; dc++) {
          const cc = c + dc;
          if (cc < 0 || cc >= cols) continue;
          arr[rr * cols + cc] += dr === 0 && dc === 0 ? value : value * 0.5;
        }
      }
    };

    for (const u of ctx.units) {
      if (!u.alive || u.benched) continue;
      const hpScale = u.maxHp > 0 ? 0.4 + 0.6 * clamp(u.hp / u.maxHp, 0, 1) : 1;
      const base = u.isHeavy ? 2.0 : 1.0;
      if (u.team === team) {
        splat(layer.allyForce, u.x, u.y, base * hpScale);
      } else if (ctx.visibility.isUnitVisibleToTeam(team, u)) {
        splat(layer.foeForce, u.x, u.y, base * hpScale);
      }
    }

    for (const t of ctx.towers) {
      if (!t.active || t.team === team) continue;
      if (!ctx.visibility.canTeamSee(team, t.x, t.y)) continue;
      const rad = Math.max(1, t.radius);
      const rCells = Math.ceil(rad / cellSize);
      const bc = clamp(Math.floor(t.x / cellSize), 0, cols - 1);
      const br = clamp(Math.floor(t.y / cellSize), 0, rows - 1);
      for (let dr = -rCells; dr <= rCells; dr++) {
        const rr = br + dr;
        if (rr < 0 || rr >= rows) continue;
        for (let dc = -rCells; dc <= rCells; dc++) {
          const cc = bc + dc;
          if (cc < 0 || cc >= cols) continue;
          const cx = (cc + 0.5) * cellSize;
          const cy = (rr + 0.5) * cellSize;
          const d = Math.hypot(cx - t.x, cy - t.y);
          if (d <= rad) {
            const weight = t.strength * clamp(1 - (d / rad) * 0.75, 0.25, 1);
            const idx = rr * cols + cc;
            if (weight > layer.towerThreat[idx]) layer.towerThreat[idx] = weight;
          }
        }
      }
    }

    if (ctx.terrain?.isHazard) {
      for (let r = 0; r < rows; r++) {
        const y = (r + 0.5) * cellSize;
        for (let c = 0; c < cols; c++) {
          const x = (c + 0.5) * cellSize;
          if (ctx.terrain.isHazard(x, y, ctx.time)) {
            layer.hazard[r * cols + c] = 10.0;
          }
        }
      }
    }

    if (ctx.hazards) {
      for (const h of ctx.hazards) {
        if (h.team !== undefined && h.team === team) continue;
        if (h.visibleToAll === false && h.team !== team) continue;
        const rad = Math.max(1, h.radius);
        const rCells = Math.ceil(rad / cellSize);
        const hc = clamp(Math.floor(h.x / cellSize), 0, cols - 1);
        const hr = clamp(Math.floor(h.y / cellSize), 0, rows - 1);
        for (let dr = -rCells; dr <= rCells; dr++) {
          const rr = hr + dr;
          if (rr < 0 || rr >= rows) continue;
          for (let dc = -rCells; dc <= rCells; dc++) {
            const cc = hc + dc;
            if (cc < 0 || cc >= cols) continue;
            const cx = (cc + 0.5) * cellSize;
            const cy = (rr + 0.5) * cellSize;
            if (Math.hypot(cx - h.x, cy - h.y) <= rad) {
              const idx = rr * cols + cc;
              if (h.severity > layer.hazard[idx]) layer.hazard[idx] = h.severity;
            }
          }
        }
      }
    }
  }

  /** Sample an influence array at world coordinates `(x, y)`. */
  sample(arr: Float32Array, x: number, y: number): number {
    if (this.cols <= 0 || this.rows <= 0) return 0;
    const c = clamp(Math.floor(x / this.cellSize), 0, this.cols - 1);
    const r = clamp(Math.floor(y / this.cellSize), 0, this.rows - 1);
    return arr[r * this.cols + c] ?? 0;
  }
}
