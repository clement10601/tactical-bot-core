import { clamp, distToSegment, type TerrainQuery, type WallSegment } from '../types.js';

export const DEFAULT_TACTICAL_CELL_SIZE = 100;

export const DIRS_8: readonly (readonly [number, number, number])[] = [
  [1, 0, 1],
  [-1, 0, 1],
  [0, 1, 1],
  [0, -1, 1],
  [1, 1, Math.SQRT2],
  [1, -1, Math.SQRT2],
  [-1, 1, Math.SQRT2],
  [-1, -1, Math.SQRT2],
];

/**
 * Neutral demonstration baselines for static terrain feature baking.
 * Calibrate these distances and margins to match your game's unit scale.
 */
const DEFAULT_CLEARANCE = 20;
const DEFAULT_MAX_SLOPE_TAN = 1.0; // 45 degrees
const ELEV_NEIGHBOR_RADIUS = 250;
const COVER_RADIUS = 150;
const SIGHT_EXPOSURE_DIST = 300;
const SIGHT_RAY_STEPS = 8;
const SHOT_CLEARANCE = 20;

/**
 * Baked static tactical feature grid aligned to `cellSize`.
 * Precomputes walkability, thin-wall-safe 8-neighbor adjacency, elevation advantage,
 * cover, chokepoint density, and static sight exposure.
 */
export interface TerrainGrid {
  readonly cellSize: number;
  readonly mapVersion: number;
  readonly obstacleKey: string;
  readonly worldWidth: number;
  readonly worldHeight: number;
  readonly cols: number;
  readonly rows: number;
  readonly cellCount: number;
  readonly walkable: Uint8Array;
  readonly adjMask: Uint8Array;
  readonly elevAdv: Float32Array;
  readonly cover: Float32Array;
  readonly choke: Float32Array;
  readonly sightExposure: Float32Array;
  readonly groundH: Float32Array;
  readonly cellX: Float32Array;
  readonly cellY: Float32Array;
}

export interface TerrainGridOptions {
  /** Grid cell width/height in world units (default: 100). */
  cellSize?: number;
  /** Clearance margin kept away from walls and map boundaries (default: 20). */
  clearance?: number;
}

function distToEllipse(
  x: number,
  y: number,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  rot = 0,
): number {
  const dx = x - cx;
  const dy = y - cy;
  const c = Math.cos(-rot);
  const s = Math.sin(-rot);
  const lx = dx * c - dy * s;
  const ly = dx * s + dy * c;
  const norm = Math.hypot(lx / Math.max(1, rx), ly / Math.max(1, ry));
  return (norm - 1) * Math.min(rx, ry);
}

function segmentClearOfWalls(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  walls: readonly WallSegment[],
  pad: number,
): boolean {
  const steps = Math.max(2, Math.ceil(Math.hypot(bx - ax, by - ay) / 18));
  for (let s = 1; s < steps; s++) {
    const t = s / steps;
    const px = ax + (bx - ax) * t;
    const py = ay + (by - ay) * t;
    for (const w of walls) {
      if (distToSegment(px, py, w.x1, w.y1, w.x2, w.y2) < w.radius + pad) return false;
    }
  }
  return true;
}

/**
 * Bake a static `TerrainGrid` from an engine-agnostic `TerrainQuery`.
 */
