export type ObjectStorageWriteFailureKind = 'timeout' | 'status' | 'network';

export class ObjectStorageWriteError extends Error {
  constructor(
    readonly kind: ObjectStorageWriteFailureKind,
    readonly httpStatus?: number,
  ) {
    super(`object storage write failed: ${kind}`);
    this.name = 'ObjectStorageWriteError';
  }
}
