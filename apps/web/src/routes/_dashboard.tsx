import { createFileRoute, Outlet } from "@tanstack/react-router";
import { SidebarProvider } from "@ispeachy/ui";
export const Route = createFileRoute("/_dashboard")({ ssr: false, component: DashboardLayout });
function DashboardLayout() {
  return (
    <SidebarProvider>
      <Outlet />
    </SidebarProvider>
  );
}
