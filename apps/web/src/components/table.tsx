"use client";

import { useState, type ReactNode } from "react";
import type { ListState } from "@/lib/use-list";
import { count } from "@/lib/format";
import { Button, Load } from "./ui";

export interface Column<T> { header: string; cell: (row: T) => ReactNode; numeric?: boolean; /** Hidden on small screens. */ secondary?: boolean }

export function Table<T extends { id: string }>({ caption, columns, rows }: { caption: string; columns: Array<Column<T>>; rows: T[] }) {
  const cell = (column: Column<T>) => `${column.numeric ? "num text-right" : "text-left"} ${column.secondary ? "hidden lg:table-cell" : ""}`;
  return (
    <div className="relative overflow-x-auto" tabIndex={0} role="region" aria-label={caption}>
      <table className="w-full border-collapse text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead><tr className="border-b border-rule bg-paper/70">{columns.map((column) => <th key={column.header} scope="col" className={`whitespace-nowrap px-3 py-2 text-caption font-medium text-muted first:pl-5 last:pr-5 ${cell(column)}`}>{column.header}</th>)}</tr></thead>
        <tbody>{rows.map((row) => <tr key={row.id} className="border-b border-rule last:border-0 hover:bg-paper">{columns.map((column) => <td key={column.header} data-label={column.header} className={`px-3 py-2.5 align-middle first:pl-5 last:pr-5 ${cell(column)}`}>{column.cell(row)}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

/** Says what a filter, a search or the next page brought, which is otherwise only seen. Silent while the list is as it was opened.
 *  Two lines take turns, because the same words twice in one line are not read again. */
function Outcome<T>({ state: { url, page, data } }: { state: ListState<T> }) {
  const [last, setLast] = useState({ url, turn: 0 });
  if (url !== last.url) setLast({ url, turn: last.turn + 1 });
  const rows = data?.data.length;
  const said = last.turn > 0 && rows !== undefined && (rows === 0 ? "Nothing found" : `Page ${page}, ${count(rows)} ${rows === 1 ? "row" : "rows"}`);
  return [0, 1].map((line) => <p key={line} role="status" className="sr-only">{last.turn % 2 === line && said}</p>);
}

export function List<T extends { id: string }>({ state, caption, columns, empty }: { state: ListState<T>; caption: string; columns: Array<Column<T>>; empty: ReactNode }) {
  return (<>
    <Outcome state={state} />
    <Load state={state}>
      {(page) => (page.data.length === 0 && !state.canGoBack ? empty : (
        <>
          <Table caption={caption} columns={columns} rows={page.data} />
          {(state.canGoBack || page.nextCursor) && (
            <nav aria-label={`${caption} pages`} className="flex justify-end gap-2 border-t border-rule px-5 py-3">
              <Button tone="secondary" small disabled={!state.canGoBack} onClick={state.back}>Previous</Button>
              <Button tone="secondary" small disabled={!page.nextCursor} onClick={() => page.nextCursor && state.next(page.nextCursor)}>Next</Button>
            </nav>
          )}
        </>
      ))}
    </Load>
  </>);
}

const input = "h-9 min-w-0 rounded-control border border-rule-strong bg-sheet px-3 text-sm";
/** Filters live in the address bar, so a filtered view can be shared and survives reload. */
export function Filters({ children }: { children: ReactNode }) {
  return <div role="search" aria-label="This list" className="flex flex-wrap items-center gap-2 border-b border-rule px-5 py-3">{children}</div>;
}
export function FilterSelect({ label, value, options, onChange }: { label: string; value: string; options: Array<[string, string]>; onChange: (value: string) => void }) {
  return (
    <select aria-label={label} value={value} onChange={(event) => onChange(event.target.value)} className={input}>
      <option value="">{label}: all</option>
      {options.map(([id, text]) => <option key={id} value={id}>{text}</option>)}
    </select>
  );
}
export function FilterSearch({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <form className="flex min-w-0 basis-full gap-2 sm:min-w-64 sm:max-w-sm sm:flex-1" onSubmit={(event) => { event.preventDefault(); onChange(String(new FormData(event.currentTarget).get("q") ?? "").trim()); }}>
      <input key={value} name="q" type="search" aria-label={label} placeholder={label} defaultValue={value} className={`${input} flex-1`} />
      <Button type="submit" tone="secondary" small className="h-9">Search</Button>
    </form>
  );
}
