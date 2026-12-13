import { expect, it } from "vitest";
import { translate, isLanguage, dateTime, calendarDate, clockTime, percent } from "./i18n";
import { german } from "./translations";
import { formatLatency } from "./format";
it("allows only en/de and uses safe English fallback without inherited lookups", () => {
  for (const language of ["en", "de"]) expect(isLanguage(language)).toBe(true);
  for (const value of ["DE", "de-DE", "en-US", "fr", null, {}, 1, "__proto__"])
    expect(isLanguage(value)).toBe(false);
  expect(translate("en", "Save monitor")).toBe("Save monitor");
  expect(translate("de", "Save monitor")).toBe("Monitor speichern");
  expect(translate("de", "unknown diagnostic")).toBe("unknown diagnostic");
  expect(translate("de", "constructor")).toBe("constructor");
  expect(translate("de", "__proto__")).toBe("__proto__");
  for (const source of ["", " ", "  \n", " Save monitor "])
    expect(translate("en", source)).toBe(source);
  expect(translate("de", " Save monitor ")).toBe(" Monitor speichern ");
  const uncertain = translate(
    "de",
    "Monitor selection changed; refresh before retrying. Refresh monitors before retrying; an uncertain response may have committed.",
  );
  expect(uncertain).toContain("Monitorauswahl hat sich geändert");
  expect(uncertain).toContain("Änderung bereits gespeichert");
  expect(
    translate("de", "Vendor diagnostic. Saving may have completed; refresh before retrying."),
  ).toContain("Vendor diagnostic. Der Speichervorgang");
});
it("preserves placeholders in every catalog message", () => {
  const placeholders = (value: string) =>
    [...value.matchAll(/\{([a-zA-Z]+)\}/g)].map((m) => m[1]).sort();
  for (const [source, translation] of Object.entries(german)) {
    expect(translation.trim(), source).not.toBe("");
    expect(placeholders(translation), source).toEqual(placeholders(source));
  }
});
it("interpolates once without translating or interpreting user values", () => {
  expect(translate("de", "Delete {name}", { name: "Settings <script>{name}</script>" })).toBe(
    "Settings <script>{name}</script> löschen",
  );
  expect(translate("en", "View {name}", { name: "Settings" })).toBe("View Settings");
  expect(translate("de", "{count} parent monitor is blocking alerts.", { count: 1 })).toBe(
    "1 übergeordneter Monitor blockiert Benachrichtigungen.",
  );
  expect(translate("de", "{count} parent monitors are blocking alerts.", { count: 2 })).toBe(
    "2 übergeordnete Monitore blockieren Benachrichtigungen.",
  );
});
it.each([
  ["Enter at least 1 character.", "Gib mindestens 1 Zeichen ein."],
  ["Use 3650 characters or fewer.", "Verwende höchstens 3.650 Zeichen."],
  ["Select at least 1 item.", "Wähle mindestens 1 Eintrag."],
  ["Select at least 2 items.", "Wähle mindestens 2 Einträge."],
  ["Use 10 items or fewer.", "Verwende höchstens 10 Einträge."],
  ["Enter -0.5 or more.", "Gib mindestens -0,5 ein."],
  ["Enter 1000 or less.", "Gib höchstens 1.000 ein."],
  ["JSON assertion 2 expected value", "JSON-Bedingung 2: erwarteter Wert"],
])("localizes reviewed numeric validation: %s", (source, translated) => {
  expect(translate("de", source)).toBe(translated);
  expect(translate("en", source)).toBe(source);
});
it("formats numbers and calendar dates explicitly without converting wall-clock schedule values", () => {
  expect(formatLatency(1234.56, "de")).toBe("1.234,6");
  expect(formatLatency(1234.56, "en")).toBe("1,234.6");
  expect(percent(99.5, "de")).toBe("99,50");
  expect(percent(99.5, "en")).toBe("99.50");
  expect(calendarDate("2026-11-08", "de")).toBe("08.11.2026");
  expect(calendarDate("2026-11-08", "en")).toBe("Nov 8, 2026");
  for (const value of [NaN, Infinity, 1e30]) {
    expect(dateTime(value, "de")).toBe("—");
    expect(clockTime(value, "en")).toBe("—");
  }
});
