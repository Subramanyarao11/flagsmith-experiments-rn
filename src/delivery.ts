import { countEvents, type QueueStore, type StoredBatch } from './store';
import type { DropReason, DurableEventsEvent, FetchLike } from './types';

/** Statuses the SDK itself retries (Flagsmith SDK spec, event delivery). */
const TRANSIENT_STATUSES = new Set([408, 429, 502, 503, 504]);

export interface DelivererOptions {
  store: QueueStore;
  fetch: FetchLike;
  emit: (event: DurableEventsEvent) => void;
  maxEventAgeMs: number;
  maxEventsPerRequest: number;
  maxRequestBytes: number;
  requestTimeoutMs: number;
  initialDelayMs: number;
  maxDelayMs: number;
  now?: () => number;
  random?: () => number;
}

type Outcome =
  | { kind: 'delivered'; status: number }
  | { kind: 'transient'; reason: string }
  | { kind: 'too_large'; status: number }
  | { kind: 'unauthorised'; status: number }
  | { kind: 'rejected'; status: number };

/** UTF-8 byte length without relying on TextEncoder. */
export function utf8Length(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i++;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

const eventTimestamp = (event: unknown): number | undefined => {
  if (typeof event === 'object' && event !== null && 'timestamp' in event) {
    const value = (event as { timestamp: unknown }).timestamp;
    return typeof value === 'number' ? value : undefined;
  }
  return undefined;
};

const requestKey = (batch: StoredBatch): string =>
  `${batch.endpoint}\n${batch.headers['X-Environment-Key'] ?? ''}`;

/**
 * Sends queued batches oldest first, one request at a time. Successful and
 * permanently rejected batches leave the queue; transient failures keep them
 * and schedule a retry with exponential backoff and full jitter.
 */
export class Deliverer {
  private readonly options: DelivererOptions;
  private readonly now: () => number;
  private readonly random: () => number;
  private running: Promise<void> | null = null;
  private rerun = false;
  private attempt = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  /** After a 413 on a merged request, send the next batch on its own. */
  private splitNext = false;

  constructor(options: DelivererOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
    this.random = options.random ?? Math.random;
  }

  /**
   * Delivers everything currently queued. Concurrent calls share one run; a
   * call made during a run triggers one more pass when it finishes.
   *
   * While a retry is scheduled, only `force` calls (app foregrounded, network
   * back, explicit flush) skip the backoff; new events just wait for it.
   */
  deliver(options: { force?: boolean } = {}): Promise<void> {
    if (this.stopped) {
      return Promise.resolve();
    }
    if (this.retryTimer && !options.force) {
      return Promise.resolve();
    }
    if (this.running) {
      this.rerun = true;
      return this.running;
    }
    this.clearRetry();
    this.running = this.drain().finally(() => {
      this.running = null;
      if (this.rerun && !this.stopped) {
        this.rerun = false;
        this.deliver();
      }
    });
    return this.running;
  }

  stop(): void {
    this.stopped = true;
    this.clearRetry();
  }

  /** Never rejects: a storage failure becomes a scheduled retry. */
  private async drain(): Promise<void> {
    try {
      await this.drainQueue();
    } catch (error) {
      this.scheduleRetry(
        `storage error: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  private async drainQueue(): Promise<void> {
    await this.dropExpired();
    for (;;) {
      if (this.stopped) {
        return;
      }
      const batches = await this.options.store.read();
      const group = this.nextGroup(batches);
      if (!group) {
        this.attempt = 0;
        return;
      }
      const outcome = await this.send(group.batches, group.events);
      const done = await this.handle(outcome, group.batches);
      if (!done) {
        return;
      }
    }
  }

  /** Returns true when the loop should continue with the next group. */
  private async handle(
    outcome: Outcome,
    group: StoredBatch[]
  ): Promise<boolean> {
    const events = countEvents(group);
    switch (outcome.kind) {
      case 'delivered':
        await this.remove(group);
        this.attempt = 0;
        this.options.emit({
          type: 'delivered',
          events,
          status: outcome.status,
        });
        return true;
      case 'transient':
        this.scheduleRetry(outcome.reason);
        return false;
      case 'too_large':
        if (group.length > 1) {
          // Retry the batches one at a time on the next pass.
          this.splitNext = true;
          return true;
        }
        await this.drop(group, 'too_large', outcome.status);
        return true;
      case 'unauthorised':
        await this.dropMatching(group[0]!, 'unauthorised', outcome.status);
        return true;
      case 'rejected':
        await this.drop(group, 'rejected', outcome.status);
        return true;
    }
  }

  private nextGroup(
    batches: StoredBatch[]
  ): { batches: StoredBatch[]; events: unknown[] } | null {
    const first = batches[0];
    if (!first) {
      return null;
    }
    const { maxEventsPerRequest, maxRequestBytes } = this.options;
    const group: StoredBatch[] = [first];
    const events = [...first.events];
    if (!this.splitNext) {
      let bytes = utf8Length(JSON.stringify({ events }));
      for (const batch of batches.slice(1)) {
        if (requestKey(batch) !== requestKey(first)) {
          break;
        }
        const extra = utf8Length(JSON.stringify(batch.events));
        if (
          events.length + batch.events.length > maxEventsPerRequest ||
          bytes + extra > maxRequestBytes
        ) {
          break;
        }
        group.push(batch);
        events.push(...batch.events);
        bytes += extra;
      }
    }
    this.splitNext = false;
    return { batches: group, events };
  }

  private async send(
    group: StoredBatch[],
    events: unknown[]
  ): Promise<Outcome> {
    const first = group[0]!;
    const body = JSON.stringify({ events });
    const controller =
      typeof AbortController !== 'undefined' ? new AbortController() : null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const timeout = new Promise<Outcome>((resolve) => {
      timer = setTimeout(() => {
        controller?.abort();
        resolve({ kind: 'transient', reason: 'timeout' });
      }, this.options.requestTimeoutMs);
    });
    try {
      const request = this.options
        .fetch(first.endpoint, {
          method: 'POST',
          headers: first.headers,
          body,
          ...(controller ? { signal: controller.signal } : {}),
        })
        .then((response): Outcome => {
          const status = response.status || 0;
          if (status >= 200 && status < 300) {
            return { kind: 'delivered', status };
          }
          if (status === 401 || status === 403) {
            return { kind: 'unauthorised', status };
          }
          if (status === 413) {
            return { kind: 'too_large', status };
          }
          if (TRANSIENT_STATUSES.has(status)) {
            return { kind: 'transient', reason: `status ${status}` };
          }
          return { kind: 'rejected', status };
        })
        .catch((error: unknown): Outcome => ({
          kind: 'transient',
          reason: error instanceof Error ? error.message : 'network error',
        }));
      return await Promise.race([request, timeout]);
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }
  }

  private scheduleRetry(reason: string): void {
    if (this.stopped) {
      return;
    }
    this.attempt += 1;
    const { initialDelayMs, maxDelayMs } = this.options;
    const ceiling = Math.min(
      maxDelayMs,
      initialDelayMs * 2 ** (this.attempt - 1)
    );
    // Full jitter, but never shorter than half the initial delay.
    const delayMs = Math.max(
      Math.round(initialDelayMs / 2),
      Math.round(this.random() * ceiling)
    );
    this.clearRetry();
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.deliver();
    }, delayMs);
    this.options.emit({
      type: 'retry_scheduled',
      delayMs,
      attempt: this.attempt,
      reason,
    });
  }

  private clearRetry(): void {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  private async remove(group: StoredBatch[]): Promise<void> {
    const ids = new Set(group.map((batch) => batch.id));
    await this.options.store.update((batches) =>
      batches.filter((batch) => !ids.has(batch.id))
    );
  }

  private async drop(
    group: StoredBatch[],
    reason: DropReason,
    status?: number
  ): Promise<void> {
    await this.remove(group);
    this.options.emit({
      type: 'dropped',
      events: countEvents(group),
      reason,
      ...(status === undefined ? {} : { status }),
    });
  }

  /** Drops every queued batch for the same endpoint and environment key. */
  private async dropMatching(
    sample: StoredBatch,
    reason: DropReason,
    status: number
  ): Promise<void> {
    const key = requestKey(sample);
    let dropped = 0;
    await this.options.store.update((batches) =>
      batches.filter((batch) => {
        if (requestKey(batch) === key) {
          dropped += batch.events.length;
          return false;
        }
        return true;
      })
    );
    this.options.emit({ type: 'dropped', events: dropped, reason, status });
  }

  /** Removes events the server would reject for being too old. */
  private async dropExpired(): Promise<void> {
    const cutoff = this.now() - this.options.maxEventAgeMs;
    const isFresh = (event: unknown) => {
      const timestamp = eventTimestamp(event);
      return timestamp === undefined || timestamp >= cutoff;
    };
    const current = await this.options.store.read();
    if (current.every((batch) => batch.events.every(isFresh))) {
      return;
    }
    let expired = 0;
    await this.options.store.update((batches) =>
      batches.flatMap((batch) => {
        const fresh = batch.events.filter(isFresh);
        expired += batch.events.length - fresh.length;
        if (fresh.length === batch.events.length) {
          return [batch];
        }
        return fresh.length > 0 ? [{ ...batch, events: fresh }] : [];
      })
    );
    if (expired > 0) {
      this.options.emit({
        type: 'dropped',
        events: expired,
        reason: 'expired',
      });
    }
  }
}
