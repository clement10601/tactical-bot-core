/**
 * Deterministic delayed-action queue simulating human reaction latency.
 * Decisions are stamped with `time + delay` and emitted only once simulation time reaches
 * that timestamp, yielding identical replay behavior for identical seeds and ticks.
 */
export class ReactionQueue<TCommand> {
  private pending: { at: number; command: TCommand }[] = [];
  private current: TCommand;

  constructor(initialCommand: TCommand) {
    this.current = initialCommand;
  }

  /**
   * Enqueue a newly decided command to take effect at `executeAt`.
   * Inserted in ascending `executeAt` order (preserving FIFO order for ties) so lowering
   * reaction delay dynamically never gets blocked by an earlier-queued later command.
   */
  enqueue(executeAt: number, command: TCommand): void {
    const entry = { at: executeAt, command };
    let idx = this.pending.length;
    while (idx > 0 && this.pending[idx - 1].at > executeAt) {
      idx--;
    }
    if (idx === this.pending.length) {
      this.pending.push(entry);
    } else {
      this.pending.splice(idx, 0, entry);
    }
  }

  /**
   * Advance the queue to `now` (with floating-point tolerance) and return the active command.
   */
  flush(now: number): TCommand {
    while (this.pending.length > 0 && this.pending[0].at <= now + 1e-9) {
      this.current = this.pending.shift()!.command;
    }
    return this.current;
  }

  /** Number of decisions still waiting for their reaction window to expire. */
  get pendingCount(): number {
    return this.pending.length;
  }

  /** Clear queued future decisions while optionally resetting the active command. */
  clear(resetCommand?: TCommand): void {
    this.pending.length = 0;
    if (resetCommand !== undefined) {
      this.current = resetCommand;
    }
  }
}
