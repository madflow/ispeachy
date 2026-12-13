# Shared UI

Use stock components from the official shadcn registry with preset **b1oVxtT6**: Base UI / Sera, neutral colors and charts, Figtree, Lucide, pointer cursors.

## Policy

- Keep generated primitives and their styles/interaction logic unmodified, apart from formatting and necessary monorepo path/export wiring.
- Prefer an existing registry component over handwritten replacements for sidebars, menus, dialogs, selects, checkboxes, breadcrumbs, alerts, empty states, etc.
- Compose product-specific content, navigation, mutations, and layout in apps/web/src/ui. Do not fork a primitive to add application behavior.
- Add components through the existing TanStack Start configuration, not by scaffolding a replacement application:

```sh
pnpm dlx shadcn@latest add <component> --cwd apps/web
```

Review generated changes before overwriting existing components. Export new primitives from src/index.tsx. Hooks live in this package; add explicit .ts subpath exports as needed (the general component subpath pattern targets .tsx). The registry's cn helper dependency is used directly.

The dashboard's AppSidebar composes the stock SidebarProvider/Sidebar/Menu/Inset/Trigger components. Mobile navigation closes the drawer from the application callback. Tooltips are enabled for collapsed desktop navigation only. TooltipProvider is installed at the app root.

Verify with pnpm check, pnpm build, and PLAYWRIGHT_PORT=3002 pnpm test:e2e when the live dev stack occupies port 3000.
