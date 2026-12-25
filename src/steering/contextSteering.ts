import { angleDiff, type SteeringInput, type Vec2 } from '../types.js';

/**
 * Neutral demonstration baselines for local context steering.
 * Calibrate probe distance and threat weights to match your game's unit speed and spacing.
 */
const DEFAULT_PROBE_DISTANCE = 50;
const DEFAULT_CONE_HALF_ANGLE = Math.PI / 6;
const CONE_MARGIN_RAD = 0.15;

export interface ContextSteeringResult extends Vec2 {
  /** Net (interest - danger) score of the chosen direction. */
  score: number;
  /** Direction index chosen in `[0, directions)`. */
  index: number;
}

/**
 * Compute a local 2D avoidance/pursuit vector via discrete Context Steering (8 or 16 rays).
 * Evaluates `interest - danger` across all candidate directions while respecting walls,
 * arena boundaries, spatial denial hazards, threat proximity, predicted intercept closure,
 * and frontal threat cones.
 *
 * Includes momentum bias (`previousDir`) and strafe tie-breaking to eliminate oscillation
 * when opposing vectors cancel out.
 */
export function computeContextSteering(input: SteeringInput): ContextSteeringResult {
  const dirs = input.directions;
  const dLen = Math.hypot(input.desiredX, input.desiredY);
  const ix = dLen > 1e-4 ? input.desiredX / dLen : 0;
  const iy = dLen > 1e-4 ? input.desiredY / dLen : 0;

  let ax = 0;
  let ay = 0;
  if (input.allyPullDir) {
    const aLen = Math.hypot(input.allyPullDir.x, input.allyPullDir.y);
    if (aLen > 1e-4) {
      ax = input.allyPullDir.x / aLen;
      ay = input.allyPullDir.y / aLen;
    }
  }

  const probe = Math.max(
    1e-3,
    Number.isFinite(input.probeDistance) ? input.probeDistance! : DEFAULT_PROBE_DISTANCE,
  );
  const leadT = input.leadSeconds ?? (dirs >= 16 ? 0.4 : 0.25);
  const strafe = input.strafePolarity ?? 1;

  let pxPrev = 0;
  let pyPrev = 0;
  if (input.previousDir) {
    const pLen = Math.hypot(input.previousDir.x, input.previousDir.y);
    if (pLen > 1e-4) {
      pxPrev = input.previousDir.x / pLen;
      pyPrev = input.previousDir.y / pLen;
    }
  }

  let bestScore = -Infinity;
  let bestX = ix;
  let bestY = iy;
  let bestIndex = 0;

  for (let k = 0; k < dirs; k++) {
    const angle = (k / dirs) * Math.PI * 2;
    const dx = Math.cos(angle);
    const dy = Math.sin(angle);

    let interest = 0;
    if (dLen > 1e-4) {
      interest += Math.max(0, dx * ix + dy * iy) * (input.isMelee ? 1.0 : 0.8);
    }
    if (ax !== 0 || ay !== 0) {
      interest += Math.max(0, dx * ax + dy * ay) * 0.4;
    }
    if (pxPrev !== 0 || pyPrev !== 0) {
      interest += Math.max(0, dx * pxPrev + dy * pyPrev) * 0.25;
    }
    // Consistent lateral tie-breaker prevents rapid left/right flipping in dead-center situations
    interest += Math.max(0, -dy * strafe * 0.05 + dx * 0.01);

    let danger = 0;
    const px = input.x + dx * probe;
    const py = input.y + dy * probe;

    if (input.terrain) {
      if (input.terrain.outsideBounds(px, py) > -input.radius) danger += 2.0;
      if (input.terrain.isSegmentBlocked(input.x, input.y, px, py, input.radius * 0.5)) danger += 2.0;
    }

    if (input.hazards) {
      for (const h of input.hazards) {
        const d = Math.hypot(px - h.x, py - h.y);
        if (d <= h.radius + input.radius) {
          danger += Math.max(0.5, h.severity);
        }
      }
    }

    for (const threat of input.threats) {
      const tx = threat.x + threat.vx * leadT;
      const ty = threat.y + threat.vy * leadT;
      const rx = input.x - threat.x;
      const ry = input.y - threat.y;
      const rd = Math.hypot(rx, ry) || 1;

      // Penalize moving toward the threat
      const toward = -(dx * rx + dy * ry) / rd;
      if (toward > 0) {
        danger += toward * threat.risk * (input.isMelee ? 0.5 : 1.5);
      }

      // Penalize closing distance against predicted intercept position
      const nowPd = Math.hypot(input.x - tx, input.y - ty);
      const nextPd = Math.hypot(px - tx, py - ty);
      if (nextPd < nowPd) {
        danger += ((nowPd - nextPd) / probe) * threat.risk * (input.isMelee ? 0.5 : 1.0);
      }

      // Strongly penalize entering or remaining inside the threat's frontal arc
      const coneHalf = threat.coneHalfAngle ?? DEFAULT_CONE_HALF_ANGLE;
      const coneAng = Math.abs(angleDiff(Math.atan2(py - threat.y, px - threat.x), threat.facing));
      if (coneAng <= coneHalf + CONE_MARGIN_RAD) {
        danger += threat.risk * (input.isMelee ? 1.0 : 1.5);
      }
    }

    const net = interest - danger;
    if (net > bestScore) {
      bestScore = net;
      bestX = dx;
      bestY = dy;
      bestIndex = k;
    }
  }

  return { x: bestX, y: bestY, score: bestScore, index: bestIndex };
}
