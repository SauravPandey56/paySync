"use client";

import Link from "next/link";
import { useState } from "react";
import { List, Table } from "@/components/table";
import { Button, buttonClass, Empty, Input, Notice, PageHeader, Panel, Select, useAction } from "@/components/ui";
import { api, download, toQuery } from "@/lib/api";
import { count, dateTime, sentence } from "@/lib/format";
import { useApi, useSession } from "@/lib/session";
import { toCsv } from "@/lib/spreadsheet";
import type { Gateway, ImportOutcome, ImportRow, Store } from "@/lib/types";
import { useList } from "@/lib/use-list";

const KINDS = [["ORDERS", "Your orders"], ["PAYMENTS", "Gateway payments"], ["REFUNDS", "Gateway refunds"], ["SETTLEMENTS", "Gateway settlements"]] as const;
const rows = (value: number) => `${count(value)} ${value === 1 ? "row" : "rows"}`;
const MAX_BYTES = 5 * 1024 * 1024;

export default function ImportPage() {
  const { workspace, can } = useSession();
  const { run, busy } = useAction();
  const [kind, setKind] = useState<string>("ORDERS");
  const [file, setFile] = useState<File | null>(null);
  const [target, setTarget] = useState("");
  const [result, setResult] = useState<ImportOutcome | null>(null);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const stores = useApi<{ data: Store[] }>("/stores");
  const gateways = useApi<{ data: Gateway[] }>("/gateways");
  const history = useList<ImportRow>("/imports", {}, workspace.id);
  const targets = (kind === "ORDERS" ? stores.data : gateways.data)?.data ?? [];
  const targetId = targets.some((item) => item.id === target) ? target : (targets[0]?.id ?? "");
  const tooLarge = file !== null && file.size > MAX_BYTES;

  const upload = (dryRun: boolean) => run(async () => {
    const chosen = Object.fromEntries(Object.entries(mapping).filter(([, header]) => header));
    const query = toQuery({ kind, targetId, filename: file!.name, dryRun: String(dryRun), mapping: Object.keys(chosen).length > 0 ? JSON.stringify(chosen) : null });
    setResult(await api<ImportOutcome>(`/imports${query}`, { method: "POST", csv: await toCsv(file!), workspaceId: workspace.id }));
    if (!dryRun) await history.mutate();
  });
  // Kept on screen while the person corrects a mapping, so it does not vanish once the names line up.
  const mappable = result?.headers && result.columns && ((result.missing?.length ?? 0) > 0 || Object.keys(mapping).length > 0) ? { headers: result.headers, columns: result.columns } : null;
  const checked = result && !result.imported && result.issueCount === 0;

  return (
    <>
      <PageHeader back={{ href: "/app/reconciliation", label: "Reconciliation" }} title="Import a file" description="Excel (.xlsx, first sheet) or CSV in UTF-8, up to 5,000 rows. The file is checked first, and nothing is saved until every row is valid." />
      <div className="grid gap-4">
        {can("reconciliation:write") && <Panel>
          <div className="grid max-w-xl gap-4">
            <Select label="What is in the file" value={kind} onChange={(event) => { setKind(event.target.value); setResult(null); setMapping({}); }}>{KINDS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</Select>
            {targets.length === 0 && (stores.data && gateways.data) ? <Notice>Connect a gateway before importing its records. <Link href="/app/gateways/new" className="underline underline-offset-4">Connect a gateway</Link></Notice> : (
              <Select label={kind === "ORDERS" ? "Store" : "Gateway"} value={targetId} onChange={(event) => { setTarget(event.target.value); setResult(null); }}>{targets.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</Select>
            )}
            <Input label="File" type="file" accept=".csv,.xlsx,text/csv" onChange={(event) => { setFile(event.target.files?.[0] ?? null); setResult(null); setMapping({}); }} className="block w-full text-sm file:mr-3 file:h-9 file:rounded-control file:border-0 file:bg-paper-2 file:px-3 file:font-medium"
              error={tooLarge ? "The file is larger than 5 MB. Split it by date" : undefined}
              hint={<button type="button" className="underline underline-offset-4" onClick={() => void run(() => download(`/imports/template/${kind}`, `paysync-${kind.toLowerCase()}.csv`, workspace.id))}>Download a template with the right columns</button>} />
            {mappable && <fieldset className="grid gap-3 rounded-control bg-paper p-4">
              <legend className="float-left text-sm font-medium">Match your columns</legend>
              <p className="clear-both text-caption text-ink-2">Choose which column of the file holds each value. Your file is not changed.</p>
              <div className="grid gap-3 sm:grid-cols-2">
                {[...mappable.columns.required, ...mappable.columns.optional].map((column) => {
                  const own = mappable.headers.find((header) => header.toLowerCase() === column);
                  return <Select key={column} label={`${sentence(column)}${mappable.columns.required.includes(column) ? "" : " (optional)"}`} value={mapping[column] ?? own ?? ""} onChange={(event) => setMapping((current) => ({ ...current, [column]: event.target.value }))}>
                    <option value="">Not in the file</option>{[...new Set(mappable.headers)].map((header) => <option key={header}>{header}</option>)}
                  </Select>;
                })}
              </div>
            </fieldset>}
            <div className="flex gap-2">
              <Button tone={checked ? "secondary" : "primary"} busy={busy} disabled={!file || tooLarge || !targetId} onClick={() => void upload(true)}>Check file</Button>
              {checked && <Button busy={busy} onClick={() => void upload(false)}>Import {rows(result.rowCount)}</Button>}
            </div>
          </div>
          <div aria-live="polite">
            {checked && <p className="mt-4 text-sm text-ok">Checked {rows(result.rowCount)}, no problems found.</p>}
            {result?.imported && <div className="mt-4 flex flex-wrap items-center gap-3 text-sm"><p className="text-ok">Imported {rows(result.rowCount)}: {count(result.created ?? 0)} new, {count(result.updated ?? 0)} updated, {count(result.unchanged ?? 0)} unchanged.</p><Link href="/app/reconciliation" className={buttonClass("secondary", true)}>Go to reconciliation</Link></div>}
          </div>
        </Panel>}
        {result && result.issueCount > 0 && <Panel title={`${count(result.issueCount)} ${result.issueCount === 1 ? "problem" : "problems"} found, nothing imported`} flush>
          <Table caption="Problems in the file" rows={result.issues.map((issue, index) => ({ ...issue, id: String(index) }))} columns={[{ header: "Line", cell: (row) => <span className="num">{row.line}</span> }, { header: "Column", cell: (row) => <span className="font-mono text-caption">{row.column}</span> }, { header: "Problem", cell: (row) => sentence(row.message) }]} />
        </Panel>}
        <Panel title="Past imports" flush>
          <List state={history} caption="Past imports" empty={<Empty title="Nothing imported yet" />} columns={[
            { header: "File", cell: (row) => <span className="break-all">{row.filename}</span> }, { header: "Kind", cell: (row) => sentence(row.kind) }, { header: "Rows", numeric: true, cell: (row) => count(row.rowCount) },
            { header: "New", numeric: true, secondary: true, cell: (row) => count(row.createdCount) }, { header: "Updated", numeric: true, secondary: true, cell: (row) => count(row.updatedCount) }, { header: "Imported", numeric: true, cell: (row) => <span className="whitespace-nowrap">{dateTime(row.createdAt, workspace.timezone)}</span> },
          ]} />
        </Panel>
      </div>
    </>
  );
}
