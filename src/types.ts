/**
 * 2D world-space coordinate or direction vector.
 */
export interface Vec2 {
  x: number;
  y: number;
}

/**
 * Team identifier for two-side tactical matches (0 or 1).
 */
export type TeamId = 0 | 1;

/**
 * High-level combat role used to weight pathfinding costs and tactical decisions.
 */
export type TacticalRole = 'frontline' | 'ranged' | 'skirmisher' | 'logistics';

/**
 * Standard three-tier AI difficulty preset.
 */
export type AiDifficulty = 'easy' | 'medium' | 'hard';

/**
 * Deterministic pseudo-random number generator interface returning values in [0, 1).
 */
export interface RngSource {
  next(): number;
}

/**
 * Create a fast, deterministic Mulberry32 PRNG seeded with a 32-bit integer.
 */
export function createMulberry32(seed: number): RngSource {
  let state = seed >>> 0;
  return {
    next(): number {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    },
  };
}

/**
 * Segment obstacle representing a wall, cliff, or dynamic barrier.
 */
export interface WallSegment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** Half-width / capsule radius of the wall. */
  radius: number;
  /** If true, units may jump over or fire past the wall; excluded from solid cover when configured. */
  low?: boolean;
  /** Optional dynamic flag indicating this wall may open/close based on obstacleKey. */
  dynamic?: boolean;
}

/**
 * Circular solid obstacle (pillar, boulder, prop).
 */
export interface CircleObstacle {
  x: number;
  y: number;
  radius: number;
}

/**
 * Elliptical concealment zone (tall grass, foliage, mist).
 */
export interface ConcealmentZone {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  /** Rotation in radians. */
  rotation?: number;
}

/**
 * Narrow bridge / chokepoint span that increases choke scores on overlapping cells.
 */
export interface BridgeSpan {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  width: number;
}

/**
 * Engine-agnostic interface describing static and dynamic terrain geometry.
 * Implement this interface to connect tactical-bot-core to any 2D or 3D engine.
 */
export interface TerrainQuery {
  /** World width in world units. */
  readonly width: number;
  /** World height in world units. */
  readonly height: number;
  /** Monotonic version incremented when switching maps or reloading static geometry. */
  readonly mapVersion: number;
  /** Cache key identifying the current state of dynamic obstacles (gates, tides, destructible walls). */
  readonly obstacleKey: string;
  /** Solid wall segments active for the current obstacleKey. */
  readonly walls: readonly WallSegment[];
  /** Circular obstacles active for the current obstacleKey. */
  readonly obstacles: readonly CircleObstacle[];
  /** Optional concealment zones (foliage, smoke, mist) for cover and exposure scoring. */
  readonly concealmentZones?: readonly ConcealmentZone[];
  /** Optional bridges or narrow corridors flagged as chokepoints. */
  readonly bridges?: readonly BridgeSpan[];
  /** Optional base/spawn anchors used to prune disconnected walkable islands. */
  readonly spawnAnchors?: readonly Vec2[];
  /** Optional maximum walkable slope tangent (default: 0.9, roughly 42 degrees). */
  readonly maxWalkSlopeTan?: number;
  /** Signed distance outside playable bounds: negative inside, 0 on border, positive outside. */
  outsideBounds(x: number, y: number): number;
  /** Ground elevation at (x, y). Return 0 for flat 2D arenas. */
  groundHeight(x: number, y: number): number;
  /** Local terrain slope magnitude (tan of inclination angle). Return 0 for flat 2D arenas. */
  slopeAt(x: number, y: number): number;
  /** Return true if a straight segment from (ax, ay) to (bx, by) intersects blocking terrain within `pad`. */
  isSegmentBlocked(ax: number, ay: number, bx: number, by: number, pad?: number): boolean;
  /** Return true if (x, y) lies inside concealment (foliage/mist) that reduces distant sight exposure. */
  isConcealed(x: number, y: number): boolean;
  /** Optional: return true if (x, y) is currently inside a dynamic hazard zone. */
  isHazard?(x: number, y: number, time: number): boolean;
}

/**
 * Strict visibility oracle enforcing fair, fog-of-war-safe AI perception.
 * The AI must never inspect enemy state unless permitted by this oracle.
 */
export interface VisibilityOracle {
  /** Return true if `team` has map vision at world coordinate (x, y). */
  canTeamSee(team: TeamId, x: number, y: number): boolean;
  /** Return true if `target` is visible to `team` (accounting for stealth, concealment, mist, and reveals). */
  isUnitVisibleToTeam(team: TeamId, target: UnitSnapshot): boolean;
  /** Return true if `target` is hidden from a specific observer position (ox, oy). */
  isUnitHiddenFromPoint(target: UnitSnapshot, ox: number, oy: number): boolean;
}

/**
 * Minimal read-only snapshot of a unit consumed by influence maps, steering, and threat trackers.
 */
export interface UnitSnapshot {
  readonly id: number;
  readonly team: TeamId;
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
  readonly facing: number;
  readonly radius: number;
  readonly hp: number;
  readonly maxHp: number;
  readonly resource: number;
  readonly alive: boolean;
  readonly deaths: number;
  readonly benched?: boolean;
  readonly isHeavy?: boolean;
  readonly immuneToDisable?: boolean;
  readonly disabled?: boolean;
  readonly incapacitated?: boolean;
  readonly stealthed?: boolean;
  readonly concealed?: boolean;
  readonly revealed?: boolean;
  /** Non-null when this unit is visibly winding up a threatening disable or burst ability. */
  readonly activeThreatWindup?: ThreatWindupInfo | null;
  /** Optional capability profile if this unit can initiate a disable/burst threat. */
  readonly threatCapability?: ThreatCapability | null;
}

