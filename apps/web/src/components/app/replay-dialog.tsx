"use client";

import { Button, Dialog, Textarea, useAction } from "@/components/ui";

/** Every replay and discard is audited, so each one asks for a reason. */
export function ReasonDialog({ open, title, body, confirm, danger = false, onClose, onConfirm }: {
  open: boolean; title: string; body: string; confirm: string; danger?: boolean; onClose: () => void; onConfirm: (reason: string) => Promise<unknown>;
}) {
  const { run, busy, fields } = useAction();
  return (
    <Dialog title={title} open={open} onClose={onClose}>
      <form className="grid gap-4" onSubmit={(event) => {
        event.preventDefault();
        const reason = String(new FormData(event.currentTarget).get("reason"));
        void run(async () => { await onConfirm(reason); onClose(); });
      }}>
        <p className="text-sm text-ink-2">{body}</p>
        <Textarea label="Reason" name="reason" required minLength={3} maxLength={500} hint="Recorded in the audit log" error={fields.reason} autoFocus />
        <div className="flex justify-end gap-2"><Button tone="quiet" onClick={onClose}>Cancel</Button><Button type="submit" tone={danger ? "danger" : "primary"} busy={busy}>{confirm}</Button></div>
      </form>
    </Dialog>
  );
}
