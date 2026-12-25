import { clamp, type TacticalRole, type TeamId, type TerrainQuery, type Vec2 } from '../types.js';
import { DynamicInfluence, type TeamInfluenceLayers } from './influenceMap.js';
import { DIRS_8, type TerrainGrid } from './terrainGrid.js';

export const TACTICAL_REPLAN_MIN = 2.0;
export const TACTICAL_REPLAN_MAX = 4.0;
export const PATH_HYSTERESIS_RATIO = 0.2;

export interface RoleWeights {
  /** Threat avoidance weight (foe force, towers, death heat). */
  alpha: number;
  /** Terrain/formation affinity weight (cover, elevation, concealment, ally presence). */
  beta: number;
  /** Uphill elevation climb penalty weight. */
  gamma: number;
}

/**
 * Neutral demonstration role cost weights balancing direct pushing vs. high-ground/flank routing.
 * Calibrate these values for your own game's combat pacing and map scale.
 */
export const DEFAULT_ROLE_WEIGHTS: Record<TacticalRole, RoleWeights> = {
  frontline: { alpha: 0.25, beta: 0.25, gamma: 0.1 },
  ranged: { alpha: 0.5, beta: 0.5, gamma: 0.2 },
  skirmisher: { alpha: 1.0, beta: 0.6, gamma: 0.1 },
  logistics: { alpha: 1.25, beta: 0.5, gamma: 0.25 },
};

const MIN_STEP_MULT = 0.5;

export interface TacticalPathResult {
  pts: [number, number][];
  cost: number;
}

export interface TacticalRouterOptions {
  /** Optional custom role weights overriding defaults. */
  roleWeights?: Partial<Record<TacticalRole, RoleWeights>>;
  /** Optional pre-configured influence map instance. */
  influence?: DynamicInfluence;
  /** Hysteresis threshold fraction [0..1] preventing frequent path flipping (default: 0.2). */
  hysteresisRatio?: number;
  /** Max replans per tick when perTeam < largeMatchThreshold (default: 4). */
  normalBudget?: number;
  /** Max replans per tick when perTeam >= largeMatchThreshold (default: 6). */
  largeBudget?: number;
  /** Team size threshold switching to `largeBudget` (default: 20). */
  largeMatchThreshold?: number;
}

/**
 * Zero-GC tactical pathfinder using preallocated TypedArray scratch buffers and a binary
 * min-heap with O(log n) decrease-key. Combines static terrain features with dynamic
 * team-visible influence layers, role weights, path hysteresis, and per-tick budgets.
 */
export class TacticalRouter {
  readonly influence: DynamicInfluence;
  readonly roleWeights: Record<TacticalRole, RoleWeights>;
  readonly hysteresisRatio: number;
  readonly normalBudget: number;
  readonly largeBudget: number;
  readonly largeMatchThreshold: number;

  budgetLeft = Infinity;

  private cap = 0;
  private gScore = new Float32Array(0);
  private fScore = new Float32Array(0);
  private cameFrom = new Int32Array(0);
  private closed = new Uint8Array(0);
  private heapIdx = new Int32Array(0);
  private heapF = new Float32Array(0);
  private heapPos = new Int32Array(0);
  private pathIdx = new Int32Array(0);
  private heapSize = 0;

  constructor(options: TacticalRouterOptions = {}) {
    this.influence = options.influence ?? new DynamicInfluence();
    const merged: Record<TacticalRole, RoleWeights> = {
      frontline: { ...DEFAULT_ROLE_WEIGHTS.frontline },
      ranged: { ...DEFAULT_ROLE_WEIGHTS.ranged },
      skirmisher: { ...DEFAULT_ROLE_WEIGHTS.skirmisher },
      logistics: { ...DEFAULT_ROLE_WEIGHTS.logistics },
    };
    if (options.roleWeights) {
      for (const role of Object.keys(merged) as TacticalRole[]) {
        const override = options.roleWeights[role];
        if (override !== undefined) {
          merged[role] = { ...override };
        }
      }
    }
    this.roleWeights = merged;
    this.hysteresisRatio = clamp(options.hysteresisRatio ?? PATH_HYSTERESIS_RATIO, 0, 1);
    this.normalBudget = Math.max(1, Math.floor(options.normalBudget ?? 4));
    this.largeBudget = Math.max(1, Math.floor(options.largeBudget ?? 6));
    this.largeMatchThreshold = Math.max(1, Math.floor(options.largeMatchThreshold ?? 20));
  }

