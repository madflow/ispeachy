import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@ispeachy/ui";
import { isLanguage, languageStorageKey, translate, type Language } from "../lib/i18n";
type Translation = (source: string, values?: Record<string, string | number>) => string;
const Context = createContext<{
  language: Language;
  t: Translation;
  setLanguage: (language: Language) => void;
}>({
  language: "en",
  t: (source, values) => translate("en", source, values),
  setLanguage: () => {},
});
export function I18nProvider({ children }: { children: ReactNode }) {
  // The server and first client render always agree. Browser-only preference
  // loading happens after hydration; no per-request locale is stored globally.
  const [language, setState] = useState<Language>("en");
  useEffect(() => {
    try {
      const stored = localStorage.getItem(languageStorageKey);
      if (isLanguage(stored)) setState(stored);
    } catch {
      /* Storage denial must not disable the UI. */
    }
    const sync = (event: StorageEvent) => {
      if (event.storageArea !== null) {
        try {
          if (event.storageArea !== window.localStorage) return;
        } catch {
          return;
        }
      }
      if (event.key !== null && event.key !== languageStorageKey) return;
      setState(isLanguage(event.newValue) ? event.newValue : "en");
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);
  const setLanguage = useCallback((value: Language) => {
    if (!isLanguage(value)) return;
    setState(value);
    try {
      localStorage.setItem(languageStorageKey, value);
    } catch {
      /* A usable in-memory choice is sufficient. */
    }
  }, []);
  const t = useCallback<Translation>(
    (source, values) => translate(language, source, values),
    [language],
  );
  const value = useMemo(() => ({ language, t, setLanguage }), [language, t, setLanguage]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
export function useI18n() {
  return useContext(Context);
}
export function LanguageSwitcher() {
  const { language, setLanguage } = useI18n();
  return (
    <Select
      value={language}
      items={[
        { value: "en", label: "English" },
        { value: "de", label: "Deutsch" },
      ]}
      onValueChange={(value) => {
        if (isLanguage(value)) setLanguage(value);
      }}
    >
      <SelectTrigger aria-label="Language / Sprache" className="w-32">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="en">English</SelectItem>
        <SelectItem value="de">Deutsch</SelectItem>
      </SelectContent>
    </Select>
  );
}
