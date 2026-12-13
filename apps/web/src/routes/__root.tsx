import { createRootRoute, HeadContent, Scripts, Outlet } from "@tanstack/react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { TooltipProvider } from "@ispeachy/ui";
import stylesheet from "../styles.css?url";
import { I18nProvider, useI18n, LanguageSwitcher } from "../ui/i18n";
export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "Ispeachy" },
    ],
    links: [{ rel: "stylesheet", href: stylesheet }],
  }),
  component: Root,
  notFoundComponent: NotFound,
});
function NotFound() {
  const { t } = useI18n();
  return (
    <main className="mx-auto max-w-lg p-16">
      <LanguageSwitcher />
      <h1 className="text-3xl">{t("Page not found")}</h1>
      <a href="/">{t("Back to dashboard")}</a>
    </main>
  );
}
function Root() {
  return (
    <I18nProvider>
      <Document />
    </I18nProvider>
  );
}
function Document() {
  const { language } = useI18n();
  const [client] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: 1, refetchInterval: 30000 } } }),
  );
  return (
    <html lang={language} className="theme">
      <head>
        <HeadContent />
      </head>
      <body>
        <QueryClientProvider client={client}>
          <TooltipProvider>
            <Outlet />
          </TooltipProvider>
        </QueryClientProvider>
        <Scripts />
      </body>
    </html>
  );
}