  private ensureScratch(n: number): void {
    if (this.cap >= n) return;
    this.cap = n;
    this.gScore = new Float32Array(n);
    this.fScore = new Float32Array(n);
    this.cameFrom = new Int32Array(n);
    this.closed = new Uint8Array(n);
    this.heapIdx = new Int32Array(n);
    this.heapF = new Float32Array(n);
    this.heapPos = new Int32Array(n);
    this.pathIdx = new Int32Array(n);
  }

  /** Refill the per-tick replan budget at the start of each simulation tick. */
  beginTick(perTeam: number): void {
    this.budgetLeft = perTeam >= this.largeMatchThreshold ? this.largeBudget : this.normalBudget;
  }

  /** Consume one replanning slot if budget remains. */
  consumeBudget(): boolean {
    if (this.budgetLeft <= 0) return false;
    if (Number.isFinite(this.budgetLeft)) this.budgetLeft--;
    return true;
  }

  /** Deterministic staggered replan interval in [TACTICAL_REPLAN_MIN, TACTICAL_REPLAN_MAX]. */
  replanIntervalFor(unitId: number): number {
    const spanMs = Math.round((TACTICAL_REPLAN_MAX - TACTICAL_REPLAN_MIN) * 1000) + 1;
    const h = (Math.imul((unitId | 0) + 1, 2654435761) >>> 0) % spanMs;
    return TACTICAL_REPLAN_MIN + h / 1000;
  }

  /**
   * Decide whether a newly planned path beats an existing cached path enough to switch.
   */
  shouldReplacePath(oldCost: number, newCost: number): boolean {
    if (!Number.isFinite(oldCost)) return Number.isFinite(newCost);
    return newCost <= oldCost * (1 - this.hysteresisRatio);
  }

  private nearestWalkableCell(grid: TerrainGrid, x: number, y: number): [number, number] {
    const c0 = clamp(Math.floor(x / grid.cellSize), 0, grid.cols - 1);
    const r0 = clamp(Math.floor(y / grid.cellSize), 0, grid.rows - 1);
    if (grid.walkable[r0 * grid.cols + c0]) return [c0, r0];
    for (let rad = 1; rad <= 6; rad++) {
      let bestC = -1;
      let bestR = -1;
      let bestD2 = Infinity;
      for (let dr = -rad; dr <= rad; dr++) {
        const rr = r0 + dr;
        if (rr < 0 || rr >= grid.rows) continue;
        for (let dc = -rad; dc <= rad; dc++) {
          const cc = c0 + dc;
          if (cc < 0 || cc >= grid.cols) continue;
          const idx = rr * grid.cols + cc;
          if (!grid.walkable[idx]) continue;
          const d2 = (grid.cellX[idx] - x) ** 2 + (grid.cellY[idx] - y) ** 2;
          if (d2 < bestD2) {
            bestD2 = d2;
            bestC = cc;
            bestR = rr;
          }
        }
      }
      if (bestC >= 0) return [bestC, bestR];
    }
    return [c0, r0];
  }

  private stepMult(
    grid: TerrainGrid,
    layers: TeamInfluenceLayers,
    fromIdx: number,
    toIdx: number,
    toC: number,
    toR: number,
    gc: number,
    gr: number,
    role: TacticalRole,
    weight: number,
    alphaScale: number,
  ): number {
    const rw = this.roleWeights[role];
    const alpha = rw.alpha * weight * alphaScale;
    const beta = rw.beta * weight;
    const gamma = rw.gamma * weight;

    // Attenuate foe/tower threat adjacent to goal so units can always finish approaching a target
    const nearGoal = Math.abs(toC - gc) <= 1 && Math.abs(toR - gr) <= 1;
    const foe = nearGoal ? 0 : layers.foeForce[toIdx];
    const tower = nearGoal ? 0 : layers.towerThreat[toIdx];
    const risk = clamp(
      0.5 * foe + 1.0 * tower + 0.5 * layers.deathHeat[toIdx] - 0.25 * layers.allyForce[toIdx],
      0,
      3.0,
    );

    const rise = Math.max(0, grid.groundH[toIdx] - grid.groundH[fromIdx]);
    const slopeCost = clamp(rise / 100, 0, 1);

    let affinity = 0;
    if (role === 'frontline') {
      affinity = 0.6 * (1 - grid.choke[toIdx]) + 0.4 * clamp(layers.allyForce[toIdx] * 0.4, 0, 1);
    } else if (role === 'ranged') {
      affinity = 0.5 * Math.max(0, grid.elevAdv[toIdx]) + 0.5 * grid.cover[toIdx];
    } else if (role === 'skirmisher') {
      affinity = 0.5 * (1 - grid.sightExposure[toIdx]) + 0.3 * grid.cover[toIdx] + 0.2 * grid.choke[toIdx];
    } else {
      affinity = 0.5 * clamp(layers.allyForce[toIdx] * 0.4, 0, 1) + 0.5 * (1 - grid.sightExposure[toIdx]);
    }

    const mult = 1 + layers.hazard[toIdx] + alpha * risk + gamma * slopeCost - beta * affinity;
    return mult < MIN_STEP_MULT ? MIN_STEP_MULT : mult;
  }

