import { AdminLogin } from "@/components/admin/login";

export default function AdminLoginPage() {
  return <AdminLogin base={process.env.ADMIN_PANEL_PATH ?? "/"} />;
}
