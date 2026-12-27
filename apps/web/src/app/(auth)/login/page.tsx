"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { AuthForm, linkClass } from "@/components/auth-form";
import { Input } from "@/components/ui";
import { api } from "@/lib/api";
import { safeNext } from "@/lib/links";

export default function LoginPage() {
  const next = useSearchParams().get("next");
  return (
    <AuthForm title="Sign in" submit="Sign in" footer={<>New to PaySync? <Link href={`/register${next ? `?next=${encodeURIComponent(next)}` : ""}`} className={linkClass}>Create an account</Link></>}
      onSubmit={async (form) => {
        await api("/auth/login", { method: "POST", body: { email: form.get("email"), password: form.get("password") } });
        location.assign(safeNext(next));
      }}>
      {(errors) => <>
        <Input label="Email" name="email" type="email" required autoComplete="username" autoFocus error={errors.email} />
        <Input label="Password" name="password" type="password" required autoComplete="current-password" error={errors.password} hint={<Link href="/forgot-password" className={linkClass}>Forgot your password?</Link>} />
      </>}
    </AuthForm>
  );
}
