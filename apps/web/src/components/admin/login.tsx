"use client";

import { AuthForm } from "@/components/auth-form";
import { Input } from "@/components/ui";
import { Wordmark } from "@/components/wordmark";
import { api } from "@/lib/api";

export function AdminLogin({ base }: { base: string }) {
  return (
    <div className="grid min-h-dvh grid-rows-[auto_1fr] lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] lg:grid-rows-1">
      <aside className="on-deep bg-deep text-on-deep flex flex-col justify-between gap-10 px-6 py-5 lg:p-12">
        <Wordmark size={21} />
        <p className="hidden display max-w-[14ch] text-5xl/[1.06] lg:block">Every payment. Always in sync.</p>
        <p className="hidden max-w-[44ch] text-sm text-on-deep-2 lg:block">For the people who run PaySync. Access needs a password and a code, and accounts are created from the server only.</p>
      </aside>
      <main className="mx-auto grid w-full max-w-md content-center px-6 py-12">
        <AuthForm title="Platform console" intro="Every sign in attempt is recorded." submit="Sign in" onSubmit={async (form) => {
          await api("/admin/auth/login", { method: "POST", body: { username: form.get("username"), password: form.get("password"), code: form.get("code") } });
          location.assign(base);
        }}>
          {(errors) => <>
            <Input label="Username" name="username" required autoComplete="username" autoCapitalize="none" autoFocus error={errors.username} />
            <Input label="Password" name="password" type="password" required autoComplete="current-password" error={errors.password} />
            <Input label="Authenticator code" name="code" required minLength={6} maxLength={32} inputMode="text" autoComplete="one-time-code" hint="Six digits, or a recovery code" error={errors.code} />
          </>}
        </AuthForm>
      </main>
    </div>
  );
}
