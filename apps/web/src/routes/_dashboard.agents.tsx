import { createFileRoute } from "@tanstack/react-router";
import { Dashboard } from "../ui/dashboard";
export const Route = createFileRoute("/_dashboard/agents")({
  component: () => <Dashboard tab="Agents" />,
});
