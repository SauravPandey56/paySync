"use client";

import { Check, CircleAlert, Copy, Loader2, TriangleAlert, X } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from "react";
import { ApiError } from "@/lib/api";
import { sentence } from "@/lib/format";

const TONES = {
  primary: "bg-(--action) text-(--action-ink) hover:bg-(--action-hover)",
  secondary: "border border-rule-strong/60 bg-sheet text-ink hover:border-rule-strong hover:bg-paper",
  quiet: "text-ink-2 hover:bg-paper-2 hover:text-ink",
  danger: "bg-bad text-sheet hover:bg-bad/90",
} as const;
export type Tone = keyof typeof TONES;
/** A button at work keeps its full colours, so its text stays readable. Only one that cannot be used fades. */
export const buttonClass = (tone: Tone = "primary", small = false) =>
  `press inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-control font-medium disabled:not-aria-busy:opacity-55 ${small ? "h-8 px-3 text-caption" : "h-10 px-4 text-sm"} ${TONES[tone]}`;

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> { tone?: Tone; small?: boolean; busy?: boolean }
export function Button({ tone, small, busy = false, type = "button", className = "", children, disabled, ...rest }: ButtonProps) {
  return (
    <button type={type} disabled={disabled || busy} aria-busy={busy} className={`${buttonClass(tone, small)} ${className}`} {...rest}>
      {busy && <Loader2 aria-hidden size={14} className="animate-spin" />}
      {children}
    </button>
  );
}

const control = "w-full min-w-0 rounded-control border border-rule-strong bg-sheet px-3 text-sm text-ink placeholder:text-muted hover:border-ink aria-invalid:border-bad disabled:bg-paper-2 disabled:text-muted";

function Field({ id, label, hint, error, children }: { id: string; label: string; hint?: ReactNode; error?: string | undefined; children: ReactNode }) {
  return (
    <div className="grid content-start gap-1.5">
      <label htmlFor={id} className="text-sm font-medium">{label}</label>
      {children}
      {hint && <p id={`${id}-hint`} className="text-caption text-muted">{hint}</p>}
      {error && <p id={`${id}-error`} className="text-caption text-bad">{error}</p>}
    </div>
  );
}
const described = (id: string, hint: unknown, error: unknown) => ({ "aria-invalid": Boolean(error), "aria-describedby": [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(" ") || undefined });
interface FieldProps { label: string; hint?: ReactNode; error?: string | undefined }

export function Input({ label, hint, error, ...rest }: FieldProps & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  return <Field {...{ id, label, hint, error }}><input id={id} className={`${control} h-10`} {...described(id, hint, error)} {...rest} /></Field>;
}
export function Textarea({ label, hint, error, ...rest }: FieldProps & TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const id = useId();
  return <Field {...{ id, label, hint, error }}><textarea id={id} rows={3} className={`${control} py-2`} {...described(id, hint, error)} {...rest} /></Field>;
}
export function Select({ label, hint, error, children, ...rest }: FieldProps & SelectHTMLAttributes<HTMLSelectElement>) {
  const id = useId();
  return <Field {...{ id, label, hint, error }}><select id={id} className={`${control} h-10`} {...described(id, hint, error)} {...rest}>{children}</select></Field>;
}
export function Checkbox({ label, hint, ...rest }: { label: ReactNode; hint?: string } & InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className="flex cursor-pointer items-start gap-2.5 text-sm">
      <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-brand" {...rest} />
      <span>{label}{hint && <span className="apart block text-caption text-muted">{hint}</span>}</span>
    </label>
  );
}

const STATUS: Record<string, "ok" | "bad" | "warn"> = {
  PROCESSED: "ok", DELIVERED: "ok", CAPTURED: "ok", COMPLETED: "ok", ACTIVE: "ok", MATCHED: "ok", RESOLVED: "ok", healthy: "ok", paid: "ok", REPLAYED: "ok",
  FAILED: "bad", DEAD: "bad", failing: "bad", SUSPENDED: "bad", payment_failed: "bad", PAST_DUE: "bad",
  RETRYING: "warn", suspended: "warn", UNDER_REVIEW: "warn", PENDING: "warn", OPEN: "warn",
};
const STATUS_ICONS = { ok: Check, bad: TriangleAlert, warn: CircleAlert, none: null };
const STATUS_CLASS = { ok: "text-ok", bad: "-ml-1.5 rounded-tag bg-bad-soft px-1.5 text-bad", warn: "-ml-1.5 rounded-tag bg-warn-soft px-1.5 text-warn", none: "text-ink-2" };
/** What went well stays quiet, so the few that did not are what the eye finds in a long list. */
export function Status({ value, label, after = false }: { value: string; label?: string; /** Follows other text on its line. */ after?: boolean }) {
  const tone = STATUS[value] ?? (value.endsWith("_MISMATCH") || value.startsWith("MISSING") || value === "DUPLICATE_RECORD" ? "bad" : "none");
  const Icon = STATUS_ICONS[tone];
  return <span className={`inline-flex items-center gap-1.5 whitespace-nowrap py-0.5 text-caption font-medium ${STATUS_CLASS[tone]}`}>{Icon && <Icon aria-hidden size={14} strokeWidth={2.25} className="shrink-0" />}<span className={after ? "apart" : undefined}>{label ?? sentence(value)}</span></span>;
}

