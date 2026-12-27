"use client";

import Link from "next/link";
import { useState } from "react";
import { AuthForm, linkClass } from "@/components/auth-form";
import { Input, PageTitle } from "@/components/ui";
import { api } from "@/lib/api";

export default function ForgotPasswordPage() {
  const [message, setMessage] = useState<string | null>(null);
  if (message) return <div className="grid gap-3"><PageTitle focus>Check your email</PageTitle><p className="text-sm text-ink-2">{message}. It works once, for an hour.</p><Link href="/login" className={linkClass}>Back to sign in</Link></div>;
  return (
    <AuthForm title="Reset your password" intro="Enter your email and we will send you a link." submit="Send reset link" footer={<Link href="/login" className={linkClass}>Back to sign in</Link>}
      onSubmit={async (form) => setMessage((await api<{ message: string }>("/auth/forgot-password", { method: "POST", body: { email: form.get("email") } })).message)}>
      {(errors) => <Input label="Email" name="email" type="email" required autoComplete="username" autoFocus error={errors.email} />}
    </AuthForm>
  );
}
