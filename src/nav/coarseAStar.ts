import { distToSegment, type TerrainQuery } from '../types.js';

export interface CoarseAStarOptions {
  /** Grid cell size in world units (default: 50). */
  cellSize?: number;
  /** Clearance padding around walls and boundaries in world units (default: 28). */
  clearance?: number;
}

interface CachedGrid {
  cols: number;
  rows: number;
  open: Uint8Array;
}

/**
 * Coarse walkability-grid A* pathfinder with string-pull smoothing and cache keyed by
 * `(mapVersion, obstacleKey)`. Prevents diagonal corner-cutting across blocked cells.
 */
export class CoarseAStar {
  readonly cellSize: number;
  readonly clearance: number;

  private cachedVersion = -1;
  private grids = new Map<string, CachedGrid>();

  constructor(options: CoarseAStarOptions = {}) {
    this.cellSize = options.cellSize ?? 50;
    this.clearance = options.clearance ?? 28;
  }

  /** Drop all cached walkability grids. */
  clearCache(): void {
    this.grids.clear();
    this.cachedVersion = -1;
  }

  private ensureGrid(terrain: TerrainQuery): CachedGrid {
    if (this.cachedVersion !== terrain.mapVersion) {
      this.grids.clear();
      this.cachedVersion = terrain.mapVersion;
    }
    const existing = this.grids.get(terrain.obstacleKey);
    if (existing) return existing;

    const cell = this.cellSize;
    const cols = Math.max(1, Math.ceil(terrain.width / cell));
    const rows = Math.max(1, Math.ceil(terrain.height / cell));
    const open = new Uint8Array(cols * rows);
    const pad = this.clearance;

    for (let r = 0; r < rows; r++) {
      const y = (r + 0.5) * cell;
      for (let c = 0; c < cols; c++) {
        const x = (c + 0.5) * cell;
        let ok = terrain.outsideBounds(x, y) < -pad;
        if (ok) {
          for (const w of terrain.walls) {
            if (distToSegment(x, y, w.x1, w.y1, w.x2, w.y2) < w.radius + pad) {
              ok = false;
              break;
            }
          }
        }
        if (ok) {
          for (const o of terrain.obstacles) {
            if (Math.hypot(x - o.x, y - o.y) < o.radius + pad * 0.5) {
              ok = false;
              break;
            }
          }
        }
        open[r * cols + c] = ok ? 1 : 0;
      }
    }

    const built: CachedGrid = { cols, rows, open };
    this.grids.set(terrain.obstacleKey, built);
    return built;
  }

  private nearestOpen(grid: CachedGrid, c: number, r: number): [number, number] {
    if (grid.open[r * grid.cols + c]) return [c, r];
    for (let rad = 1; rad < 8; rad++) {
      for (let dr = -rad; dr <= rad; dr++) {
        for (let dc = -rad; dc <= rad; dc++) {
          const cc = c + dc;
          const rr = r + dr;
          if (cc >= 0 && rr >= 0 && cc < grid.cols && rr < grid.rows && grid.open[rr * grid.cols + cc]) {
            return [cc, rr];
          }
        }
      }
    }
    return [c, r];
  }

