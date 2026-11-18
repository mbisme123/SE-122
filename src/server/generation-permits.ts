export class GenerationPermitPool {
  private active = 0;
  constructor(privateLimit = 3) {
    if (!Number.isSafeInteger(privateLimit) || privateLimit < 1)
      throw new RangeError("Invalid permit limit");
    this.limit = privateLimit;
  }
  private readonly limit: number;
  acquire(): (() => void) | null {
    if (this.active >= this.limit) return null;
    this.active++;
    let released = false;
    return () => {
      if (!released) {
        released = true;
        this.active--;
      }
    };
  }
}
export const productionGenerationPermits = new GenerationPermitPool();
