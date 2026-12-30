/** Runs at most `max` tasks at once; the rest wait their turn. */
export function createLimiter(max: number): <T>(task: () => Promise<T>) => Promise<T> {
  const cap = Math.max(1, Math.floor(max));
  let active = 0;
  const waiting: (() => void)[] = [];
  const release = () => {
    const next = waiting.shift();
    if (next) {
      // Transfer the slot directly to the next waiter without decrementing `active`.
      next();
    } else {
      active--;
    }
  };
  return async (task) => {
    if (active < cap) {
      active++;
    } else {
      await new Promise<void>((resolve) => { waiting.push(resolve); });
    }
    try {
      return await task();
    } finally {
      release();
    }
  };
}
