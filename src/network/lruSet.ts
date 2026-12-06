/** Bounded set with least-recently-inserted eviction (used for `seenPackets` dedup caches). */
export class LruSet<T> {
  private readonly items = new Map<T, true>();

  constructor(private readonly capacity: number) {
    if (capacity < 1) throw new Error('LruSet capacity must be >= 1');
  }

  has(value: T): boolean {
    return this.items.has(value);
  }

  add(value: T): void {
    if (this.items.has(value)) this.items.delete(value);
    this.items.set(value, true);
    if (this.items.size > this.capacity) {
      const oldest = this.items.keys().next().value as T;
      this.items.delete(oldest);
    }
  }

  clear(): void {
    this.items.clear();
  }

  get size(): number {
    return this.items.size;
  }
}
