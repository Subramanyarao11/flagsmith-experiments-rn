import { parseQueue, QueueStore, type StoredBatch } from '../store';
import { MemoryStorage } from './helpers';

const batch = (id: string, events: number): StoredBatch => ({
  id,
  endpoint: 'https://example.test/api/v1/events',
  headers: { 'X-Environment-Key': 'env' },
  events: Array.from({ length: events }, (_, i) => ({ n: `${id}-${i}` })),
  queuedAt: 1,
});

describe('QueueStore', () => {
  it('persists batches so a new instance reads them back', async () => {
    const storage = new MemoryStorage();
    await new QueueStore(storage, 'q', 100).append(batch('a', 2));

    const reopened = await new QueueStore(storage, 'q', 100).read();
    expect(reopened.map((b) => b.id)).toEqual(['a']);
  });

  it('keeps concurrent appends and removals consistent', async () => {
    const store = new QueueStore(new MemoryStorage(), 'q', 100);
    await Promise.all([
      store.append(batch('a', 1)),
      store.append(batch('b', 1)),
      store.update((batches) => batches.filter((b) => b.id !== 'a')),
      store.append(batch('c', 1)),
    ]);
    expect((await store.read()).map((b) => b.id)).toEqual(['b', 'c']);
  });

  it('drops the oldest events once the cap is exceeded', async () => {
    const store = new QueueStore(new MemoryStorage(), 'q', 5);
    await store.append(batch('a', 3));
    const result = await store.append(batch('b', 4));

    expect(result).toEqual({ dropped: 2, queued: 5 });
    const batches = await store.read();
    expect(batches.map((b) => b.events.length)).toEqual([1, 4]);
    expect(batches[0]!.events).toEqual([{ n: 'a-2' }]);
  });

  it('rejects the append and keeps the previous state when storage fails', async () => {
    const storage = new MemoryStorage();
    const store = new QueueStore(storage, 'q', 100);
    await store.append(batch('a', 1));
    storage.failWrites = true;

    await expect(store.append(batch('b', 1))).rejects.toThrow('disk full');
    expect((await store.read()).map((b) => b.id)).toEqual(['a']);
  });
});

describe('parseQueue', () => {
  it('returns an empty queue for missing or corrupt data', () => {
    expect(parseQueue(null)).toEqual([]);
    expect(parseQueue('{not json')).toEqual([]);
    expect(parseQueue(JSON.stringify({ version: 2, batches: [] }))).toEqual([]);
  });

  it('skips malformed batches but keeps valid ones', () => {
    const raw = JSON.stringify({
      version: 1,
      batches: [batch('ok', 1), { id: 'broken' }],
    });
    expect(parseQueue(raw).map((b) => b.id)).toEqual(['ok']);
  });
});