  private heapPushOrDecrease(node: number, f: number): void {
    let k = this.heapPos[node];
    if (k < 0) {
      k = this.heapSize++;
      this.heapIdx[k] = node;
      this.heapF[k] = f;
      this.heapPos[node] = k;
    } else {
      if (f >= this.heapF[k]) return;
      this.heapF[k] = f;
    }
    while (k > 0) {
      const p = (k - 1) >> 1;
      if (this.heapF[p] <= this.heapF[k]) break;
      const pNode = this.heapIdx[p];
      const kNode = this.heapIdx[k];
      this.heapIdx[p] = kNode;
      this.heapIdx[k] = pNode;
      const pf = this.heapF[p];
      this.heapF[p] = this.heapF[k];
      this.heapF[k] = pf;
      this.heapPos[kNode] = p;
      this.heapPos[pNode] = k;
      k = p;
    }
  }

  private heapPop(): number {
    const top = this.heapIdx[0];
    this.heapPos[top] = -1;
    const lastIdx = --this.heapSize;
    if (lastIdx > 0) {
      const lastNode = this.heapIdx[lastIdx];
      const lastF = this.heapF[lastIdx];
      this.heapIdx[0] = lastNode;
      this.heapF[0] = lastF;
      this.heapPos[lastNode] = 0;
      let k = 0;
      for (;;) {
        const l = 2 * k + 1;
        const r = l + 1;
        let m = k;
        if (l < lastIdx && this.heapF[l] < this.heapF[m]) m = l;
        if (r < lastIdx && this.heapF[r] < this.heapF[m]) m = r;
        if (m === k) break;
        const mNode = this.heapIdx[m];
        const kNode = this.heapIdx[k];
        this.heapIdx[m] = kNode;
        this.heapIdx[k] = mNode;
        const mf = this.heapF[m];
        this.heapF[m] = this.heapF[k];
        this.heapF[k] = mf;
        this.heapPos[kNode] = m;
        this.heapPos[mNode] = k;
        k = m;
      }
    }
    return top;
  }

