/**
 * Runs `worker` over `items` with at most `limit` operations in flight at once, so a large batch
 * (a poll's due-work candidates, a sweep's dead-lettered ids after a worker outage, or a "resend
 * all") cannot fan out one connection-pool acquisition per item.
 */
export async function runBoundedConcurrently<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  const inFlight = new Set<Promise<void>>();

  for (const item of items) {
    const operation = worker(item);

    inFlight.add(operation);
    operation.then(
      () => inFlight.delete(operation),
      () => inFlight.delete(operation),
    );

    if (inFlight.size >= limit) {
      await Promise.race(inFlight);
    }
  }

  await Promise.all(inFlight);
}
