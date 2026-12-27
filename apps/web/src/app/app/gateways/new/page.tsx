"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { CredentialFields, readCredentials } from "@/components/app/credential-fields";
import { Button, Input, Load, Notice, PageHeader, Panel, Select, useAction } from "@/components/ui";
import { useApi, useSend } from "@/lib/session";
import type { Provider, Store } from "@/lib/types";

export default function NewGatewayPage() {
  const router = useRouter();
  const send = useSend();
  const { run, busy, fields } = useAction();
  const providers = useApi<{ data: Provider[] }>("/gateways/providers");
  const stores = useApi<{ data: Store[] }>("/stores");
  const [selected, setSelected] = useState("RAZORPAY");
  return (
    <>
      <PageHeader back={{ href: "/app/gateways", label: "Gateways" }} title="Connect a gateway" />
      <Load state={providers}>{({ data }) => {
        const provider = data.find((item) => item.id === selected) ?? data[0]!;
        return (
          <Panel>
            <form className="grid max-w-xl gap-6" onSubmit={(event) => {
              event.preventDefault();
              const form = new FormData(event.currentTarget);
              void run(async () => {
                const { id } = await send<{ id: string }>("POST", "/gateways", { provider: provider.id, name: form.get("name"), storeId: form.get("storeId"), mode: form.get("mode"), credentials: readCredentials(form) });
                router.push(`/app/gateways/${id}`);
              }, "Gateway connected");
            }}>
              <fieldset>
                <legend className="mb-2 text-sm font-medium">Provider</legend>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {data.map((item) => (
                    <label key={item.id} className="press flex h-11 items-center justify-center rounded-control border border-rule-strong/40 text-sm hover:bg-paper-2 has-checked:border-brand has-checked:bg-brand-soft has-checked:font-medium has-checked:text-brand has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-brand">
                      <input type="radio" name="provider" value={item.id} checked={item.id === provider.id} onChange={() => setSelected(item.id)} className="sr-only" />{item.label}
                    </label>
                  ))}
                </div>
              </fieldset>
              <div className="grid gap-4 sm:grid-cols-2">
                <Input key={provider.id} label="Name" name="name" required maxLength={80} defaultValue={provider.label} hint="Shown across the dashboard" error={fields.name} />
                <Select label="Mode" name="mode" hint="Match the provider account you use"><option value="TEST">Test</option><option value="LIVE">Live</option></Select>
              </div>
              <Select label="Store" name="storeId" required>{stores.data?.data.map((store) => <option key={store.id} value={store.id}>{store.name}</option>)}</Select>
              <div key={`fields-${provider.id}`} className="grid gap-4"><CredentialFields fields={provider.credentialFields} errors={fields} /></div>
              {!provider.signsBody && <Notice>{provider.label} proves who sent a webhook but does not sign its contents. Anyone who learns the shared credentials could alter an event, so treat them like a password.</Notice>}
              <p className="text-caption text-muted">Credentials are encrypted before they are stored and are never shown again. <a href={provider.docsUrl} target="_blank" rel="noreferrer" className="underline underline-offset-4">{provider.label} webhook documentation</a></p>
              <Button type="submit" busy={busy} disabled={!stores.data} className="justify-self-start">Connect {provider.label}</Button>
            </form>
          </Panel>
        );
      }}</Load>
    </>
  );
}
