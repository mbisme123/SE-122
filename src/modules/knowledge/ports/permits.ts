export type IndexingPermitPort = {
  tryAcquire(): (() => void) | null;
};
