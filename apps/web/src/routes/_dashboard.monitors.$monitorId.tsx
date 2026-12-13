import { createFileRoute } from "@tanstack/react-router";
import { Dashboard } from "../ui/dashboard";
export const Route = createFileRoute("/_dashboard/monitors/$monitorId")({ component: MonitorPage });
function MonitorPage() {
  const { monitorId } = Route.useParams();
  return <Dashboard key={monitorId} tab="Monitors" monitorId={monitorId} />;
}
