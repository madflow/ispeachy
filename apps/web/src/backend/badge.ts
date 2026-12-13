import type { MonitorView } from "@ispeachy/contracts";
type BadgeState = "operational" | "down" | "maintenance" | "unknown";
export function badgeStatus(
  monitors: Pick<MonitorView, "status" | "paused" | "lastChecked">[],
  missing = false,
): BadgeState {
  const active = monitors.filter((m) => !m.paused);
  const states = active.map((m) =>
    m.status === "maintenance"
      ? "maintenance"
      : m.lastChecked === null
        ? "unknown"
        : m.status === "up"
          ? "operational"
          : m.status === "down"
            ? "down"
            : "unknown",
  );
  if (states.includes("down")) return "down";
  if (missing || !states.length || states.includes("unknown")) return "unknown";
  return states.includes("maintenance") ? "maintenance" : "operational";
}
function escape(value: string) {
  return value.replace(
    /[&<>"']/g,
    (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[char]!,
  );
}
export function statusBadge(title: string, state: BadgeState) {
  // XML 1.0 forbids controls, isolated surrogates and U+FFFE/U+FFFF.
  const label =
    Array.from(title)
      .filter((char) => {
        const code = char.codePointAt(0)!;
        return (
          code >= 32 &&
          code !== 127 &&
          (code < 0xd800 || code > 0xdfff) &&
          code !== 0xfffe &&
          code !== 0xffff
        );
      })
      .slice(0, 40)
      .join("") || "status";
  const labelWidth = Math.max(50, Array.from(label).length * 7 + 12),
    stateWidth = state.length * 7 + 16,
    width = labelWidth + stateWidth;
  const fill = {
    operational: "#15803d",
    down: "#b91c1c",
    maintenance: "#1d4ed8",
    unknown: "#52525b",
  }[state];
  const text = escape(label),
    description = text + ": " + state;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="20" viewBox="0 0 ${width} 20" role="img" aria-label="${description}"><title>${description}</title><rect width="${labelWidth}" height="20" fill="#374151"/><rect x="${labelWidth}" width="${stateWidth}" height="20" fill="${fill}"/><g fill="#fff" font-family="Verdana,DejaVu Sans,sans-serif" font-size="11" text-anchor="middle"><text x="${labelWidth / 2}" y="14" textLength="${labelWidth - 12}" lengthAdjust="spacingAndGlyphs">${text}</text><text x="${labelWidth + stateWidth / 2}" y="14">${state}</text></g></svg>`;
}
