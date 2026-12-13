import { createFileRoute } from "@tanstack/react-router";
import { Dashboard } from "../ui/dashboard";
export const Route = createFileRoute("/_dashboard/monitors/")({
  component: () => <Dashboard tab="Monitors" />,
});
