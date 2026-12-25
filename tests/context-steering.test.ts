import { describe, expect, it } from 'vitest';
import { computeContextSteering, Simple2DArena } from '../src/index.js';

describe('computeContextSteering', () => {
  it('follows desired direction when no threats or obstacles are present', () => {
    const result = computeContextSteering({
      x: 500,
      y: 500,
      radius: 20,
      desiredX: 1,
      desiredY: 0,
      isMelee: false,
      directions: 16,
      threats: [],
    });
    expect(result.x).toBeGreaterThan(0.95);
    expect(Math.abs(result.y)).toBeLessThan(0.1);
  });

  it('steers away from a frontal disable cone instead of walking straight into it', () => {
    const result = computeContextSteering({
      x: 400,
      y: 400,
      radius: 20,
      desiredX: 1,
      desiredY: 0,
      isMelee: false,
      directions: 16,
      strafePolarity: 1,
      threats: [
        {
          x: 520,
          y: 400,
          vx: -30,
          vy: 0,
          facing: Math.PI,
          risk: 1.25,
          coneHalfAngle: Math.PI * 0.25,
        },
      ],
    });
    expect(result.x).toBeLessThan(0.5);
    expect(Math.abs(result.y)).toBeGreaterThan(0.2);
  });

  it('avoids arena boundaries, walls, and spatial denial hazards', () => {
    const arena = new Simple2DArena({
      width: 600,
      height: 600,
      walls: [{ x1: 540, y1: 100, x2: 540, y2: 500, radius: 20 }],
    });
    const result = computeContextSteering({
      x: 500,
      y: 300,
      radius: 20,
      desiredX: 1,
      desiredY: 0,
      isMelee: true,
      directions: 8,
      terrain: arena,
      hazards: [{ x: 500, y: 260, radius: 35, severity: 2.0 }],
      threats: [],
    });
    expect(result.x).toBeLessThan(0.2);
    expect(result.y).toBeGreaterThanOrEqual(0);
  });

  it('preserves momentum polarity when facing symmetric threats', () => {
    const up = computeContextSteering({
      x: 300,
      y: 300,
      radius: 20,
      desiredX: 1,
      desiredY: 0,
      isMelee: false,
      directions: 16,
      previousDir: { x: 0, y: -1 },
      threats: [{ x: 420, y: 300, vx: 0, vy: 0, facing: Math.PI, risk: 1.0 }],
    });
    const down = computeContextSteering({
      x: 300,
      y: 300,
      radius: 20,
      desiredX: 1,
      desiredY: 0,
      isMelee: false,
      directions: 16,
      previousDir: { x: 0, y: 1 },
      threats: [{ x: 420, y: 300, vx: 0, vy: 0, facing: Math.PI, risk: 1.0 }],
    });
    expect(up.y).toBeLessThan(0);
    expect(down.y).toBeGreaterThan(0);
  });

  it('guards against zero, negative, or NaN probeDistance without producing NaN', () => {
    for (const badProbe of [0, -25, Number.NaN]) {
      const result = computeContextSteering({
        x: 300,
        y: 300,
        radius: 20,
        desiredX: 1,
        desiredY: 0,
        isMelee: false,
        directions: 16,
        probeDistance: badProbe,
        threats: [{ x: 400, y: 300, vx: -10, vy: 0, facing: Math.PI, risk: 1.0 }],
      });
      expect(Number.isFinite(result.x)).toBe(true);
      expect(Number.isFinite(result.y)).toBe(true);
      expect(Number.isFinite(result.score)).toBe(true);
    }
  });

  it('normalizes previousDir so huge unnormalized vectors cannot overpower threat avoidance', () => {
    const result = computeContextSteering({
      x: 400,
      y: 400,
      radius: 20,
      desiredX: 1,
      desiredY: 0,
      isMelee: false,
      directions: 16,
      previousDir: { x: 1000, y: 0 },
      threats: [{ x: 500, y: 400, vx: 0, vy: 0, facing: Math.PI, risk: 1.5 }],
    });
    expect(result.x).toBeLessThan(0.5);
  });
});
