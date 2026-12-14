import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Monitor, Moon, Sun } from "lucide-react";
import { connectTheme, type ThemePreference } from "../lib/theme";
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
  const group = useId();
  const items = [
    { value: "light", label: t("Light"), icon: Sun },
    { value: "dark", label: t("Dark"), icon: Moon },
    { value: "system", label: t("System"), icon: Monitor },
  ] as const;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
      <LanguageSwitcher />
      <div role="radiogroup" aria-label={t("Theme")} className="flex border bg-muted p-0.5">
        {items.map(({ value, label, icon: Icon }) => (
          <label key={value} title={label} className="cursor-pointer">
            <input
              type="radio"
              name={group}
              value={value}
              aria-label={label}
              checked={preference === value}
              onChange={() => select(value)}
              className="peer sr-only"
            />
            <span className="grid size-8 place-items-center text-muted-foreground hover:text-foreground peer-checked:bg-primary peer-checked:text-primary-foreground peer-focus-visible:ring-2 peer-focus-visible:ring-ring">
              <Icon className="size-4" aria-hidden="true" />
            </span>
          </label>
        ))}
      </div>
    </div>
  );
}
