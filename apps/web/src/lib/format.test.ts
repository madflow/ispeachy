import { expect, it } from "vitest";
import { formatLatency } from "./format";

it.each([
  [29.49699999999575, "29.5"],
  [0, "0"],
  [0.045, "0"],
  [1234.56789, "1,234.6"],
  [30000, "30,000"],
  [null, "—"],
  [undefined, "—"],
  [NaN, "—"],
  [Infinity, "—"],
  [-1, "—"],
] as const)("formats latency %s as %s", (value, expected) => {
  expect(formatLatency(value)).toBe(expected);
});
