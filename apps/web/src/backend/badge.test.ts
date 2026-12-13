import { expect, it } from "vitest";
import { badgeStatus, statusBadge } from "./badge";
const up = { status: "up" as const, paused: false, lastChecked: 1 };
it("does not claim operational for empty, missing, paused or unknown coverage", () => {
  expect(badgeStatus([])).toBe("unknown");
  expect(badgeStatus([up], true)).toBe("unknown");
  expect(badgeStatus([{ ...up, paused: true }])).toBe("unknown");
  expect(badgeStatus([{ ...up, lastChecked: null }])).toBe("unknown");
  expect(badgeStatus([{ ...up, status: "stale" }])).toBe("unknown");
  expect(badgeStatus([up])).toBe("operational");
});
it("prioritizes confirmed DOWN, then unknown coverage, then maintenance", () => {
  const down = { ...up, status: "down" as const },
    work = { ...up, status: "maintenance" as const },
    stale = { ...up, status: "stale" as const };
  expect(badgeStatus([up, down, work, stale])).toBe("down");
  expect(badgeStatus([up, work, stale])).toBe("unknown");
  expect(badgeStatus([up, work])).toBe("maintenance");
  expect(badgeStatus([up, { ...down, paused: true }])).toBe("operational");
});
it("escapes XML text and attributes, bounds label size and removes illegal Unicode", () => {
  const svg = statusBadge("<script>&\"'\u0000\ud800", "down");
  expect(svg).not.toContain("<script>");
  expect(svg).toContain("&lt;script&gt;&amp;&quot;&apos;");
  expect(svg).not.toContain("\u0000");
  expect(svg).not.toContain("\ud800");
  expect(statusBadge("x".repeat(10000), "unknown").length).toBeLessThan(1100);
  expect(statusBadge("🍑".repeat(100), "operational")).toContain("🍑".repeat(40));
});
