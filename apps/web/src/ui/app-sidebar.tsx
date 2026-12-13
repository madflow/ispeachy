import { useI18n } from "./i18n";
import {
  Activity,
  Bell,
  Globe,
  LayoutDashboard,
  LogOut,
  Settings,
  Wrench,
  Server,
} from "lucide-react";
import { Link } from "@tanstack/react-router";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@ispeachy/ui";

const navigation = [
  { title: "Monitors", to: "/monitors", icon: LayoutDashboard },
  { title: "Incidents", to: "/incidents", icon: Activity },
  { title: "Notifications", to: "/notifications", icon: Bell },
  { title: "Status pages", to: "/status-pages", icon: Globe },
  { title: "Maintenance", to: "/maintenance", icon: Wrench },
  { title: "Agents", to: "/agents", icon: Server },
  { title: "Settings", to: "/settings", icon: Settings },
] as const;
export type Tab = (typeof navigation)[number]["title"];

export function AppSidebar({
  tab,
  monitorCount,
  email,
  onSignOut,
  signingOut,
}: {
  tab: Tab;
  monitorCount: number;
  email: string;
  onSignOut: () => void;
  signingOut: boolean;
}) {
  const { t } = useI18n();

  const { isMobile, state, setOpenMobile } = useSidebar();
  const showTooltips = !isMobile && state === "collapsed";
  return (
    <Sidebar
      collapsible="icon"
      mobileLabel={t("Sidebar")}
      mobileDescription={t("Displays the mobile sidebar.")}
    >
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              size="lg"
              tooltip={showTooltips ? "Ispeachy" : undefined}
              render={<Link to="/monitors" />}
            >
              <Activity />
              <span>ispeachy.</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupContent>
            <nav aria-label={t("Main navigation")}>
              <SidebarMenu>
                {navigation.map((item) => (
                  <SidebarMenuItem key={item.title}>
                    <SidebarMenuButton
                      isActive={tab === item.title}
                      aria-current={tab === item.title ? "page" : undefined}
                      tooltip={showTooltips ? t(item.title) : undefined}
                      render={<Link to={item.to} />}
                      onClick={() => {
                        if (isMobile) setOpenMobile(false);
                      }}
                    >
                      <item.icon />
                      <span>{t(item.title)}</span>
                    </SidebarMenuButton>
                    {item.title === "Monitors" && (
                      <SidebarMenuBadge>{monitorCount}</SidebarMenuBadge>
                    )}
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            </nav>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter>
        <p className="truncate px-3 text-xs text-muted-foreground group-data-[collapsible=icon]:hidden">
          {email}
        </p>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              tooltip={showTooltips ? t("Sign out") : undefined}
              onClick={onSignOut}
              disabled={signingOut}
            >
              <LogOut />
              <span>{t("Sign out")}</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
    </Sidebar>
  );
}