/** Names the browser tab, which is the first thing a screen reader says about a page. */
export const TabTitle = ({ children }: { children: string }) => <title>{`${children} | PaySync`}</title>;
/**
 * The heading of a page that stands alone, which also names its tab. `focus` is for a result that takes the place of the form that
 * asked for it: the pressed button is gone, so the heading takes the focus and a screen reader reads on from there.
 */
export function PageTitle({ children, focus = false }: { children: string; focus?: boolean }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (focus) heading.current?.focus(); }, [focus]);
  return <><TabTitle>{children}</TabTitle><h1 ref={heading} tabIndex={focus ? -1 : undefined} className="display text-3xl/9">{children}</h1></>;
}

/**
 * The shells name the tab after the menu item. This makes it exact, with `tab` where the title is more than text.
 * A link in a list goes with its page when it is followed. The new heading then takes the focus, so a screen reader reads on from there.
 */
export function PageHeader({ title, tab = typeof title === "string" ? title : undefined, description, actions, back }: { title: ReactNode; tab?: string | undefined; description?: ReactNode; actions?: ReactNode; back?: { href: string; label: string } }) {
  const name = tab && [tab, back?.label].filter(Boolean).join(", ");
  useEffect(() => { if (name) document.title = `${name} | PaySync`; }, [name]);
  const heading = useRef<HTMLHeadingElement>(null);
  const pathname = usePathname();
  useEffect(() => {
    const opened = performance.getEntriesByType("navigation")[0]?.name;
    if (opened && new URL(opened).pathname !== pathname && document.activeElement === document.body) heading.current?.focus({ preventScroll: true });
  }, [pathname]);
  return (
    <header className="mb-6 flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
      <div className="grid min-w-0 gap-1">
        {back && <Link href={back.href} className="w-fit text-caption text-muted underline-offset-4 hover:text-ink hover:underline">{back.label}</Link>}
        <h1 ref={heading} tabIndex={-1} className="display text-3xl/9">{title}</h1>
        {description && <p className="max-w-[68ch] text-sm text-ink-2">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

export function Panel({ title, action, children, flush = false }: { title?: ReactNode; action?: ReactNode; children: ReactNode; flush?: boolean }) {
  return (
    <section className="min-w-0 rounded-card border border-rule bg-sheet">
      {title && <div className="flex min-h-13 flex-wrap items-center justify-between gap-2 border-b border-rule px-5 py-2.5"><h2 className="text-body font-medium">{title}</h2>{action}</div>}
      <div className={flush ? "" : "p-5"}>{children}</div>
    </section>
  );
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="grid justify-items-start gap-2 px-5 py-10 sm:px-8">
      <h2 className="text-base font-medium">{title}</h2>
      {children && <p className="max-w-[60ch] text-sm text-ink-2">{children}</p>}
      {action && <div className="mt-2 flex flex-wrap gap-2">{action}</div>}
    </div>
  );
}

export function LoadError({ error, retry }: { error: unknown; retry: () => void }) {
  const message = error instanceof ApiError ? error.message : "Something went wrong while loading this";
  return (
    <div role="alert" className="grid justify-items-start gap-2 px-5 py-10 sm:px-8">
      <h2 className="text-base font-medium">This could not be loaded</h2>
      <p className="text-sm text-ink-2">{message}</p>
      <Button tone="secondary" small className="mt-2" onClick={retry}>Try again</Button>
    </div>
  );
}

export function Loading({ rows = 6 }: { rows?: number }) {
  return (
    <div role="status" aria-label="Loading" className="grid gap-3 p-5">
      <span className="sr-only">Loading</span>
      {Array.from({ length: rows }, (_, index) => <div key={index} className="h-5 animate-pulse rounded-tag bg-paper-2" style={{ maxWidth: `${92 - ((index * 17) % 40)}%` }} />)}
    </div>
  );
}

/** Shows the right state for an SWR result, so no page forgets one. */
export function Load<T>({ state, children, rows }: { state: { data: T | undefined; error: unknown; mutate: () => unknown }; children: (data: T) => ReactNode; rows?: number }) {
  if (state.data !== undefined) return <>{children(state.data)}</>;
  if (state.error) return <LoadError error={state.error} retry={() => void state.mutate()} />;
  return <Loading {...(rows && { rows })} />;
}

export function Dialog({ title, open, onClose, children, wide = false }: { title: string; open: boolean; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    if (open && !ref.current?.open) ref.current?.showModal();
    if (!open) ref.current?.close();
  }, [open]);
  return (
    <dialog ref={ref} aria-labelledby={id} onClose={onClose} className={`max-h-[90dvh] w-[calc(100%-32px)] rounded-panel bg-sheet p-0 text-ink shadow-float ${wide ? "max-w-2xl" : "max-w-lg"}`}>
      {open && (
        <div className="grid">
          <div className="flex items-center justify-between gap-4 border-b border-rule px-5 py-3">
            <h2 id={id} className="display text-xl">{title}</h2>
            <button type="button" aria-label="Close" onClick={onClose} className="press grid size-8 place-items-center rounded-control hover:bg-paper-2"><X aria-hidden size={16} /></button>
          </div>
          <div className="p-5">{children}</div>
        </div>
      )}
    </dialog>
  );
}

export function CopyButton({ value, label = "Copy" }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  const toast = useToast();
  return (
    <button
      type="button" aria-label={label} title={label} className="press grid size-8 shrink-0 place-items-center rounded-control text-muted hover:bg-paper-2 hover:text-ink"
      onClick={() => void navigator.clipboard.writeText(value).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }, () => toast("Copying is blocked here. Select the text instead", true))}
    >
      {copied ? <Check aria-hidden size={15} /> : <Copy aria-hidden size={15} />}
      <span role="status" className="sr-only">{copied ? "Copied" : ""}</span>
    </button>
  );
}

