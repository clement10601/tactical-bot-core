import { dist2, type SteeringThreat, type UnitSnapshot, type VisibilityOracle } from '../types.js';

/**
 * Neutral demonstration defaults for threat window tracking.
 * Tune durations and risk levels to match your game's ability cooldowns and resource economy.
 */
export interface ThreatWindowOptions {
  /** Duration in seconds that a visible wind-up keeps elevated linger risk (default: 1.0). */
  lingerSeconds?: number;
  /** Duration in seconds after a visible threat swing during which low-resource punish applies (default: 3.0). */
  punishWindowSeconds?: number;
  /** Resource threshold below which an enemy is considered vulnerable during the punish window (default: 40). */
  lowResourceThreshold?: number;
  /** Risk score during an active visible wind-up or linger phase (default: 1.5). */
  lingerRisk?: number;
  /** Risk score when an enemy is armed with enough resources (default: 1.0). */
  armedRisk?: number;
  /** Risk score during the post-swing low-resource punish window (default: 0.2). */
  punishRisk?: number;
  /** Risk score when an enemy lacks resources outside a punish window (default: 0.1). */
  lowResourceRisk?: number;
  /** Default frontal cone half-angle in radians (default: PI / 6). */
  coneHalfAngle?: number;
}

export interface EvaluatedThreat {
  readonly unit: UnitSnapshot;
  readonly distance: number;
  readonly risk: number;
  readonly phase: 'windup' | 'linger' | 'armed' | 'punish' | 'low-resource';
}

/**
 * Tracks strictly visible enemy disable/burst wind-ups to model realistic human timing:
 * - Delegates all concealment/stealth/reveal visibility checks to `VisibilityOracle.isUnitHiddenFromPoint`.
 * - Remembers visible threat swings briefly for linger-zone avoidance.
 * - Exposes a short punish window when a visible threat recently spent its resource.
 *
 * Note: transitioning from `windup` into `linger` / `punish` after `activeThreatWindup` clears
 * requires the post-windup `UnitSnapshot` to continue populating `threatCapability`.
 */
export class ThreatWindowTracker {
  readonly lingerSeconds: number;
  readonly punishWindowSeconds: number;
  readonly lowResourceThreshold: number;
  readonly lingerRisk: number;
  readonly armedRisk: number;
  readonly punishRisk: number;
  readonly lowResourceRisk: number;
  readonly coneHalfAngle: number;

  /** Per-observer memory: observerId -> (threatUnitId -> expectedSwingTime). */
  private memory = new Map<number, Map<number, number>>();

  constructor(options: ThreatWindowOptions = {}) {
    this.lingerSeconds = options.lingerSeconds ?? 1.0;
    this.punishWindowSeconds = options.punishWindowSeconds ?? 3.0;
    this.lowResourceThreshold = options.lowResourceThreshold ?? 40;
    this.lingerRisk = options.lingerRisk ?? 1.5;
    this.armedRisk = options.armedRisk ?? 1.0;
    this.punishRisk = options.punishRisk ?? 0.2;
    this.lowResourceRisk = options.lowResourceRisk ?? 0.1;
    this.coneHalfAngle = options.coneHalfAngle ?? Math.PI / 6;
  }

  /** Clear all tracked threat memories. */
  reset(): void {
    this.memory.clear();
  }

  /**
   * Observe all currently visible threat wind-ups for every alive observer unit.
   * Expired entries past `punishWindowSeconds` are pruned automatically.
   */
  observe(
    time: number,
    units: readonly UnitSnapshot[],
    visibility: VisibilityOracle,
    observerIds?: ReadonlySet<number>,
  ): void {
    const activeActors: { unit: UnitSnapshot; swingAt: number }[] = [];
    for (const v of units) {
      if (!v.alive || !v.activeThreatWindup) continue;
      activeActors.push({
        unit: v,
        swingAt: time + Math.max(0, v.activeThreatWindup.remainingSeconds),
      });
    }
    if (activeActors.length === 0 && this.memory.size === 0) return;

    for (const observer of units) {
      if (!observer.alive || (observerIds && !observerIds.has(observer.id))) {
        this.memory.delete(observer.id);
        continue;
      }

      let mem = this.memory.get(observer.id);
      if (mem) {
        for (const [actorId, swingAt] of mem) {
          if (time - swingAt > this.punishWindowSeconds) {
            mem.delete(actorId);
          }
        }
        if (mem.size === 0) {
          this.memory.delete(observer.id);
          mem = undefined;
        }
      }

      for (const actor of activeActors) {
        if (actor.unit.team === observer.team) continue;
        if (visibility.isUnitHiddenFromPoint(actor.unit, observer.x, observer.y)) continue;
        if (!mem) {
          mem = new Map();
          this.memory.set(observer.id, mem);
        }
        mem.set(actor.unit.id, actor.swingAt);
      }
    }
  }

