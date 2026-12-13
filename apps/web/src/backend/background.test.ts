import { afterEach, expect, it, vi } from "vitest";
import { startBackgroundJobs } from "./background";
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});
it("starts all jobs, then checks/notifications every minute and retention each hour", async () => {
  vi.useFakeTimers();
  let clock = 0;
  const run = vi.fn(async (_cron: string) => {});
  const stop = startBackgroundJobs(run, { now: () => clock });
  await vi.advanceTimersByTimeAsync(0);
  expect(run.mock.calls.map(([cron]) => cron)).toEqual(["* * * * *", "0-59 * * * *", "0 * * * *"]);
  await vi.advanceTimersByTimeAsync(60000);
  expect(run.mock.calls.map(([cron]) => cron)).toHaveLength(5);
  clock = 3600000;
  await vi.advanceTimersByTimeAsync(60000);
  expect(run.mock.calls.filter(([cron]) => cron === "0 * * * *")).toHaveLength(2);
  await stop();
  const count = run.mock.calls.length;
  await vi.advanceTimersByTimeAsync(120000);
  expect(run).toHaveBeenCalledTimes(count);
});
it("does not overlap a still-running check cycle", async () => {
  vi.useFakeTimers();
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const run = vi.fn(async (cron: string) => {
    if (cron === "* * * * *") await pending;
  });
  const stop = startBackgroundJobs(run);
  await vi.advanceTimersByTimeAsync(180000);
  expect(run).toHaveBeenCalledTimes(1);
  const stopped = stop();
  release();
  await stopped;
  expect(run).toHaveBeenCalledTimes(1);
});
it("reports failures, continues other jobs, and retries failed retention", async () => {
  vi.useFakeTimers();
  let attempts = 0;
  const onError = vi.fn();
  const run = vi.fn(async (cron: string) => {
    if (cron === "0 * * * *" && attempts++ === 0) throw new Error("cleanup failed");
  });
  const stop = startBackgroundJobs(run, { onError });
  await vi.advanceTimersByTimeAsync(0);
  expect(onError).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(60000);
  expect(attempts).toBe(2);
  await stop();
});