/**
 * Visible wind-up metadata for a unit initiating a high-impact ability.
 */
export interface ThreatWindupInfo {
  readonly remainingSeconds: number;
  readonly resourceCost: number;
  readonly kind: 'disable' | 'burst';
}

/**
 * Static capability metadata indicating a unit may pose a disable/burst threat when resources allow.
 */
export interface ThreatCapability {
  readonly resourceCost: number;
  readonly kind: 'disable' | 'burst';
}

/**
 * Minimal read-only snapshot of a defensive structure projecting area threat.
 */
export interface TowerThreatSnapshot {
  readonly team: TeamId;
  readonly x: number;
  readonly y: number;
  readonly radius: number;
  /** Relative threat weight (e.g. 1.0 for standard turret, 1.2 for main base). */
  readonly strength: number;
  readonly active: boolean;
}

/**
 * Temporary or persistent spatial hazard (storm zone, lava, slow field, denial smoke).
 */
export interface HazardSnapshot {
  readonly x: number;
  readonly y: number;
  readonly radius: number;
  /** Additive cost multiplier applied to navigation cells or danger weight for steering. */
  readonly severity: number;
  readonly team?: TeamId;
  /**
   * Whether this hazard is publicly visible to both teams (default: true).
   * Set to `false` for hidden traps that opposing teams should not route around.
   */
  readonly visibleToAll?: boolean;
}

/**
 * Parameterized difficulty profile controlling reaction latency, perception, and execution quality.
 */
export interface AiProfile {
  /** Simulated human reaction delay in seconds before a decision takes effect. */
  readonly reactDelay: number;
  /** Minimum decision cadence interval in seconds. */
  readonly thinkIntervalMin: number;
  /** Maximum decision cadence interval in seconds. */
  readonly thinkIntervalMax: number;
  /** Random noise amplitude injected into utility action scores. */
  readonly utilityNoise: number;
  /** Number of discrete candidate rays evaluated by context steering. */
  readonly steerDirs: 8 | 16;
  /** Whether the agent tracks visible threat wind-ups, linger windows, and cooldown punish windows. */
  readonly trackThreatWindow: boolean;
  /** Scaling factor for threat-avoidance steering envelopes (0 disables avoidance). */
  readonly threatAwareness: number;
  /** Minimum velocity-lead factor when aiming at moving targets (0..1). */
  readonly leadFactorMin: number;
  /** Prediction horizon in seconds for threat-intercept steering. */
  readonly steeringLeadSeconds: number;
  /** Weight multiplier (0..1) applied to tactical influence/terrain routing costs. */
  readonly tacticalPathWeight: number;
  /** Probability [0..1] of executing an evasive reaction against an incoming projectile or threat. */
  readonly dodgeChance: number;
  /** HP fraction [0..1] below which defensive retreat heuristics trigger. */
  readonly retreatHpRatio: number;
}

/**
 * Threat entry evaluated by context steering.
 */
export interface SteeringThreat {
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
  readonly facing: number;
  /** Normalized risk intensity (>= 0). */
  readonly risk: number;
  /** Half-angle in radians of the threat's dangerous frontal cone. */
  readonly coneHalfAngle?: number;
}

/**
 * Input bundle for computing a local 2D context-steering direction.
 */
export interface SteeringInput {
  readonly x: number;
  readonly y: number;
  readonly radius: number;
  /** Desired movement direction (need not be unit length). */
  readonly desiredX: number;
  readonly desiredY: number;
  /** Whether the agent fights in melee (allows tighter approach) or ranged (stronger kite bias). */
  readonly isMelee: boolean;
  /** Number of discrete steering directions to sample (8 or 16). */
  readonly directions: 8 | 16;
  /** Previous chosen direction to add momentum and prevent oscillation. */
  readonly previousDir?: Vec2 | null;
  /** Optional ally anchor direction to bias retreating ranged agents toward support. */
  readonly allyPullDir?: Vec2 | null;
  /** Tie-breaker polarity (+1 or -1) for consistent lateral sidestepping. */
  readonly strafePolarity?: number;
  /** Probe distance in world units for boundary/wall/hazard checks. */
  readonly probeDistance?: number;
  /** Prediction horizon in seconds for threat motion. */
  readonly leadSeconds?: number;
  /** Visible threats to steer around. */
  readonly threats: readonly SteeringThreat[];
  /** Optional spatial hazards (enemy smoke, denial fields). */
  readonly hazards?: readonly HazardSnapshot[];
  /** Terrain query for wall and arena-boundary avoidance. */
  readonly terrain?: Pick<TerrainQuery, 'outsideBounds' | 'isSegmentBlocked'>;
}

/**
 * Clamp a numeric value to [min, max].
 */
export function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

/**
 * Squared Euclidean distance between two 2D points.
 */
export function dist2(ax: number, ay: number, bx: number, by: number): number {
  const dx = ax - bx;
  const dy = ay - by;
  return dx * dx + dy * dy;
}

/**
 * Shortest signed angular difference from angle `a` to angle `b` in [-PI, PI].
 */
export function angleDiff(a: number, b: number): number {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/**
 * Shortest distance from point (px, py) to segment (ax, ay)-(bx, by).
 */
export function distToSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const len2 = abx * abx + aby * aby;
  if (len2 <= 1e-9) return Math.hypot(px - ax, py - ay);
  const t = clamp(((px - ax) * abx + (py - ay) * aby) / len2, 0, 1);
  return Math.hypot(px - (ax + abx * t), py - (ay + aby * t));
}
