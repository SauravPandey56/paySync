"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { AuthForm, linkClass } from "@/components/auth-form";
import { Input } from "@/components/ui";
import { api } from "@/lib/api";
import { safeNext } from "@/lib/links";

export default function RegisterPage() {
  const next = useSearchParams().get("next");
  return (
    <AuthForm title="Create your account" intro="Start on the Free plan. No card needed." submit="Create account" footer={<>Already have an account? <Link href={`/login${next ? `?next=${encodeURIComponent(next)}` : ""}`} className={linkClass}>Sign in</Link></>}
      onSubmit={async (form) => {
        await api("/auth/register", { method: "POST", body: { name: form.get("name"), email: form.get("email"), password: form.get("password") } });
        location.assign(safeNext(next));
      }}>
      {(errors) => <>
        <Input label="Your name" name="name" required maxLength={100} autoComplete="name" autoFocus error={errors.name} />
        <Input label="Work email" name="email" type="email" required autoComplete="username" error={errors.email} />
        <Input label="Password" name="password" type="password" required minLength={12} maxLength={128} autoComplete="new-password" hint="At least 12 characters. A few unrelated words work well" error={errors.password} />
      </>}
    </AuthForm>
  );
}