  /**
   * Plan a role-weighted tactical path using zero-GC TypedArray Min-Heap A*.
   */
  plan(
    grid: TerrainGrid,
    team: TeamId,
    role: TacticalRole,
    sx: number,
    sy: number,
    gx: number,
    gy: number,
    weight = 1,
    alphaScale = 1,
  ): TacticalPathResult {
    if (!Number.isFinite(sx) || !Number.isFinite(sy) || !Number.isFinite(gx) || !Number.isFinite(gy)) {
      return { pts: [], cost: Infinity };
    }
    const { cols } = grid;
    const n = grid.cellCount;
    this.ensureScratch(n);

    const [sc, sr] = this.nearestWalkableCell(grid, sx, sy);
    const [gc, gr] = this.nearestWalkableCell(grid, gx, gy);
    const start = sr * cols + sc;
    const goal = gr * cols + gc;

    if (start === goal) {
      return { pts: [[gx, gy]], cost: Math.hypot(gx - sx, gy - sy) / grid.cellSize };
    }

    const { gScore, fScore, cameFrom, closed, heapPos } = this;
    gScore.fill(Infinity, 0, n);
    fScore.fill(Infinity, 0, n);
    cameFrom.fill(-1, 0, n);
    closed.fill(0, 0, n);
    heapPos.fill(-1, 0, n);
    this.heapSize = 0;

    const layers = this.influence.getTeamLayers(team, grid.worldWidth, grid.worldHeight);
    const heuristic = (c: number, r: number): number => {
      const dc = Math.abs(c - gc);
      const dr = Math.abs(r - gr);
      return (Math.max(dc, dr) + 0.41421356 * Math.min(dc, dr)) * MIN_STEP_MULT;
    };

    gScore[start] = 0;
    fScore[start] = heuristic(sc, sr);
    this.heapPushOrDecrease(start, fScore[start]);

    let found = false;
    while (this.heapSize > 0) {
      const cur = this.heapPop();
      if (cur === goal) {
        found = true;
        break;
      }
      if (closed[cur]) continue;
      closed[cur] = 1;

      const c = cur % cols;
      const r = Math.floor(cur / cols);
      const gCur = gScore[cur];
      const edgeMask = grid.adjMask[cur];

      for (let k = 0; k < 8; k++) {
        if ((edgeMask & (1 << k)) === 0) continue;
        const [dc, dr, stepDist] = DIRS_8[k];
        const cc = c + dc;
        const rr = r + dr;
        const nxt = rr * cols + cc;
        if (closed[nxt]) continue;
        const ng = gCur + stepDist * this.stepMult(grid, layers, cur, nxt, cc, rr, gc, gr, role, weight, alphaScale);
        if (ng < gScore[nxt]) {
          cameFrom[nxt] = cur;
          gScore[nxt] = ng;
          const nf = ng + heuristic(cc, rr);
          fScore[nxt] = nf;
          this.heapPushOrDecrease(nxt, nf);
        }
      }
    }

    if (!found) {
      return { pts: [[gx, gy]], cost: Infinity };
    }

    let len = 0;
    for (let cur = goal; cur !== start && cur >= 0; cur = cameFrom[cur]) {
      this.pathIdx[len++] = cur;
    }
    const pts: [number, number][] = [];
    for (let k = len - 1; k >= 1; k--) {
      const idx = this.pathIdx[k];
      pts.push([grid.cellX[idx], grid.cellY[idx]]);
    }
    pts.push([gx, gy]);

    return { pts, cost: gScore[goal] };
  }

  /**
   * Re-evaluate a cached path's remaining cost under the latest influence layers.
   * Returns Infinity if any cell is blocked or the unit drifted far off the path head.
   */
  evaluatePathCost(
    grid: TerrainGrid,
    team: TeamId,
    role: TacticalRole,
    pts: readonly [number, number][],
    sx: number,
    sy: number,
    gx: number,
    gy: number,
    weight = 1,
    alphaScale = 1,
  ): number {
    if (!pts.length) return Infinity;
    const { cols, rows, cellSize } = grid;
    const layers = this.influence.getTeamLayers(team, grid.worldWidth, grid.worldHeight);
    const [sc, sr] = this.nearestWalkableCell(grid, sx, sy);
    const [gc, gr] = this.nearestWalkableCell(grid, gx, gy);

    let prevC = sc;
    let prevR = sr;
    let prevIdx = prevR * cols + prevC;
    let total = 0;

    for (let i = 0; i < pts.length; i++) {
      const [px, py] = pts[i];
      const cc = clamp(Math.floor(px / cellSize), 0, cols - 1);
      const rr = clamp(Math.floor(py / cellSize), 0, rows - 1);
      const nextIdx = rr * cols + cc;
      if (!grid.walkable[nextIdx]) return Infinity;
      const dc = cc - prevC;
      const dr = rr - prevR;
      if (i === 0 && (Math.abs(dc) > 2 || Math.abs(dr) > 2)) return Infinity;
      const stepDist = Math.hypot(dc, dr);
      if (stepDist > 0) {
        total += stepDist * this.stepMult(grid, layers, prevIdx, nextIdx, cc, rr, gc, gr, role, weight, alphaScale);
      }
      prevC = cc;
      prevR = rr;
      prevIdx = nextIdx;
    }
    return total;
  }

