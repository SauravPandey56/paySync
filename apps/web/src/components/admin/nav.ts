import { Building2, ChartColumn, CreditCard, HeartPulse, Layers, LayoutDashboard, ListOrdered, Plug, Repeat, Scale, Settings, ShieldCheck, TriangleAlert, UserCog, Users, Webhook, type LucideIcon } from "lucide-react";

export interface NavItem { path: string; label: string; icon: LucideIcon; /** Hidden from other roles. The API refuses them as well. */ superadminOnly?: boolean }
/** The sidebar's groups and the breadcrumb both come from here. */
export const SECTIONS: Array<{ label: string; /** What the breadcrumb calls the group, where that reads better. */ crumb?: string; items: NavItem[] }> = [
  { label: "Overview", items: [{ path: "", label: "Dashboard", icon: LayoutDashboard }] },
  { label: "Platform", items: [
    { path: "/tenants", label: "Workspaces", icon: Building2 }, { path: "/users", label: "Users & roles", icon: Users }, { path: "/payments", label: "Payments", icon: CreditCard },
    { path: "/events", label: "Webhook events", icon: Webhook }, { path: "/reconciliation", label: "Reconciliation", icon: Scale }, { path: "/gateways", label: "Gateways", icon: Plug },
  ] },
  { label: "Business", items: [{ path: "/subscriptions", label: "Subscriptions", icon: Repeat }, { path: "/plans", label: "Plans", icon: Layers }, { path: "/revenue", label: "Revenue analytics", icon: ChartColumn }] },
  { label: "Operations", items: [
    { path: "/health", label: "System health", icon: HeartPulse }, { path: "/queues", label: "Queue monitoring", icon: ListOrdered }, { path: "/dead-letters", label: "Failed deliveries", icon: TriangleAlert },
  ] },
  { label: "Security", items: [{ path: "/audit", label: "Security & audit logs", icon: ShieldCheck }] },
  { label: "Configuration", crumb: "Settings", items: [{ path: "/settings", label: "Admin settings", icon: Settings }, { path: "/administrators", label: "Administrators", icon: UserCog, superadminOnly: true }] },
];

/** The section and page an address belongs to. Detail pages belong to their list. */
export function locate(pathname: string, base: string) {
  const path = pathname.slice(base.length);
  for (const section of SECTIONS) for (const item of section.items) if (path === item.path || (item.path && path.startsWith(`${item.path}/`))) return { section, item, exact: path === item.path };
  return null;
}