  /**
   * Compute a smoothed path of `[x, y]` waypoints from `(sx, sy)` to `(gx, gy)`.
   */
  findPath(
    terrain: TerrainQuery,
    sx: number,
    sy: number,
    gx: number,
    gy: number,
  ): [number, number][] {
    const grid = this.ensureGrid(terrain);
    const { cols, rows, open } = grid;
    const cell = this.cellSize;

    const toCell = (x: number, y: number): [number, number] => [
      Math.max(0, Math.min(cols - 1, Math.floor(x / cell))),
      Math.max(0, Math.min(rows - 1, Math.floor(y / cell))),
    ];

    const [sc0, sr0] = toCell(sx, sy);
    const [gc0, gr0] = toCell(gx, gy);
    const [sc, sr] = this.nearestOpen(grid, sc0, sr0);
    const [gc, gr] = this.nearestOpen(grid, gc0, gr0);
    const start = sr * cols + sc;
    const goal = gr * cols + gc;

    if (start === goal) return [[gx, gy]];

    const size = cols * rows;
    const g = new Float32Array(size).fill(Infinity);
    const from = new Int32Array(size).fill(-1);
    const closed = new Uint8Array(size);

    const heapF: number[] = [];
    const heapIdx: number[] = [];
    const push = (f: number, idx: number): void => {
      heapF.push(f);
      heapIdx.push(idx);
      let k = heapF.length - 1;
      while (k > 0) {
        const p = (k - 1) >> 1;
        if (heapF[p] <= heapF[k]) break;
        const tf = heapF[p];
        heapF[p] = heapF[k];
        heapF[k] = tf;
        const ti = heapIdx[p];
        heapIdx[p] = heapIdx[k];
        heapIdx[k] = ti;
        k = p;
      }
    };
    const pop = (): number => {
      const top = heapIdx[0];
      const lastF = heapF.pop()!;
      const lastIdx = heapIdx.pop()!;
      if (heapF.length > 0) {
        heapF[0] = lastF;
        heapIdx[0] = lastIdx;
        let k = 0;
        for (;;) {
          const l = 2 * k + 1;
          const r = l + 1;
          let m = k;
          if (l < heapF.length && heapF[l] < heapF[m]) m = l;
          if (r < heapF.length && heapF[r] < heapF[m]) m = r;
          if (m === k) break;
          const tf = heapF[m];
          heapF[m] = heapF[k];
          heapF[k] = tf;
          const ti = heapIdx[m];
          heapIdx[m] = heapIdx[k];
          heapIdx[k] = ti;
          k = m;
        }
      }
      return top;
    };

    const heuristic = (idx: number): number => {
      const dc = Math.abs((idx % cols) - gc);
      const dr = Math.abs(Math.floor(idx / cols) - gr);
      return Math.max(dc, dr) + 0.41421356 * Math.min(dc, dr);
    };

    g[start] = 0;
    push(heuristic(start), start);

    while (heapIdx.length > 0) {
      const cur = pop();
      if (closed[cur]) continue;
      closed[cur] = 1;
      if (cur === goal) break;
      const c = cur % cols;
      const r = Math.floor(cur / cols);
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          if (dr === 0 && dc === 0) continue;
          const cc = c + dc;
          const rr = r + dr;
          if (cc < 0 || rr < 0 || cc >= cols || rr >= rows) continue;
          const nxt = rr * cols + cc;
          if (!open[nxt] || closed[nxt]) continue;
          // Prevent cutting diagonally across a wall corner
          if (dr !== 0 && dc !== 0 && (!open[r * cols + cc] || !open[rr * cols + c])) continue;
          const ng = g[cur] + (dr !== 0 && dc !== 0 ? Math.SQRT2 : 1);
          if (ng < g[nxt]) {
            g[nxt] = ng;
            from[nxt] = cur;
            push(ng + heuristic(nxt), nxt);
          }
        }
      }
    }

    if (from[goal] < 0) return [[gx, gy]];

    const cells: [number, number][] = [];
    for (let i = goal; i !== start && i >= 0; i = from[i]) {
      cells.push([((i % cols) + 0.5) * cell, (Math.floor(i / cols) + 0.5) * cell]);
    }
    cells.reverse();
    cells.push([gx, gy]);

    // String-pull: skip intermediate waypoints with a clear direct line of sight
    const out: [number, number][] = [];
    const pullPad = Math.max(0, this.clearance - 8);
    let ax = sx;
    let ay = sy;
    let k = 0;
    while (k < cells.length) {
      let far = k;
      for (let j = cells.length - 1; j > k; j--) {
        if (!terrain.isSegmentBlocked(ax, ay, cells[j][0], cells[j][1], pullPad)) {
          far = j;
          break;
        }
      }
      out.push(cells[far]);
      ax = cells[far][0];
      ay = cells[far][1];
      k = far + 1;
    }
    return out;
  }
}