  /**
   * Select a smooth lookahead point along `pts` without cutting through hazards or sacrificing
   * high-ground/cover detours.
   */
  lookaheadPoint(
    grid: TerrainGrid,
    terrain: Pick<TerrainQuery, 'isSegmentBlocked'>,
    team: TeamId,
    role: TacticalRole,
    pts: readonly [number, number][],
    ux: number,
    uy: number,
    gx: number,
    gy: number,
    weight = 1,
    alphaScale = 1,
  ): [number, number] {
    if (pts.length <= 1) return pts[0];
    const { cols, rows, cellSize } = grid;
    const layers = this.influence.getTeamLayers(team, grid.worldWidth, grid.worldHeight);
    const [gc, gr] = this.nearestWalkableCell(grid, gx, gy);

    const sc = clamp(Math.floor(ux / cellSize), 0, cols - 1);
    const sr = clamp(Math.floor(uy / cellSize), 0, rows - 1);
    let prevC = sc;
    let prevR = sr;
    let prevX = ux;
    let prevY = uy;
    let subpathCost = 0;
    let best: [number, number] = pts[0];

    const maxK = Math.min(pts.length - 1, 5);
    for (let k = 0; k <= maxK; k++) {
      const [px, py] = pts[k];
      const cc = clamp(Math.floor(px / cellSize), 0, cols - 1);
      const rr = clamp(Math.floor(py / cellSize), 0, rows - 1);
      const fromIdx = prevR * cols + prevC;
      const toIdx = rr * cols + cc;
      const hopDist = Math.hypot(px - prevX, py - prevY) / cellSize;
      if (hopDist > 0) {
        subpathCost += hopDist * this.stepMult(grid, layers, fromIdx, toIdx, cc, rr, gc, gr, role, weight, alphaScale);
      }
      prevC = cc;
      prevR = rr;
      prevX = px;
      prevY = py;
      if (k === 0) continue;

      const directDist = Math.hypot(px - ux, py - uy);
      if (directDist > 500) break;
      if (terrain.isSegmentBlocked(ux, uy, px, py, 20)) break;

      const steps = Math.max(2, Math.ceil(directDist / (cellSize * 0.75)));
      const segStep = (directDist / cellSize) / steps;
      let segCost = 0;
      let blocked = false;
      let sPrevIdx = sr * cols + sc;
      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        const sx = ux + (px - ux) * t;
        const sy = uy + (py - uy) * t;
        const tc = clamp(Math.floor(sx / cellSize), 0, cols - 1);
        const tr = clamp(Math.floor(sy / cellSize), 0, rows - 1);
        const tIdx = tr * cols + tc;
        if (!grid.walkable[tIdx] || layers.hazard[tIdx] > 0) {
          blocked = true;
          break;
        }
        segCost += segStep * this.stepMult(grid, layers, sPrevIdx, tIdx, tc, tr, gc, gr, role, weight, alphaScale);
        sPrevIdx = tIdx;
      }
      if (blocked) break;
      if (segCost <= subpathCost * 1.05) {
        best = [px, py];
      } else {
        break;
      }
    }
    return best;
  }

  /**
   * Compute a dynamic lane-spread macro push anchor between arbitrary `(ownBase, enemyBase)` points.
   */
  dynamicPushGoal(
    grid: TerrainGrid,
    ownBase: Vec2,
    enemyBase: Vec2,
    unitPos: Vec2,
    lane: 'center' | 'north' | 'south' | 'upper' | 'lower' = 'center',
  ): [number, number] {
    const dx = enemyBase.x - ownBase.x;
    const dy = enemyBase.y - ownBase.y;
    const dist = Math.hypot(dx, dy) || 1;
    const fx = dx / dist;
    const fy = dy / dist;
    const prog = ((unitPos.x - ownBase.x) * fx + (unitPos.y - ownBase.y) * fy) / dist;
    if (prog >= 0.65 || dist <= 900) return [enemyBase.x, enemyBase.y];

    const latSign = lane === 'north' ? 1 : lane === 'south' ? -1 : lane === 'upper' ? 0.55 : lane === 'lower' ? -0.55 : 0;
    const targetProg = clamp(prog + 0.35, 0.35, 0.72);
    const maxOffset = Math.min(480, Math.min(grid.worldWidth, grid.worldHeight) * 0.22);
    const gx = clamp(ownBase.x + dx * targetProg - fy * latSign * maxOffset, grid.cellSize, grid.worldWidth - grid.cellSize);
    const gy = clamp(ownBase.y + dy * targetProg + fx * latSign * maxOffset, grid.cellSize, grid.worldHeight - grid.cellSize);
    const [wc, wr] = this.nearestWalkableCell(grid, gx, gy);
    const idx = wr * grid.cols + wc;
    return [grid.cellX[idx], grid.cellY[idx]];
  }
}
