import { InFlightWork } from './in-flight-work';

describe('InFlightWork', () => {
  const deferred = () => {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => (resolve = done));

    return { promise, resolve };
  };

  it('resolves at once when nothing is in flight', async () => {
    await expect(new InFlightWork().drain()).resolves.toBeUndefined();
  });

  it('waits for tracked work to settle, and returns the tracked promise', async () => {
    const sut = new InFlightWork();
    const work = deferred();
    const tracked = sut.track(work.promise);
    let drained = false;

    const draining = sut.drain().then(() => (drained = true));
    await new Promise((resolve) => setImmediate(resolve));
    expect(drained).toBe(false);
    expect(tracked).toBe(work.promise);

    work.resolve();
    await draining;

    expect(drained).toBe(true);
  });

  it('waits for work started while draining', async () => {
    const sut = new InFlightWork();
    const first = deferred();
    const second = deferred();
    let drained = false;
    sut.track(first.promise);

    const draining = sut.drain().then(() => (drained = true));
    sut.track(second.promise);
    first.resolve();
    await new Promise((resolve) => setImmediate(resolve));
    expect(drained).toBe(false);

    second.resolve();
    await draining;

    expect(drained).toBe(true);
  });

  it('drains past work that rejected', async () => {
    const sut = new InFlightWork();
    sut.track(Promise.reject(new Error('boom'))).catch(() => undefined);

    await expect(sut.drain()).resolves.toBeUndefined();
  });
});
