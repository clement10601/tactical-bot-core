export {
  angleDiff,
  clamp,
  createMulberry32,
  dist2,
  distToSegment,
  type AiDifficulty,
  type AiProfile,
  type BridgeSpan,
  type CircleObstacle,
  type ConcealmentZone,
  type HazardSnapshot,
  type RngSource,
  type SteeringInput,
  type SteeringThreat,
  type TacticalRole,
  type TeamId,
  type TerrainQuery,
  type ThreatCapability,
  type ThreatWindupInfo,
  type TowerThreatSnapshot,
  type UnitSnapshot,
  type Vec2,
  type VisibilityOracle,
  type WallSegment,
} from './types.js';

export { CoarseAStar, type CoarseAStarOptions } from './nav/coarseAStar.js';
export {
  buildTerrainGrid,
  DEFAULT_TACTICAL_CELL_SIZE,
  DIRS_8,
  TerrainGridCache,
  type TerrainGrid,
  type TerrainGridOptions,
} from './nav/terrainGrid.js';
export {
  DynamicInfluence,
  type DynamicInfluenceOptions,
  type InfluenceUpdateContext,
  type TeamInfluenceLayers,
} from './nav/influenceMap.js';
export {
  DEFAULT_ROLE_WEIGHTS,
  PATH_HYSTERESIS_RATIO,
  TACTICAL_REPLAN_MAX,
  TACTICAL_REPLAN_MIN,
  TacticalRouter,
  type RoleWeights,
  type TacticalPathResult,
  type TacticalRouterOptions,
} from './nav/tacticalRouter.js';

export {
  computeContextSteering,
  type ContextSteeringResult,
} from './steering/contextSteering.js';
export {
  ThreatWindowTracker,
  type EvaluatedThreat,
  type ThreatWindowOptions,
} from './steering/threatWindow.js';

export {
  AI_DIFFICULTIES,
  DEFAULT_AI_PROFILES,
  parseAiDifficulty,
  resolveAiProfile,
} from './brain/difficulty.js';
export { ReactionQueue } from './brain/reactionQueue.js';
export {
  inverseLinearCurve,
  linearCurve,
  powerCurve,
  selectBestAction,
  type UtilityAction,
  type UtilityDecision,
  type UtilitySelectOptions,
} from './brain/utilityScorer.js';

export {
  Simple2DArena,
  SimpleVisibilityOracle,
  type SimpleArenaOptions,
  type SimpleVisibilityOptions,
} from './adapters/simple2d.js';
