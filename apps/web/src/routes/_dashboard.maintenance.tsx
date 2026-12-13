import { createFileRoute } from "@tanstack/react-router";
import { Dashboard } from "../ui/dashboard";
export const Route = createFileRoute("/_dashboard/maintenance")({
  component: () => <Dashboard tab="Maintenance" />,
});
