import { describe, expect, it } from 'vitest';
import {
  Simple2DArena,
  SimpleVisibilityOracle,
  ThreatWindowTracker,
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

describe('ThreatWindowTracker', () => {
  it('never tracks or evaluates stealthed or concealed threats', () => {
    const arena = new Simple2DArena({ width: 1000, height: 1000 });
    const visibility = new SimpleVisibilityOracle(arena, { sightRadius: 400, stealthRevealRadius: 100 });
    const observer = makeUnit({ id: 1, team: 0, x: 300, y: 300 });
    const stealthedThreat = makeUnit({
      id: 2,
      team: 1,
      x: 480,
      y: 300,
      stealthed: true,
      activeThreatWindup: { remainingSeconds: 0.3, resourceCost: 35, kind: 'disable' },
    });
    const units = [observer, stealthedThreat];
    visibility.setUnits(units);

    const tracker = new ThreatWindowTracker();
    tracker.observe(1.0, units, visibility);
    expect(tracker.threatsInRange(1.0, observer, units, 250, visibility)).toHaveLength(0);
  });

  it('tracks a stealthed unit when explicitly revealed via VisibilityOracle', () => {
    const arena = new Simple2DArena({ width: 1000, height: 1000 });
    const visibility = new SimpleVisibilityOracle(arena, { sightRadius: 400, stealthRevealRadius: 100 });
    const observer = makeUnit({ id: 1, team: 0, x: 300, y: 300 });
    const revealedStealth = makeUnit({
      id: 2,
      team: 1,
      x: 480,
      y: 300,
      stealthed: true,
      revealed: true,
      activeThreatWindup: { remainingSeconds: 0.3, resourceCost: 35, kind: 'disable' },
    });
    const units = [observer, revealedStealth];
    visibility.setUnits(units);

    const tracker = new ThreatWindowTracker();
    tracker.observe(1.0, units, visibility);
    const detected = tracker.threatsInRange(1.0, observer, units, 250, visibility);
    expect(detected).toHaveLength(1);
    expect(detected[0].phase).toBe('windup');
  });

  it('transitions through windup -> linger -> low-resource punish -> expiry', () => {
    const arena = new Simple2DArena({ width: 1000, height: 1000 });
    const visibility = new SimpleVisibilityOracle(arena, { sightRadius: 500 });
    const observer = makeUnit({ id: 1, team: 0, x: 300, y: 300 });
    const enemyWindup = makeUnit({
      id: 2,
      team: 1,
      x: 420,
      y: 300,
      resource: 60,
      threatCapability: { resourceCost: 35, kind: 'disable' },
      activeThreatWindup: { remainingSeconds: 0.2, resourceCost: 35, kind: 'disable' },
    });

    const tracker = new ThreatWindowTracker({ lingerSeconds: 1.0, punishWindowSeconds: 4.0, lowResourceThreshold: 45 });

    // t = 1.0: visible windup (swing expected at t = 1.2)
    visibility.setUnits([observer, enemyWindup]);
    tracker.observe(1.0, [observer, enemyWindup], visibility);
    expect(tracker.evaluateUnit(1.0, observer, enemyWindup, visibility).phase).toBe('windup');

    // t = 1.8: swing finished, enemy spent resource -> still in linger phase
    const enemyAfter = makeUnit({
      id: 2,
      team: 1,
      x: 420,
      y: 300,
      resource: 20,
      threatCapability: { resourceCost: 35, kind: 'disable' },
    });
    visibility.setUnits([observer, enemyAfter]);
    tracker.observe(1.8, [observer, enemyAfter], visibility);
    expect(tracker.evaluateUnit(1.8, observer, enemyAfter, visibility)).toEqual({
      risk: tracker.lingerRisk,
      phase: 'linger',
    });

    // t = 3.0: past linger, inside punish window with low resource
    expect(tracker.evaluateUnit(3.0, observer, enemyAfter, visibility)).toEqual({
      risk: tracker.punishRisk,
      phase: 'punish',
    });

    // t = 6.0: punish window expired -> falls back to plain low-resource risk
    tracker.observe(6.0, [observer, enemyAfter], visibility);
    expect(tracker.evaluateUnit(6.0, observer, enemyAfter, visibility)).toEqual({
      risk: tracker.lowResourceRisk,
      phase: 'low-resource',
    });
  });

  it('reports zero risk when observer is immune or candidate is incapacitated', () => {
    const arena = new Simple2DArena({ width: 1000, height: 1000 });
    const visibility = new SimpleVisibilityOracle(arena);
    const immuneObs = makeUnit({ id: 1, team: 0, x: 300, y: 300, immuneToDisable: true });
    const enemy = makeUnit({
      id: 2,
      team: 1,
      x: 380,
      y: 300,
      threatCapability: { resourceCost: 30, kind: 'disable' },
    });
    visibility.setUnits([immuneObs, enemy]);

    const tracker = new ThreatWindowTracker();
    expect(tracker.evaluateUnit(0, immuneObs, enemy, visibility).risk).toBe(0);

    const normalObs = makeUnit({ id: 1, team: 0, x: 300, y: 300 });
    const stunnedEnemy = { ...enemy, incapacitated: true };
    visibility.setUnits([normalObs, stunnedEnemy]);
    expect(tracker.evaluateUnit(0, normalObs, stunnedEnemy, visibility).risk).toBe(0);
  });
});
