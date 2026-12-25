import type { AiDifficulty, AiProfile } from '../types.js';

export const AI_DIFFICULTIES: readonly AiDifficulty[] = ['easy', 'medium', 'hard'];

/**
 * Neutral demonstration difficulty presets.
 * Tune these values to match your game's combat tempo and desired player experience.
 */
export const DEFAULT_AI_PROFILES: Record<AiDifficulty, AiProfile> = {
  easy: {
    reactDelay: 0.4,
    thinkIntervalMin: 0.4,
    thinkIntervalMax: 0.6,
    utilityNoise: 2.0,
    steerDirs: 8,
    trackThreatWindow: false,
    threatAwareness: 0,
    leadFactorMin: 0.2,
    steeringLeadSeconds: 0.2,
    tacticalPathWeight: 0.25,
    dodgeChance: 0.2,
    retreatHpRatio: 0.35,
  },
  medium: {
    reactDelay: 0.2,
    thinkIntervalMin: 0.2,
    thinkIntervalMax: 0.3,
    utilityNoise: 0.5,
    steerDirs: 8,
    trackThreatWindow: true,
    threatAwareness: 1.0,
    leadFactorMin: 0.5,
    steeringLeadSeconds: 0.3,
    tacticalPathWeight: 0.75,
    dodgeChance: 0.5,
    retreatHpRatio: 0.25,
  },
  hard: {
    reactDelay: 0.1,
    thinkIntervalMin: 0.1,
    thinkIntervalMax: 0.15,
    utilityNoise: 0,
    steerDirs: 16,
    trackThreatWindow: true,
    threatAwareness: 1.25,
    leadFactorMin: 0.8,
    steeringLeadSeconds: 0.4,
    tacticalPathWeight: 1.0,
    dodgeChance: 0.8,
    retreatHpRatio: 0.2,
  },
};

/**
 * Safely parse an untrusted difficulty label, falling back to `'medium'`.
 */
export function parseAiDifficulty(raw: unknown): AiDifficulty {
  return typeof raw === 'string' && (AI_DIFFICULTIES as readonly string[]).includes(raw)
    ? (raw as AiDifficulty)
    : 'medium';
}

/**
 * Resolve an `AiProfile` by difficulty, optionally applying partial overrides.
 */
export function resolveAiProfile(
  difficulty: AiDifficulty,
  overrides?: Partial<AiProfile>,
): AiProfile {
  const base = DEFAULT_AI_PROFILES[difficulty];
  return overrides ? { ...base, ...overrides } : base;
}