/** For values shown only once: signing secrets and API keys. */
export function SecretReveal({ value, note, onDone }: { value: string; note: string; onDone: () => void }) {
  return (
    <div className="grid gap-4">
      <p className="text-sm text-ink-2">{note}</p>
      <div className="flex items-center gap-2 rounded-control bg-paper-2 p-2 pl-3">
        <code data-testid="secret" className="min-w-0 flex-1 break-all font-mono text-caption">{value}</code>
        <CopyButton value={value} label="Copy secret" />
      </div>
      <Button className="justify-self-end" onClick={onDone}>I have stored it</Button>
    </div>
  );
}

export function Details({ items, columns = 3 }: { items: Array<[string, ReactNode]>; columns?: 1 | 3 }) {
  return (
    <dl className={`grid gap-x-8 gap-y-4 ${columns === 3 ? "sm:grid-cols-2 lg:grid-cols-3" : ""}`}>
      {items.map(([term, value]) => <div key={term} className="min-w-0"><dt className="text-caption text-muted">{term}</dt><dd className="mt-0.5 break-words text-sm">{value ?? "—"}</dd></div>)}
    </dl>
  );
}

export function Notice({ tone = "warn", children }: { tone?: "warn" | "bad" | "info"; children: ReactNode }) {
  return <div role={tone === "bad" ? "alert" : undefined} className={`rounded-control px-4 py-3 text-sm ${{ warn: "bg-warn-soft text-ink", bad: "bg-bad-soft text-bad", info: "bg-info-soft text-info" }[tone]}`}>{children}</div>;
}

type ShowToast = (message: string, failed?: boolean) => void;
const ToastContext = createContext<ShowToast>(() => undefined);
export const useToast = () => useContext(ToastContext);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<{ message: string; failed: boolean } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const show = useCallback<ShowToast>((message, failed = false) => {
    clearTimeout(timer.current);
    setToast({ message, failed });
    timer.current = setTimeout(() => setToast(null), 6000);
  }, []);
  return (
    <ToastContext value={show}>
      {children}
      <div role="status" aria-live="polite" className="pointer-events-none fixed inset-x-4 bottom-4 z-50 flex justify-end">
        {toast && <p className={`pointer-events-auto max-w-sm rounded-control px-4 py-3 text-sm shadow-float ${toast.failed ? "bg-bad text-sheet" : "bg-ink text-sheet"}`}>{toast.message}</p>}
      </div>
    </ToastContext>
  );
}

/** Runs a mutation with one busy flag, field errors and a toast. A form that shows the failure itself asks for no toast. */
export function useAction({ quiet = false } = {}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState("");
  const run = useCallback(async (task: () => Promise<unknown>, success?: string): Promise<boolean> => {
    setBusy(true);
    setFields({});
    setFailure("");
    try {
      await task();
      if (success) toast(success);
      return true;
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      setFields(error.fields);
      setFailure(error.message);
      if (!quiet) toast(Object.values(error.fields)[0] ?? error.message, true);
      return false;
    } finally {
      setBusy(false);
    }
  }, [toast, quiet]);
  return { run, busy, fields, failure };
}