  /**
   * Evaluate perceived risk and window phase of enemy `candidate` toward `observer`.
   * Returns risk = 0 when the threat is hidden, disabled, already immune, or incapable.
   */
  evaluateUnit(
    time: number,
    observer: UnitSnapshot,
    candidate: UnitSnapshot,
    visibility: VisibilityOracle,
    trackWindow = true,
  ): { risk: number; phase: EvaluatedThreat['phase'] } {
    if (!candidate.alive || candidate.team === observer.team) {
      return { risk: 0, phase: 'low-resource' };
    }
    if (observer.disabled || observer.immuneToDisable) {
      return { risk: 0, phase: 'low-resource' };
    }
    if (candidate.disabled || candidate.incapacitated) {
      return { risk: 0, phase: 'low-resource' };
    }
    if (visibility.isUnitHiddenFromPoint(candidate, observer.x, observer.y)) {
      return { risk: 0, phase: 'low-resource' };
    }

    const cap = candidate.activeThreatWindup ?? candidate.threatCapability;
    if (!cap) return { risk: 0, phase: 'low-resource' };

    if (candidate.activeThreatWindup) {
      return { risk: this.lingerRisk, phase: 'windup' };
    }

    if (trackWindow) {
      const swingAt = this.memory.get(observer.id)?.get(candidate.id);
      if (swingAt !== undefined) {
        const elapsed = time - swingAt;
        if (elapsed >= 0 && elapsed <= this.lingerSeconds) {
          return { risk: this.lingerRisk, phase: 'linger' };
        }
        if (elapsed > this.lingerSeconds && elapsed <= this.punishWindowSeconds && candidate.resource < this.lowResourceThreshold) {
          return { risk: this.punishRisk, phase: 'punish' };
        }
      }
    }

    if (candidate.resource >= cap.resourceCost) {
      return { risk: this.armedRisk, phase: 'armed' };
    }
    return { risk: this.lowResourceRisk, phase: 'low-resource' };
  }

  /**
   * Collect all visible non-zero threats within `envelopeRadius` around `observer`.
   */
  threatsInRange(
    time: number,
    observer: UnitSnapshot,
    units: readonly UnitSnapshot[],
    envelopeRadius: number,
    visibility: VisibilityOracle,
    trackWindow = true,
  ): EvaluatedThreat[] {
    const out: EvaluatedThreat[] = [];
    const r2 = envelopeRadius * envelopeRadius;
    for (const candidate of units) {
      if (candidate.team === observer.team || !candidate.alive) continue;
      const d2 = dist2(observer.x, observer.y, candidate.x, candidate.y);
      if (d2 > r2) continue;
      const { risk, phase } = this.evaluateUnit(time, observer, candidate, visibility, trackWindow);
      if (risk <= 0) continue;
      out.push({ unit: candidate, distance: Math.sqrt(d2), risk, phase });
    }
    return out;
  }

  /**
   * Convert evaluated threats into inputs ready for `computeContextSteering`.
   */
  toSteeringThreats(threats: readonly EvaluatedThreat[], scale = 1): SteeringThreat[] {
    return threats.map((t) => ({
      x: t.unit.x,
      y: t.unit.y,
      vx: t.unit.vx,
      vy: t.unit.vy,
      facing: t.unit.facing,
      risk: t.risk * scale,
      coneHalfAngle: this.coneHalfAngle,
    }));
  }
}
