export type ThemePreference = "system" | "light" | "dark";
type Appearance = Exclude<ThemePreference, "system">;
const key = "ispeachy.theme";
const query = "(prefers-color-scheme: dark)";

// Runs before the stylesheet and hydration. Only static constants enter this script.
export const themeScript = `(() => {
  let value;
  try { value = localStorage.getItem("${key}"); } catch {}
  document.documentElement.classList.toggle("dark",
    value === "dark" || (value !== "light" && matchMedia("${query}").matches));
})();`;

export function parseTheme(value: unknown): ThemePreference {
  return value === "light" || value === "dark" ? value : "system";
}

export function connectTheme(onChange: (value: ThemePreference) => void) {
  const device = window.matchMedia(query);
  let preference: ThemePreference = "system";
  function apply() {
    const appearance: Appearance =
      preference === "system" ? (device.matches ? "dark" : "light") : preference;
    document.documentElement.classList.toggle("dark", appearance === "dark");
  }
  function update(value: unknown) {
    preference = parseTheme(value);
    apply();
    onChange(preference);
  }
  function onDeviceChange() {
    if (preference === "system") apply();
  }
  function onStorage(event: StorageEvent) {
    if (event.key !== null && event.key !== key) return;
    try {
      if (event.storageArea && event.storageArea !== window.localStorage) return;
    } catch {
      return;
    }
    update(event.newValue);
  }
  let stored: string | null = null;
  try {
    stored = window.localStorage.getItem(key);
  } catch {
    // Use the device preference when storage is disabled.
  }
  update(stored);
  device.addEventListener("change", onDeviceChange);
  window.addEventListener("storage", onStorage);
  return {
    select(value: ThemePreference) {
      update(value);
      try {
        window.localStorage.setItem(key, value);
      } catch {
        // Keep the in-memory choice until navigation.
      }
    },
    disconnect() {
      device.removeEventListener("change", onDeviceChange);
      window.removeEventListener("storage", onStorage);
    },
  };
}
