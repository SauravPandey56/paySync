"use client";

import Link from "next/link";
import { useState } from "react";
import { AuthForm, linkClass } from "@/components/auth-form";
import { Input, Loading, PageTitle } from "@/components/ui";
import { api } from "@/lib/api";
import { useFragmentToken } from "@/lib/links";

export default function ResetPasswordPage() {
  const token = useFragmentToken();
  const [done, setDone] = useState(false);
  if (token === undefined) return <Loading rows={3} />;
  if (token === null) return <div className="grid gap-3"><PageTitle>This link is incomplete</PageTitle><p className="text-sm text-ink-2">Open it again from the email, or <Link href="/forgot-password" className={linkClass}>ask for a new one</Link>.</p></div>;
  if (done) return <div className="grid gap-3"><PageTitle focus>Password changed</PageTitle><p className="text-sm text-ink-2">Every other session was signed out. <Link href="/login" className={linkClass}>Sign in</Link></p></div>;
  return (
    <AuthForm title="Choose a new password" submit="Change password" onSubmit={async (form) => { await api("/auth/reset-password", { method: "POST", body: { token, password: form.get("password") } }); setDone(true); }}>
      {(errors) => <Input label="New password" name="password" type="password" required minLength={12} maxLength={128} autoComplete="new-password" autoFocus hint="At least 12 characters" error={errors.password} />}
    </AuthForm>
  );
}
