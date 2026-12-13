import type { Language } from "./i18n";
const milliseconds = {
  en: new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 }),
  de: new Intl.NumberFormat("de-DE", { maximumFractionDigits: 1 }),
};

// Keep raw timing precision in storage; round only the displayed value.
export function formatLatency(value: number | null | undefined, language: Language = "en"): string {
  return value == null || !Number.isFinite(value) || value < 0
    ? "—"
    : milliseconds[language].format(value);
}
