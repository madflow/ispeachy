import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@ispeachy/ui";
import { connectTheme, parseTheme, type ThemePreference } from "../lib/theme";
import { LanguageSwitcher, useI18n } from "./i18n";

const ThemeContext = createContext<{
  preference: ThemePreference;
  select: (value: ThemePreference) => void;
}>({ preference: "system", select: () => {} });

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [preference, setPreference] = useState<ThemePreference>("system");
  const connection = useRef<ReturnType<typeof connectTheme> | null>(null);
  useEffect(() => {
    const theme = connectTheme(setPreference);
    connection.current = theme;
    return () => {
      theme.disconnect();
      connection.current = null;
    };
  }, []);
  return (
    <ThemeContext.Provider
      value={{ preference, select: (value) => connection.current?.select(value) }}
    >
      {children}
    </ThemeContext.Provider>
  );
}

export function Preferences() {
  const { t } = useI18n();
  const { preference, select } = useContext(ThemeContext);
  const items = [
    { value: "system", label: t("System") },
    { value: "light", label: t("Light") },
    { value: "dark", label: t("Dark") },
  ];
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
      <LanguageSwitcher />
      <Select items={items} value={preference} onValueChange={(value) => select(parseTheme(value))}>
        <SelectTrigger aria-label={t("Theme")} className="w-24">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {items.map(({ value, label }) => (
            <SelectItem key={value} value={value}>
              {label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
