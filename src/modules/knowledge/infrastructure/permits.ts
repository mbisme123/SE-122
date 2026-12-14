export class IndexingPermitPool {
  private count = 0;
  private readonly limit: number;

  constructor(limit = 4) {
    if (!Number.isSafeInteger(limit) || limit < 1)
      throw new RangeError("Invalid permit limit");
    this.limit = limit;
  }

  get active(): number {
    return this.count;
  }

  tryAcquire(): (() => void) | null {
    if (this.count >= this.limit) return null;
    this.count++;
    let released = false;
    return () => {
      if (!released) {
        released = true;
        this.count--;
      }
    };
  }
}

export const productionIndexingPermits = new IndexingPermitPool();
