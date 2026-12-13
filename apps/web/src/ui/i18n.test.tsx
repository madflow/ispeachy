import { expect, it, vi } from "vitest";
import { renderToString } from "react-dom/server";
import { I18nProvider, useI18n } from "./i18n";
function Probe() {
  const { language, t } = useI18n();
  return <span lang={language}>{t("Welcome back")}</span>;
}
it("renders deterministic English for SSR without accessing browser preference storage", () => {
  const getItem = vi.fn(() => {
    throw new Error("Browser storage must not be read during SSR");
  });
  vi.stubGlobal("localStorage", { getItem });
  try {
    const render = () =>
      renderToString(
        <I18nProvider>
          <Probe />
        </I18nProvider>,
      );
    expect(render()).toBe('<span lang="en">Welcome back</span>');
    expect(render()).toBe('<span lang="en">Welcome back</span>');
    expect(getItem).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});
