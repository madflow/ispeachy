import { describe, expect, it } from "vitest";
import { transition } from "./index";
describe("monitor state", () => {
  it("requires two failures, recovers immediately", () => {
    expect(transition("pending", 0, false)).toEqual({
      status: "pending",
      failures: 1,
      recoverySuccesses: 0,
    });
    expect(transition("up", 1, false)).toEqual({
      status: "down",
      failures: 2,
      recoverySuccesses: 0,
    });
    expect(transition("down", 2, true)).toEqual({
      status: "up",
      failures: 0,
      recoverySuccesses: 0,
    });
  });
});
