import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Monitor, Moon, Sun } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@ispeachy/ui";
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
  const themes = {
    light: { label: t("Light"), icon: Sun },
    dark: { label: t("Dark"), icon: Moon },
    system: { label: t("System"), icon: Monitor },
  };
  const items = Object.entries(themes).map(([value, theme]) => ({ value, ...theme }));
  const { label, icon: ThemeIcon } = themes[preference];
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
      <LanguageSwitcher />
      <Select items={items} value={preference} onValueChange={(value) => select(parseTheme(value))}>
        <SelectTrigger aria-label={t("Theme")} title={label} className="px-2">
          <ThemeIcon aria-hidden="true" className="size-4" />
          <span className="sr-only">{label}</span>
        </SelectTrigger>
        <SelectContent align="end" alignItemWithTrigger={false}>
          {items.map(({ value, label, icon: Icon }) => (
            <SelectItem key={value} value={value}>
              <Icon aria-hidden="true" />
              {label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
