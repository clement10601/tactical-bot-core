import { clamp, type RngSource } from '../types.js';

/**
 * Normalized linear response curve mapping `[min, max]` to `[0, 1]`.
 */
export function linearCurve(value: number, min: number, max: number): number {
  if (max === min) return value >= max ? 1 : 0;
  return clamp((value - min) / (max - min), 0, 1);
}

/**
 * Polynomial response curve (`x^exponent`) mapping `[min, max]` to `[0, 1]`.
 */
export function powerCurve(value: number, min: number, max: number, exponent: number): number {
  return Math.pow(linearCurve(value, min, max), exponent);
}

/**
 * Inverted linear response curve mapping `min -> 1` and `max -> 0`.
 */
export function inverseLinearCurve(value: number, min: number, max: number): number {
  return 1 - linearCurve(value, min, max);
}

/**
 * Candidate action scored by `UtilityScorer`.
 */
export interface UtilityAction<TId extends string = string> {
  readonly id: TId;
  /** Compute the raw utility score (<= 0 means unavailable / disqualified). */
  score(): number;
}

export interface UtilitySelectOptions<TId extends string = string> {
  /** Deterministic RNG used when `noiseAmplitude > 0`. */
  rng?: RngSource;
  /** Uniform random noise in `[-noiseAmplitude, +noiseAmplitude]` added per action. */
  noiseAmplitude?: number;
  /** Previously chosen action id for hysteresis stickiness. */
  previousActionId?: TId | null;
  /** Additive bonus applied to `previousActionId` to suppress rapid flipping. */
  hysteresisBonus?: number;
  /** Minimum final score required to execute an action (default: 0). */
  minScore?: number;
}

export interface UtilityDecision<TId extends string = string> {
  readonly id: TId;
  readonly rawScore: number;
  readonly finalScore: number;
}

/**
 * Composable Utility AI selector supporting deterministic noise injection and action hysteresis.
 */
export function selectBestAction<TId extends string>(
  actions: readonly UtilityAction<TId>[],
  options: UtilitySelectOptions<TId> = {},
): UtilityDecision<TId> | null {
  const noiseAmp = options.noiseAmplitude ?? 0;
  const rng = options.rng;
  const prevId = options.previousActionId ?? null;
  const bonus = options.hysteresisBonus ?? 0;
  const minScore = options.minScore ?? 0;

  let best: UtilityDecision<TId> | null = null;

  for (const action of actions) {
    const raw = action.score();
    if (!Number.isFinite(raw) || raw <= 0) continue;
    let final = raw;
    if (noiseAmp > 0 && rng) {
      final += (rng.next() * 2 - 1) * noiseAmp;
    }
    if (prevId !== null && action.id === prevId && bonus !== 0) {
      final += bonus;
    }
    if (final <= minScore) continue;
    if (!best || final > best.finalScore) {
      best = { id: action.id, rawScore: raw, finalScore: final };
    }
  }

  return best;
}
