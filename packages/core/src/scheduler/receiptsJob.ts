import { logger } from "../log";
import { POLL_FAST_MS, POLL_FAST_WINDOW_MS, POLL_MAX_AGE_MS, POLL_SLOW_MS, POLL_AWAY_MS, SEEN_PING_MS, type JobContext } from "./types";

const log = logger("scheduler");

/** Polling cadence and ping bookkeeping. Times are in-memory: after a restart both run immediately. */
export class ReceiptsCadence {
  #lastPoll: number | null = null;
  #lastPing: number | null = null;
  /** Set while Penfold is in the background: older mail is then checked less often. */
  away = false;

  constructor(private readonly ctx: JobContext) {}

  /** Poll interval right now, or null when no tracked message is young enough. Single DB query. */
  #interval(now = this.ctx.now()): number | null {
    const rows = this.ctx.store.listPollable(now - POLL_MAX_AGE_MS);
    if (rows.length === 0) return null;
    // listPollable returns rows ordered newest-first (sent_at DESC).
    return rows[0]!.sentAt >= now - POLL_FAST_WINDOW_MS ? POLL_FAST_MS : this.away ? POLL_AWAY_MS : POLL_SLOW_MS;
  }

  nextPollAt(): number | null {
    if (!this.ctx.jobs.receipts) return null;
    const now = this.ctx.now();
    const interval = this.#interval(now);
    if (interval === null) return null;
    return this.#lastPoll === null ? now : this.#lastPoll + interval;
  }

  nextPingAt(): number | null {
    if (!this.ctx.jobs.receipts) return null;
    const now = this.ctx.now();
    if (this.#interval(now) === null) return null;
    return this.#lastPing === null ? now : this.#lastPing + SEEN_PING_MS;
  }

  /** Earliest of next poll or ping, computed from a single DB query. */
  nextDueAt(): number | null {
    if (!this.ctx.jobs.receipts) return null;
    const now = this.ctx.now();
    const interval = this.#interval(now);
    if (interval === null) return null;
    const pollAt = this.#lastPoll === null ? now : this.#lastPoll + interval;
    const pingAt = this.#lastPing === null ? now : this.#lastPing + SEEN_PING_MS;
    return Math.min(pollAt, pingAt);
  }

  async run(): Promise<void> {
    const receipts = this.ctx.jobs.receipts;
    if (!receipts) return;
    const now = this.ctx.now();
    const interval = this.#interval(now);
    if (interval === null) return;
    const poll = this.#lastPoll === null ? now : this.#lastPoll + interval;
    if (poll <= now) {
      this.#lastPoll = now;
      try {
        await receipts.pollEvents();
      } catch (err) {
        log.warn("receipt poll failed", { error: err instanceof Error ? err.message : String(err) });
      }
    }
    const ping = this.#lastPing === null ? now : this.#lastPing + SEEN_PING_MS;
    if (ping <= now) {
      this.#lastPing = now;
      try {
        await receipts.seenPing();
      } catch (err) {
        log.warn("seen ping failed", { error: err instanceof Error ? err.message : String(err) });
      }
    }
  }
}
