import { describe, expect, it } from 'vitest';
import { CoarseAStar, Simple2DArena } from '../src/index.js';

describe('CoarseAStar', () => {
  it('returns a direct string-pulled path in open space', () => {
    const arena = new Simple2DArena({ width: 1000, height: 600 });
    const astar = new CoarseAStar({ cellSize: 50, clearance: 20 });
    const path = astar.findPath(arena, 100, 300, 900, 300);
    expect(path).toHaveLength(1);
    expect(path[0]).toEqual([900, 300]);
  });

  it('routes cleanly around a central wall without intersecting it', () => {
    const arena = new Simple2DArena({
      width: 1200,
      height: 800,
      walls: [{ x1: 600, y1: 180, x2: 600, y2: 620, radius: 30 }],
    });
    const astar = new CoarseAStar({ cellSize: 50, clearance: 22 });
    const path = astar.findPath(arena, 200, 400, 1000, 400);
    expect(path.length).toBeGreaterThan(1);
    expect(path[path.length - 1]).toEqual([1000, 400]);

    let px = 200;
    let py = 400;
    for (const [wx, wy] of path) {
      expect(arena.isSegmentBlocked(px, py, wx, wy, 10)).toBe(false);
      px = wx;
      py = wy;
    }
  });

  it('invalidates cached grids when obstacleKey or mapVersion changes', () => {
    const arena = new Simple2DArena({
      width: 1000,
      height: 600,
      obstacleKey: 'open',
      walls: [],
    });
    const astar = new CoarseAStar({ cellSize: 50, clearance: 20 });
    expect(astar.findPath(arena, 150, 300, 850, 300)).toHaveLength(1);

    arena.walls.push({ x1: 500, y1: 120, x2: 500, y2: 480, radius: 28 });
    arena.obstacleKey = 'closed';
    const detoured = astar.findPath(arena, 150, 300, 850, 300);
    expect(detoured.length).toBeGreaterThan(1);
  });
});
