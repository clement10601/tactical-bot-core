# Architecture & Integration Guide

`tactical-bot-core` separates pure tactical AI algorithms from game-engine state. Integrating it into a 2D/3D client or an authoritative multiplayer server requires implementing two lightweight adapter interfaces.

## 1. Implement `TerrainQuery`

`TerrainQuery` supplies geometry and walkability rules without exposing internal engine classes:

- **`width` / `height`**: Playable world dimensions.
- **`mapVersion` / `obstacleKey`**: Cache invalidation keys. Increment `mapVersion` when switching maps; change `obstacleKey` when dynamic obstacles (gates, destructible walls, rising water) toggle state.
- **`walls` / `obstacles` / `concealmentZones` / `bridges`**: Static/dynamic collision and tactical primitives baked into `TerrainGrid`.
- **`spawnAnchors`**: Optional spawn coordinates used to flood-fill and prune unreachable islands.
- **`outsideBounds` / `groundHeight` / `slopeAt` / `isSegmentBlocked` / `isConcealed`**: Pure queries over your world representation. For flat 2D games, return `0` for `groundHeight` and `slopeAt`.
- **`isHazard`**: Optional dynamic zone check (e.g., storm ring, lava, denial field).

Pass your implementation to `TerrainGridCache.get(terrain)` to bake once per `(mapVersion, obstacleKey)` pair.

## 2. Implement `VisibilityOracle`

`VisibilityOracle` guarantees fair perception—no global cheating:

- **`canTeamSee(team, x, y)`**: Map-level vision check used for towers, objectives, and team observation.
- **`isUnitVisibleToTeam(team, target)`**: Unit-level visibility including stealth, foliage concealment, mist, and reveal effects.
- **`isUnitHiddenFromPoint(target, ox, oy)`**: Point-to-target check used by `ThreatWindowTracker` so individual bots never memorize wind-ups they cannot see.

## 3. Simulation Tick Loop Pattern

```ts
// Once per tick on the authoritative server or simulation loop:
router.beginTick(perTeam);
router.influence.maybeUpdate(
  { time, units, towers, visibility, terrain, hazards },
  tickNo,
  perTeam,
  terrain.width,
  terrain.height,
);
threatTracker.observe(time, units, visibility, botUnitIds);

for (const bot of bots) {
  if (bot.shouldThink(time)) {
    const profile = resolveAiProfile(bot.difficulty);
    const grid = gridCache.get(terrain);

    // Macro routing (budgeted + hysteresis-protected)
    if (router.consumeBudget()) {
      const candidate = router.plan(
        grid,
        bot.team,
        bot.role,
        bot.x,
        bot.y,
        bot.goalX,
        bot.goalY,
        profile.tacticalPathWeight,
      );
      if (router.shouldReplacePath(bot.currentPathCost, candidate.cost)) {
        bot.setPath(candidate);
      }
    }

    // Local avoidance against strictly visible threats
    const threats = threatTracker.threatsInRange(
      time,
      bot.snapshot,
      units,
      220,
      visibility,
      profile.trackThreatWindow,
    );
    const steer = computeContextSteering({
      x: bot.x,
      y: bot.y,
      radius: bot.radius,
      desiredX: bot.nextWaypointX - bot.x,
      desiredY: bot.nextWaypointY - bot.y,
      isMelee: bot.role === 'frontline',
      directions: profile.steerDirs,
      previousDir: bot.prevSteer,
      threats: threatTracker.toSteeringThreats(threats, profile.threatAwareness),
      terrain,
    });

    bot.prevSteer = { x: steer.x, y: steer.y };
    bot.reactionQueue.enqueue(time + profile.reactDelay, steer);
  }

  const command = bot.reactionQueue.flush(time);
  applyCommand(bot, command);
}
```

## 4. Determinism Guidelines

- Always seed `createMulberry32(seed)` from the match seed rather than calling `Math.random()`.
- Advance `ReactionQueue.flush(time)` using fixed-timestep simulation time (`tickNo * dt`), never wall-clock `Date.now()`.
- Keep unit iteration order stable (e.g., sorted by ascending numeric `id`) so floating-point tie-breaks remain identical across platforms.
