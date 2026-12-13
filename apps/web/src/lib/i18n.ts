import { german } from "./translations";
export type Language = "en" | "de";
export const languageStorageKey = "ispeachy.locale";
export function isLanguage(value: unknown): value is Language {
  return value === "en" || value === "de";
}
const numbers = {
  en: new Intl.NumberFormat("en-US", { maximumFractionDigits: 20 }),
  de: new Intl.NumberFormat("de-DE", { maximumFractionDigits: 20 }),
};
const dates = {
  en: new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "medium" }),
  de: new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "medium" }),
};
const times = {
  en: new Intl.DateTimeFormat("en-US", { hour: "2-digit", minute: "2-digit" }),
  de: new Intl.DateTimeFormat("de-DE", { hour: "2-digit", minute: "2-digit" }),
};
const percentages = {
  en: new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
  de: new Intl.NumberFormat("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
};
const calendars = {
  en: new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" }),
  de: new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeZone: "UTC" }),
};
export function calendarDate(value: string, language: Language) {
  const time = Date.parse(value + "T00:00:00Z");
  return Number.isFinite(time) ? calendars[language].format(time) : value;
}
export const dateTime = (value: number, language: Language) =>
  Number.isFinite(value) && Number.isFinite(new Date(value).getTime())
    ? dates[language].format(value)
    : "—";
export const clockTime = (value: number, language: Language) =>
  Number.isFinite(value) && Number.isFinite(new Date(value).getTime())
    ? times[language].format(value)
    : "—";
export const percent = (value: number, language: Language) => percentages[language].format(value);
type Values = Record<string, string | number>;
const patterns = [
  /^JSON assertion (\d+) (?:pointer|operator|expected value)$/,
  /^Enter (-?\d+(?:\.\d+)?) or (?:more|less)\.$/,
  /^Enter at least (\d+) characters?\.$/,
  /^Use (\d+) characters or fewer\.$/,
  /^Select at least (\d+) items?\.$/,
  /^Use (\d+) items or fewer\.$/,
];
export function translate(language: Language, source: string, values: Values = {}): string {
  const key = source.trim();
  if (!key) return source;
  let message =
    language === "de" && Object.hasOwn(german, key) ? german[key as keyof typeof german] : key;
  // Only reviewed bounded numeric diagnostics are pattern-localized. User content is
  // never sent here; unknown diagnostics fall back to their original English text.
  if (language === "de" && message === key) {
    for (const pattern of patterns) {
      const match = pattern.exec(key);
      if (match) {
        const template = key.replace(match[1]!, "{count}");
        if (Object.hasOwn(german, template)) {
          message = german[template as keyof typeof german];
          values = { ...values, count: Number(match[1]) };
        }
        break;
      }
    }
  }
  if (language === "de" && message === key) {
    for (const suffix of [
      ". Refresh monitors before retrying; an uncertain response may have committed.",
      ". Saving may have completed; refresh before retrying.",
    ] as const) {
      if (key.endsWith(suffix)) {
        const prefix = key.slice(0, -suffix.length);
        message =
          (Object.hasOwn(german, prefix) ? german[prefix as keyof typeof german] : prefix) +
          german[suffix];
        break;
      }
    }
  }
  const rendered = message.replace(/\{([a-zA-Z]+)\}/g, (token, name: string) => {
    if (!Object.hasOwn(values, name)) return token;
    const value = values[name]!;
    return typeof value === "number" ? numbers[language].format(value) : value;
  });
  return (
    source.slice(0, source.length - source.trimStart().length) +
    rendered +
    source.slice(source.trimEnd().length)
  );
}
