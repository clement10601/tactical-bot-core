import { describe, expect, it } from 'vitest';
import {
  createMulberry32,
  DEFAULT_AI_PROFILES,
  inverseLinearCurve,
  linearCurve,
  parseAiDifficulty,
  powerCurve,
  ReactionQueue,
  resolveAiProfile,
  selectBestAction,
} from '../src/index.js';

describe('Difficulty profiles, ReactionQueue & UtilityScorer', () => {
  it('orders difficulty tiers monotonically across key responsiveness settings', () => {
    const easy = DEFAULT_AI_PROFILES.easy;
    const medium = DEFAULT_AI_PROFILES.medium;
    const hard = DEFAULT_AI_PROFILES.hard;

    expect(easy.reactDelay).toBeGreaterThan(medium.reactDelay);
    expect(medium.reactDelay).toBeGreaterThan(hard.reactDelay);
    expect(easy.utilityNoise).toBeGreaterThan(medium.utilityNoise);
    expect(medium.utilityNoise).toBeGreaterThan(hard.utilityNoise);
    expect(hard.steerDirs).toBe(16);
    expect(easy.tacticalPathWeight).toBeLessThan(hard.tacticalPathWeight);

    expect(parseAiDifficulty('hard')).toBe('hard');
    expect(parseAiDifficulty('unknown')).toBe('medium');
    expect(resolveAiProfile('easy', { reactDelay: 0.5 }).reactDelay).toBe(0.5);
  });

  it('replays ReactionQueue delays deterministically', () => {
    const q = new ReactionQueue('idle');
    q.enqueue(0.2, 'advance');
    q.enqueue(0.45, 'strafe');

    expect(q.flush(0.1)).toBe('idle');
    expect(q.pendingCount).toBe(2);
    expect(q.flush(0.2)).toBe('advance');
    expect(q.pendingCount).toBe(1);
    expect(q.flush(0.44)).toBe('advance');
    expect(q.flush(0.45)).toBe('strafe');
    expect(q.pendingCount).toBe(0);
  });

  it('orders enqueued commands by executeAt so lowering latency never causes head-of-line blocking', () => {
    const q = new ReactionQueue('idle');
    q.enqueue(0.5, 'late-queued-first');
    q.enqueue(0.2, 'urgent-lower-latency');
    q.enqueue(0.2, 'tie-fifo-second');

    expect(q.flush(0.19)).toBe('idle');
    expect(q.flush(0.2)).toBe('tie-fifo-second');
    expect(q.pendingCount).toBe(1);
    expect(q.flush(0.5)).toBe('late-queued-first');
    expect(q.pendingCount).toBe(0);
  });

  it('scores utility actions deterministically with the same PRNG seed', () => {
    const run = (seed: number) => {
      const rng = createMulberry32(seed);
      const picks: string[] = [];
      for (let i = 0; i < 8; i++) {
        const decision = selectBestAction(
          [
            { id: 'retreat', score: () => inverseLinearCurve(0.45, 0, 1) },
            { id: 'poke', score: () => linearCurve(0.6, 0, 1) },
            { id: 'burst', score: () => powerCurve(0.8, 0, 1, 2) },
            { id: 'unavailable', score: () => 0 },
          ],
          { rng, noiseAmplitude: 0.4, previousActionId: picks[i - 1] ?? null, hysteresisBonus: 0.1 },
        );
        picks.push(decision?.id ?? 'none');
      }
      return picks;
    };

    expect(run(1337)).toEqual(run(1337));
    expect(run(1337)).not.toEqual(run(9001));
  });
});
