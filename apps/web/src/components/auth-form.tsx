"use client";

import type { ReactNode } from "react";
import { Button, Notice, PageTitle, useAction } from "./ui";

export function AuthForm({ title, intro, submit, footer, onSubmit, children }: {
  title: string; intro?: ReactNode; submit: string; footer?: ReactNode; onSubmit: (form: FormData) => Promise<unknown>; children: (errors: Record<string, string>) => ReactNode;
}) {
  const { run, busy, fields, failure } = useAction({ quiet: true });
  return (
    <div className="grid gap-6">
      <div className="grid gap-1"><PageTitle>{title}</PageTitle>{intro && <p className="text-sm text-ink-2">{intro}</p>}</div>
      <form className="grid gap-4" onSubmit={(event) => { event.preventDefault(); const form = new FormData(event.currentTarget); void run(() => onSubmit(form)); }}>
        {failure && <Notice tone="bad">{failure}</Notice>}
        {children(fields)}
        <Button type="submit" busy={busy} className="mt-1 w-full">{submit}</Button>
      </form>
      {footer && <p className="text-sm text-ink-2">{footer}</p>}
    </div>
  );
}
export const linkClass = "text-ink underline underline-offset-4";
