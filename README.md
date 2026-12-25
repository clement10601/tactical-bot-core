# tactical-bot-core

Engine-agnostic tactical game AI core in TypeScript with **zero runtime dependencies**.

`tactical-bot-core` extracts battle-tested real-time bot primitives—static terrain feature baking, fog-of-war-safe influence maps, zero-GC role-weighted A*, context steering, visible threat window tracking, utility scoring, and deterministic reaction queues—behind clean, pluggable interfaces.

## Design Philosophy: Fair AI Without Cheating

Bots feel fun and readable when they play by the same rules as human players:

- **Strict Visibility Oracle**: Influence maps and threat trackers only inspect enemies permitted by your `VisibilityOracle` (respecting fog of war, brush/concealment, stealth, and reveals).
- **Humanized Reaction Latency**: Decisions pass through a deterministic `ReactionQueue` so bots react after configurable delays while replaying identically for the same seed.
- **Role-Differentiated Tactics**: Frontline, ranged, skirmisher, and logistics agents navigate the same grid differently using terrain elevation, cover, chokepoints, and exposure scores.
- **Server-Friendly Performance**: `TacticalRouter` reuses preallocated `TypedArray` scratch buffers with a binary min-heap (O(log n) decrease-key), per-tick replan budgets, and path hysteresis to eliminate thrashing and GC spikes.

## Architecture Overview

```text
  Your Game Engine / Authoritative Server
   (implements TerrainQuery & VisibilityOracle)
                     │
       ┌─────────────┴─────────────┐
       ▼                           ▼
  TerrainGridCache           DynamicInfluence
  (static features)       (5 fog-safe layers,
       │                   staggered cadence)
       └─────────────┬─────────────┘
                     ▼
              TacticalRouter ───► Waypoints & Lookahead
                     │
  ThreatWindowTracker ──► ContextSteering (8 / 16 rays)
                     │
  UtilityScorer + AiProfile ──► ReactionQueue ──► Engine Commands
```

See [docs/architecture.md](docs/architecture.md) for adapter implementation details.

## Quickstart

```ts
import {
  buildTerrainGrid,
  Simple2DArena,
  SimpleVisibilityOracle,
  TacticalRouter,
  createMulberry32,
  ReactionQueue,
  resolveAiProfile,
} from 'tactical-bot-core';

const arena = new Simple2DArena({
  width: 2000,
  height: 1200,
  walls: [{ x1: 950, y1: 350, x2: 950, y2: 720, radius: 45 }],
  concealmentZones: [{ cx: 1000, cy: 170, rx: 360, ry: 90 }],
});

const grid = buildTerrainGrid(arena, { cellSize: 100 });
const visibility = new SimpleVisibilityOracle(arena);
visibility.setUnits([]);

const router = new TacticalRouter();
router.influence.updateTeam({ time: 0, units: [], towers: [], visibility, terrain: arena }, 0, 2000, 1200);

const path = router.plan(grid, 0, 'skirmisher', 180, 600, 1820, 600);
console.log(path.pts, path.cost);

// Deterministic difficulty profile + reaction latency queue
const profile = resolveAiProfile('medium');
const rng = createMulberry32(42);
const queue = new ReactionQueue({ moveX: 0, moveY: 0 });
queue.enqueue(profile.reactDelay, { moveX: 1, moveY: 0 });
console.log(rng.next(), queue.flush(profile.reactDelay));
```

## Module Overview

| Module | Exports | Purpose |
|---|---|---|
| `src/types.ts` | `TerrainQuery`, `VisibilityOracle`, `UnitSnapshot`, `createMulberry32` | Engine-agnostic contracts, snapshots, and deterministic PRNG |
| `src/nav/coarseAStar.ts` | `CoarseAStar` | Fast walkability A* with corner-cut protection, string-pulling, and cache |
| `src/nav/terrainGrid.ts` | `buildTerrainGrid`, `TerrainGridCache` | Static feature baking: walkability, edge masks, elevation, cover, choke, sight exposure |
| `src/nav/influenceMap.ts` | `DynamicInfluence` | Staggered 5-layer team influence map filtered strictly by `VisibilityOracle` |
| `src/nav/tacticalRouter.ts` | `TacticalRouter`, `DEFAULT_ROLE_WEIGHTS` | Zero-GC TypedArray A*, 4 role weights, hysteresis, tick budget, lookahead smoothing |
| `src/steering/contextSteering.ts` | `computeContextSteering` | 8/16-direction `interest - danger` avoidance with momentum and strafe tie-breaking |
| `src/steering/threatWindow.ts` | `ThreatWindowTracker` | Visible wind-up detection, linger risk zone memory, and low-resource punish window |
| `src/brain/difficulty.ts` | `DEFAULT_AI_PROFILES`, `resolveAiProfile`, `parseAiDifficulty` | Neutral `easy` / `medium` / `hard` profiles and safe parsing |
| `src/brain/reactionQueue.ts` | `ReactionQueue` | Deterministic delayed-command queue simulating human reaction time |
| `src/brain/utilityScorer.ts` | `selectBestAction`, response curves | Composable Utility AI scoring with deterministic noise and action hysteresis |
| `src/adapters/simple2d.ts` | `Simple2DArena`, `SimpleVisibilityOracle` | Ready-to-run 2D arena & fog-of-war reference implementation |

## Scripts & CLI Demo

> **Note on default constants**: All default weights, risk thresholds, decay constants, and difficulty presets shipped with `tactical-bot-core` are generic demonstration baselines. Calibrate them to match your own game's unit scale, tick rate, and balance targets.

```bash
npm install
npm run typecheck   # TypeScript strict check (src, tests, examples)
npm run build       # Emit dist/ ES module and .d.ts declarations
npm test            # Run Vitest unit tests (--maxWorkers=1)
npm run demo        # Run ASCII tactical routing & context steering CLI demo
```

## License

[MIT](LICENSE)
