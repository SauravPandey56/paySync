"use client";

import { Input, Select } from "@/components/ui";
import type { CredentialField } from "@/lib/types";

export function CredentialFields({ fields, errors, stored }: { fields: CredentialField[]; errors: Record<string, string>; stored?: Record<string, boolean> }) {
  return fields.map((field) => {
    const common = { label: field.required ? field.label : `${field.label} (optional)`, name: `credential.${field.key}`, hint: stored?.[field.key] ? `${field.help}. Leave blank to keep the stored value` : field.help, error: errors[field.key] };
    if (field.options) return <Select key={field.key} {...common}>{stored && <option value="">Keep current</option>}{field.options.map((option) => <option key={option}>{option}</option>)}</Select>;
    return <Input key={field.key} {...common} type={field.secret ? "password" : "text"} autoComplete="off" spellCheck={false} required={field.required && !stored?.[field.key]} className="h-10 w-full rounded-control border border-rule-strong/60 bg-sheet px-3 font-mono text-caption" />;
  });
}
export const readCredentials = (form: FormData) => Object.fromEntries([...form].flatMap(([name, value]) => (name.startsWith("credential.") && typeof value === "string" && value !== "" ? [[name.slice(11), value]] : [])));
