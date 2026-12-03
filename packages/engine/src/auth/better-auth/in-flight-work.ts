import { Injectable } from '@nestjs/common';

/** Fire-and-forget auth work (audit writes, membership syncs) that shutdown must wait for. */
@Injectable()
export class InFlightWork {
  private readonly pending = new Set<Promise<unknown>>();

  /** Starts counting a promise as in flight until it settles; returns it unchanged. */
  track<T>(work: Promise<T>): Promise<T> {
    this.pending.add(work);
    const forget = () => this.pending.delete(work);
    work.then(forget, forget);

    return work;
  }

  /** Resolves once nothing is in flight, including work started while draining. */
  async drain(): Promise<void> {
    while (this.pending.size > 0) {
      await Promise.allSettled([...this.pending]);
    }
  }
}