export function buildTerrainGrid(
  terrain: TerrainQuery,
  options: TerrainGridOptions = {},
): TerrainGrid {
  const cellSize = options.cellSize ?? DEFAULT_TACTICAL_CELL_SIZE;
  if (!Number.isFinite(cellSize) || cellSize <= 0) {
    throw new RangeError(`TerrainGrid cellSize must be a positive finite number, got ${cellSize}`);
  }
  const clearance = options.clearance ?? DEFAULT_CLEARANCE;
  const maxSlopeTan = terrain.maxWalkSlopeTan ?? DEFAULT_MAX_SLOPE_TAN;

  const cols = Math.max(1, Math.ceil(terrain.width / cellSize));
  const rows = Math.max(1, Math.ceil(terrain.height / cellSize));
  const n = cols * rows;

  const walkable = new Uint8Array(n);
  const adjMask = new Uint8Array(n);
  const elevAdv = new Float32Array(n);
  const cover = new Float32Array(n);
  const choke = new Float32Array(n);
  const sightExposure = new Float32Array(n);
  const groundH = new Float32Array(n);
  const cellX = new Float32Array(n);
  const cellY = new Float32Array(n);

  const pointWalkable = (x: number, y: number): boolean => {
    if (terrain.outsideBounds(x, y) >= -clearance) return false;
    for (const w of terrain.walls) {
      if (distToSegment(x, y, w.x1, w.y1, w.x2, w.y2) < w.radius + clearance * 0.88) return false;
    }
    for (const o of terrain.obstacles) {
      if (Math.hypot(x - o.x, y - o.y) < o.radius + clearance * 0.45) return false;
    }
    return terrain.slopeAt(x, y) <= maxSlopeTan * 1.05;
  };

  // 1. Sub-cell walkability (center + 4 quadrants keeps narrow bridges navigable)
  const subOffsets = [
    [0.5, 0.5],
    [0.25, 0.25],
    [0.75, 0.25],
    [0.25, 0.75],
    [0.75, 0.75],
  ] as const;

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c;
      const cx = (c + 0.5) * cellSize;
      const cy = (r + 0.5) * cellSize;
      groundH[idx] = terrain.groundHeight(cx, cy);
      cellX[idx] = cx;
      cellY[idx] = cy;
      for (const [ox, oy] of subOffsets) {
        const px = (c + ox) * cellSize;
        const py = (r + oy) * cellSize;
        if (pointWalkable(px, py)) {
          walkable[idx] = 1;
          cellX[idx] = px;
          cellY[idx] = py;
          break;
        }
      }
    }
  }

  // 2. 8-neighbor edge passability mask (blocks tunneling through thin walls < cellSize)
  const edgePad = clearance * 0.72;
  const localWalls: WallSegment[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c;
      if (!walkable[idx]) continue;
      const ax = cellX[idx];
      const ay = cellY[idx];
      localWalls.length = 0;
      const reach = cellSize * 1.6 + edgePad;
      for (const w of terrain.walls) {
        const m = w.radius + reach;
        if (
          ax < Math.min(w.x1, w.x2) - m ||
          ax > Math.max(w.x1, w.x2) + m ||
          ay < Math.min(w.y1, w.y2) - m ||
          ay > Math.max(w.y1, w.y2) + m
        ) {
          continue;
        }
        localWalls.push(w);
      }
      let mask = 0;
      for (let k = 0; k < 8; k++) {
        const [dc, dr] = DIRS_8[k];
        const cc = c + dc;
        const rr = r + dr;
        if (cc < 0 || rr < 0 || cc >= cols || rr >= rows) continue;
        const nxt = rr * cols + cc;
        if (!walkable[nxt]) continue;
        if (dc !== 0 && dr !== 0 && (!walkable[r * cols + cc] || !walkable[rr * cols + c])) continue;
        if (localWalls.length === 0 || segmentClearOfWalls(ax, ay, cellX[nxt], cellY[nxt], localWalls, edgePad)) {
          mask |= 1 << k;
        }
      }
      adjMask[idx] = mask;
    }
  }

  // 3. Optional connected-component pruning from spawn anchors
  const queue = new Int32Array(n);
  if (terrain.spawnAnchors && terrain.spawnAnchors.length > 0) {
    const connected = new Uint8Array(n);
    let qHead = 0;
    let qTail = 0;
    for (const anchor of terrain.spawnAnchors) {
      const sc = clamp(Math.floor(anchor.x / cellSize), 0, cols - 1);
      const sr = clamp(Math.floor(anchor.y / cellSize), 0, rows - 1);
      let seedIdx = sr * cols + sc;
      if (!walkable[seedIdx]) {
        let found = -1;
        for (let rad = 1; rad <= 5 && found < 0; rad++) {
          for (let dr = -rad; dr <= rad && found < 0; dr++) {
            for (let dc = -rad; dc <= rad && found < 0; dc++) {
              const cc = sc + dc;
              const rr = sr + dr;
              if (cc >= 0 && rr >= 0 && cc < cols && rr < rows && walkable[rr * cols + cc]) {
                found = rr * cols + cc;
              }
            }
          }
        }
        if (found >= 0) seedIdx = found;
      }
      if (walkable[seedIdx] && !connected[seedIdx]) {
        connected[seedIdx] = 1;
        queue[qTail++] = seedIdx;
      }
    }
    while (qHead < qTail) {
      const i = queue[qHead++];
      const c = i % cols;
      const r = Math.floor(i / cols);
      const m = adjMask[i];
      for (let k = 0; k < 8; k++) {
        if ((m & (1 << k)) === 0) continue;
        const [dc, dr] = DIRS_8[k];
        const j = (r + dr) * cols + (c + dc);
        if (!walkable[j] || connected[j]) continue;
        connected[j] = 1;
        queue[qTail++] = j;
      }
    }
    if (qTail > 0) {
      for (let i = 0; i < n; i++) {
        if (!connected[i]) {
          walkable[i] = 0;
          adjMask[i] = 0;
        }
      }
    }
  }

  // 4. Chokepoint score via BFS distance transform from blocked/edge cells
  const wallDist = new Int16Array(n).fill(-1);
  let qHead = 0;
  let qTail = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c;
      if (!walkable[idx] || c === 0 || r === 0 || c === cols - 1 || r === rows - 1) {
        wallDist[idx] = walkable[idx] ? 1 : 0;
        queue[qTail++] = idx;
      }
    }
  }
  while (qHead < qTail) {
    const i = queue[qHead++];
    const c = i % cols;
    const r = Math.floor(i / cols);
    const nextD = wallDist[i] + 1;
    for (let k = 0; k < 4; k++) {
      const [dc, dr] = DIRS_8[k];
      const cc = c + dc;
      const rr = r + dr;
      if (cc < 0 || rr < 0 || cc >= cols || rr >= rows) continue;
      const j = rr * cols + cc;
      if (wallDist[j] < 0) {
        wallDist[j] = nextD;
        queue[qTail++] = j;
      }
    }
  }
  for (let i = 0; i < n; i++) {
    choke[i] = walkable[i] ? clamp(1 - (wallDist[i] - 1) / 3, 0, 1) : 1;
  }
  if (terrain.bridges) {
    for (const br of terrain.bridges) {
      const minC = clamp(Math.floor((Math.min(br.x1, br.x2) - br.width * 0.5) / cellSize), 0, cols - 1);
      const maxC = clamp(Math.floor((Math.max(br.x1, br.x2) + br.width * 0.5) / cellSize), 0, cols - 1);
      const minR = clamp(Math.floor((Math.min(br.y1, br.y2) - br.width * 0.5) / cellSize), 0, rows - 1);
      const maxR = clamp(Math.floor((Math.max(br.y1, br.y2) + br.width * 0.5) / cellSize), 0, rows - 1);
      for (let r = minR; r <= maxR; r++) {
        for (let c = minC; c <= maxC; c++) {
          const idx = r * cols + c;
          if (walkable[idx]) choke[idx] = Math.max(choke[idx], 0.8);
        }
      }
    }
  }

  // 5. Elevation advantage, cover, and 8-ray static sight exposure
  const maxNR = Math.ceil(ELEV_NEIGHBOR_RADIUS / cellSize);
  const maxNR2 = ELEV_NEIGHBOR_RADIUS * ELEV_NEIGHBOR_RADIUS;
  const filterPad = SIGHT_EXPOSURE_DIST + cellSize;
  const zones = terrain.concealmentZones ?? [];
  const localObstacles: { x: number; y: number; radius: number }[] = [];

  for (let r = 0; r < rows; r++) {
    const y = (r + 0.5) * cellSize;
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c;
      if (!walkable[idx]) continue;
      const x = (c + 0.5) * cellSize;

      // Relative elevation advantage within neighborhood radius
      let sumH = 0;
      let countH = 0;
      for (let dr = -maxNR; dr <= maxNR; dr++) {
        const rr = r + dr;
        if (rr < 0 || rr >= rows) continue;
        for (let dc = -maxNR; dc <= maxNR; dc++) {
          const cc = c + dc;
          if (cc < 0 || cc >= cols) continue;
          const j = rr * cols + cc;
          if (!walkable[j]) continue;
          const dx = dc * cellSize;
          const dy = dr * cellSize;
          if (dx * dx + dy * dy > maxNR2) continue;
          sumH += groundH[j];
          countH++;
        }
      }
      const avgH = countH > 0 ? sumH / countH : groundH[idx];
      elevAdv[idx] = clamp((groundH[idx] - avgH) / 100, -1, 1);

      // Cover score from concealment zones, obstacles, and solid walls
      let cov = terrain.isConcealed(x, y) ? 0.7 : 0;
      for (const z of zones) {
        const d = distToEllipse(x, y, z.cx, z.cy, z.rx, z.ry, z.rotation ?? 0);
        if (d > 0 && d <= COVER_RADIUS) {
          cov = Math.max(cov, 0.5 * (1 - d / COVER_RADIUS));
        }
      }
      for (const o of terrain.obstacles) {
        const d = Math.hypot(x - o.x, y - o.y) - o.radius;
        if (d <= COVER_RADIUS) {
          cov += 0.5 * clamp(1 - Math.max(0, d) / COVER_RADIUS, 0.2, 1);
        }
      }
      for (const w of terrain.walls) {
        if (w.low) continue;
        const d = distToSegment(x, y, w.x1, w.y1, w.x2, w.y2) - w.radius;
        if (d <= COVER_RADIUS) {
          cov += 0.5 * clamp(1 - Math.max(0, d) / COVER_RADIUS, 0.2, 1);
        }
      }
      cover[idx] = clamp(cov, 0, 1);

      // 8-ray static sight exposure
      if (terrain.isConcealed(x, y)) {
        sightExposure[idx] = 0.2;
      } else {
        localWalls.length = 0;
        for (const w of terrain.walls) {
          if (
            x + filterPad < Math.min(w.x1, w.x2) - w.radius ||
            x - filterPad > Math.max(w.x1, w.x2) + w.radius ||
            y + filterPad < Math.min(w.y1, w.y2) - w.radius ||
            y - filterPad > Math.max(w.y1, w.y2) + w.radius
          ) {
            continue;
          }
          localWalls.push(w);
        }
        localObstacles.length = 0;
        for (const o of terrain.obstacles) {
          if (Math.abs(x - o.x) <= filterPad + o.radius && Math.abs(y - o.y) <= filterPad + o.radius) {
            localObstacles.push(o);
          }
        }
        const z0 = groundH[idx] + 28;
        const sampleGround = (gx: number, gy: number): number => {
          const gc = clamp(Math.floor(gx / cellSize), 0, cols - 1);
          const gr = clamp(Math.floor(gy / cellSize), 0, rows - 1);
          return groundH[gr * cols + gc];
        };
        let clearRays = 0;
        for (let k = 0; k < 8; k++) {
          const [dx, dy, norm] = DIRS_8[k];
          const ex = x + (dx / norm) * SIGHT_EXPOSURE_DIST;
          const ey = y + (dy / norm) * SIGHT_EXPOSURE_DIST;
          const z1 = sampleGround(ex, ey) + 28;
          let blocked = false;
          for (let s = 1; s < SIGHT_RAY_STEPS && !blocked; s++) {
            const t = s / SIGHT_RAY_STEPS;
            const px = x + (ex - x) * t;
            const py = y + (ey - y) * t;
            if (terrain.outsideBounds(px, py) >= 0) {
              blocked = true;
              break;
            }
            const rayZ = z0 + (z1 - z0) * t;
            if (sampleGround(px, py) + 28 - rayZ > SHOT_CLEARANCE) {
              blocked = true;
              break;
            }
            for (const o of localObstacles) {
              if ((px - o.x) ** 2 + (py - o.y) ** 2 < (o.radius + 4) ** 2) {
                blocked = true;
                break;
              }
            }
            if (blocked) break;
            for (const w of localWalls) {
              if (!w.low && distToSegment(px, py, w.x1, w.y1, w.x2, w.y2) < w.radius) {
                blocked = true;
                break;
              }
            }
          }
          if (!blocked) clearRays++;
        }
        sightExposure[idx] = clearRays / 8;
      }
    }
  }

  return {
    cellSize,
    mapVersion: terrain.mapVersion,
    obstacleKey: terrain.obstacleKey,
    worldWidth: terrain.width,
    worldHeight: terrain.height,
    cols,
    rows,
    cellCount: n,
    walkable,
    adjMask,
    elevAdv,
    cover,
    choke,
    sightExposure,
    groundH,
    cellX,
    cellY,
  };
}

/**
 * Cache manager for static `TerrainGrid` instances keyed by `(mapVersion, obstacleKey)`.
 */
export class TerrainGridCache {
  private cachedVersion = -1;
  private grids = new Map<string, TerrainGrid>();

  constructor(private readonly options: TerrainGridOptions = {}) {}

  get(terrain: TerrainQuery): TerrainGrid {
    if (this.cachedVersion !== terrain.mapVersion) {
      this.grids.clear();
      this.cachedVersion = terrain.mapVersion;
    }
    const existing = this.grids.get(terrain.obstacleKey);
    if (existing) return existing;
    const grid = buildTerrainGrid(terrain, this.options);
    this.grids.set(terrain.obstacleKey, grid);
    return grid;
  }

  clear(): void {
    this.grids.clear();
    this.cachedVersion = -1;
  }
}
