export function startBackgroundJobs(
  run: (cron: string) => Promise<unknown>,
  options: {
    now?: () => number;
    onError?: (cron: string, error: unknown) => void;
    intervalMs?: number;
  } = {},
): () => Promise<void> {
  const now = options.now ?? Date.now;
  let closed = false,
    running: Promise<void> | undefined,
    cleanupHour: number | undefined;
  const tick = () => {
    if (closed) return Promise.resolve();
    if (running) return running;
    running = (async () => {
      const hour = Math.floor(now() / 3600000);
      for (const cron of [
        "* * * * *",
        "0-59 * * * *",
        ...(cleanupHour !== hour ? ["0 * * * *"] : []),
      ]) {
        if (closed) break;
        try {
          await run(cron);
          if (cron === "0 * * * *") cleanupHour = hour;
        } catch (error) {
          options.onError?.(cron, error);
        }
      }
    })().finally(() => {
      running = undefined;
    });
    return running;
  };
  const timer = setInterval(() => void tick(), options.intervalMs ?? 60000);
  void tick();
  return async () => {
    closed = true;
    clearInterval(timer);
    await running;
  };
}
