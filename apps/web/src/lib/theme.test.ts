import { runInNewContext } from "node:vm";
import { afterEach, expect, it, vi } from "vitest";
import { connectTheme, parseTheme, themeScript } from "./theme";

afterEach(() => vi.unstubAllGlobals());

function browser(stored: string | null, dark: boolean, blocked = false) {
  const device = Object.assign(new EventTarget(), { matches: dark });
  const matchMedia = vi.fn(() => device);
  const localStorage = {
    getItem: vi.fn(() => {
      if (blocked) throw Error("denied");
      return stored;
    }),
    setItem: vi.fn(() => {
      if (blocked) throw Error("denied");
    }),
  };
  const window = Object.assign(new EventTarget(), { matchMedia, localStorage });
  const toggle = vi.fn();
  const document = { documentElement: { classList: { toggle } } };
  vi.stubGlobal("window", window);
  vi.stubGlobal("document", document);
  const change = vi.fn();
  return {
    toggle,
    change,
    localStorage,
    bootstrap: () => runInNewContext(themeScript, { document, localStorage, matchMedia }),
    connect: () => connectTheme(change),
    device(matches: boolean) {
      device.matches = matches;
      device.dispatchEvent(new Event("change"));
    },
    storage(
      newValue: string | null,
      key: string | null = "ispeachy.theme",
      storageArea = localStorage,
    ) {
      window.dispatchEvent(Object.assign(new Event("storage"), { newValue, key, storageArea }));
    },
  };
}

it.each([null, "unknown", "system", "light", "dark"])(
  "resolves %s consistently before and after hydration",
  (stored) => {
    const expected = stored === "light" || stored === "dark" ? stored : "system";
    expect(parseTheme(stored)).toBe(expected);
    for (const dark of [true, false]) {
      const env = browser(stored, dark);
      const resolved = expected === "system" ? dark : expected === "dark";
      env.bootstrap();
      expect(env.toggle).toHaveBeenCalledWith("dark", resolved);
      env.toggle.mockClear();
      const theme = env.connect();
      expect(env.toggle).toHaveBeenCalledWith("dark", resolved);
      expect(env.change).toHaveBeenCalledWith(expected);
      theme.disconnect();
    }
  },
);

it("follows device changes only in system mode, syncs local storage and disconnects", () => {
  const env = browser(null, false);
  const theme = env.connect();
  env.device(true);
  expect(env.toggle).toHaveBeenLastCalledWith("dark", true);
  theme.select("light");
  expect(env.localStorage.setItem).toHaveBeenCalledWith("ispeachy.theme", "light");
  env.device(false);
  env.device(true);
  env.storage("dark", "unrelated");
  env.storage("dark", "ispeachy.theme", { ...env.localStorage });
  expect(env.toggle).toHaveBeenLastCalledWith("dark", false);
  env.storage("invalid");
  expect(env.change).toHaveBeenLastCalledWith("system");
  expect(env.toggle).toHaveBeenLastCalledWith("dark", true);
  env.storage("light");
  expect(env.toggle).toHaveBeenLastCalledWith("dark", false);
  env.storage(null, null);
  expect(env.change).toHaveBeenLastCalledWith("system");
  expect(env.localStorage.setItem).toHaveBeenCalledTimes(1);
  theme.disconnect();
  env.toggle.mockClear();
  env.device(false);
  env.storage("dark");
  expect(env.toggle).not.toHaveBeenCalled();
});

it("uses the device then retains an in-memory override when storage is denied", () => {
  const env = browser("light", true, true);
  env.bootstrap();
  const theme = env.connect();
  expect(env.toggle.mock.calls).toEqual([
    ["dark", true],
    ["dark", true],
  ]);
  theme.select("light");
  env.device(false);
  env.device(true);
  expect(env.change).toHaveBeenLastCalledWith("light");
  expect(env.toggle).toHaveBeenLastCalledWith("dark", false);
  theme.disconnect();
});
