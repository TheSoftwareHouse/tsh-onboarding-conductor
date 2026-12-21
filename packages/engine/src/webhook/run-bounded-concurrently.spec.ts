import { runBoundedConcurrently } from './run-bounded-concurrently';

describe('runBoundedConcurrently', () => {
  it('never runs more than the limit at once and processes every item', async () => {
    let active = 0;
    let peak = 0;
    const processed: number[] = [];

    await runBoundedConcurrently([1, 2, 3, 4, 5, 6, 7], 3, async (item) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setImmediate(resolve));
      processed.push(item);
      active -= 1;
    });

    expect(peak).toBe(3);
    expect(processed.sort()).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it('resolves for an empty list without calling the worker', async () => {
    const worker = jest.fn();

    await runBoundedConcurrently([], 2, worker);

    expect(worker).not.toHaveBeenCalled();
  });

  it('rejects when a worker rejects', async () => {
    await expect(
      runBoundedConcurrently([1, 2], 1, async (item) => {
        if (item === 2) {
          throw new Error('boom');
        }
      }),
    ).rejects.toThrow('boom');
  });
});
