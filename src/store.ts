import type { StorageAdapter } from './types';

/** One batch exactly as the SDK tried to send it. */
export interface StoredBatch {
  id: string;
  endpoint: string;
  headers: Record<string, string>;
  events: unknown[];
  queuedAt: number;
}

interface QueueFileV1 {
  version: 1;
  batches: StoredBatch[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isStringRecord = (value: unknown): value is Record<string, string> =>
  isRecord(value) && Object.values(value).every((v) => typeof v === 'string');

const isStoredBatch = (value: unknown): value is StoredBatch =>
  isRecord(value) &&
  typeof value.id === 'string' &&
  typeof value.endpoint === 'string' &&
  isStringRecord(value.headers) &&
  Array.isArray(value.events) &&
  typeof value.queuedAt === 'number';

export const countEvents = (batches: readonly StoredBatch[]): number =>
  batches.reduce((total, batch) => total + batch.events.length, 0);

/**
 * Persistent FIFO of event batches. Every operation runs exclusively, in call
 * order, so concurrent appends and removals cannot overwrite each other.
 */
export class QueueStore {
  private readonly storage: StorageAdapter;
  private readonly key: string;
  private readonly maxEvents: number;
  private batches: StoredBatch[] | null = null;
  private tail: Promise<unknown> = Promise.resolve();

  constructor(storage: StorageAdapter, key: string, maxEvents: number) {
    this.storage = storage;
    this.key = key;
    this.maxEvents = maxEvents;
  }

  /** Current batches, oldest first. */
  read(): Promise<StoredBatch[]> {
    return this.exclusive(async () => [...(await this.load())]);
  }

  /**
   * Appends a batch and persists it before resolving. Returns how many of the
   * oldest events were dropped to stay within the cap.
   */
  append(batch: StoredBatch): Promise<{ dropped: number; queued: number }> {
    return this.exclusive(async () => {
      const next = [...(await this.load()), batch];
      let dropped = 0;
      while (countEvents(next) > this.maxEvents && next.length > 0) {
        const oldest = next[0]!;
        const excess = countEvents(next) - this.maxEvents;
        if (oldest.events.length <= excess) {
          next.shift();
          dropped += oldest.events.length;
        } else {
          next[0] = { ...oldest, events: oldest.events.slice(excess) };
          dropped += excess;
        }
      }
      await this.save(next);
      return { dropped, queued: countEvents(next) };
    });
  }

  /** Applies `change` to the queue and persists the result. */
  update(
    change: (batches: StoredBatch[]) => StoredBatch[]
  ): Promise<StoredBatch[]> {
    return this.exclusive(async () => {
      const next = change([...(await this.load())]);
      await this.save(next);
      return [...next];
    });
  }

  private async load(): Promise<StoredBatch[]> {
    if (this.batches) {
      return this.batches;
    }
    let raw: string | null = null;
    try {
      raw = await this.storage.getItem(this.key);
    } catch {
      raw = null;
    }
    this.batches = parseQueue(raw);
    return this.batches;
  }

  private async save(batches: StoredBatch[]): Promise<void> {
    const file: QueueFileV1 = { version: 1, batches };
    await this.storage.setItem(this.key, JSON.stringify(file));
    this.batches = batches;
  }

  private exclusive<T>(task: () => Promise<T>): Promise<T> {
    const run = this.tail.then(task, task);
    this.tail = run.catch(() => undefined);
    return run;
  }
}

/** Reads a stored queue, discarding anything malformed instead of throwing. */
export function parseQueue(raw: string | null): StoredBatch[] {
  if (!raw) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      isRecord(parsed) &&
      parsed.version === 1 &&
      Array.isArray(parsed.batches)
    ) {
      return parsed.batches.filter(isStoredBatch);
    }
  } catch {
    // Corrupt JSON: start with an empty queue rather than crash the app.
  }
  return [];
}
