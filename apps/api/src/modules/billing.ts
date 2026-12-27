import { GATEWAYS, notify, PAST_DUE_GRACE_DAYS, PLANS, SignatureError, type PlanId } from "@paysync/core";
import { isUniqueViolation, type BillingProvider, type Prisma, type SubscriptionStatus, type Tx } from "@paysync/database";
import type { Request, Response } from "express";
import { z } from "zod";
import { auditWorkspace } from "../audit.js";
import type { AppContext } from "../context.js";
import { badRequest, conflict, HttpError, notFound } from "../http/errors.js";
import type { Api } from "../http/router.js";
import { planFor, usageFor } from "./plan.js";

type PaidPlan = Exclude<PlanId, "free">;
const paidPlan = z.enum(["starter", "growth", "business"]);

export function billingRoutes(api: Api, ctx: AppContext) {
  const { env } = ctx;
  const prices: Record<BillingProvider, Record<PaidPlan, string | undefined>> = {
    STRIPE: { starter: env.STRIPE_PRICE_STARTER, growth: env.STRIPE_PRICE_GROWTH, business: env.STRIPE_PRICE_BUSINESS },
    RAZORPAY: { starter: env.RAZORPAY_PLAN_STARTER, growth: env.RAZORPAY_PLAN_GROWTH, business: env.RAZORPAY_PLAN_BUSINESS },
  };
  const enabled: Record<BillingProvider, boolean> = { STRIPE: Boolean(env.STRIPE_BILLING_SECRET_KEY), RAZORPAY: Boolean(env.RAZORPAY_BILLING_KEY_ID) };
  const planOf = (provider: BillingProvider, priceId: string | null | undefined) =>
    (Object.entries(prices[provider]) as Array<[PaidPlan, string | undefined]>).find(([, id]) => id && id === priceId)?.[0] ?? null;

  async function call<T extends z.ZodType>(url: string, init: RequestInit, schema: T, refused?: string): Promise<z.infer<T>> {
    const response = await fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(20_000) }).catch(() => null);
    if (!response?.ok) {
      ctx.log.error({ status: response?.status, host: new URL(url).host }, "billing provider call failed");
      if (refused && response?.status === 400) throw conflict(refused);
      throw new HttpError(502, "billing_unavailable", "The billing provider did not accept the request. Try again shortly");
    }
    return schema.parse(await response.json());
  }
  const stripe = <T extends z.ZodType>(path: string, form: Record<string, string>, schema: T, idempotencyKey?: string) =>
    call(`https://api.stripe.com/v1${path}`, { method: "POST", body: new URLSearchParams(form), headers: { authorization: `Bearer ${env.STRIPE_BILLING_SECRET_KEY}`, ...(idempotencyKey && { "idempotency-key": idempotencyKey }) } }, schema);
  const razorpay = <T extends z.ZodType>(path: string, body: object, schema: T) =>
    call(`https://api.razorpay.com/v1${path}`, {
      method: "POST", body: JSON.stringify(body),
      headers: { "content-type": "application/json", authorization: `Basic ${Buffer.from(`${env.RAZORPAY_BILLING_KEY_ID}:${env.RAZORPAY_BILLING_KEY_SECRET}`).toString("base64")}` },
    }, schema);

  api.workspace("workspace:read", "get", "/billing", "billing", { summary: "Plan, usage and invoices" }, async ({ tenantId }) => {
    const [subscription, plan, usage, invoices] = await Promise.all([
      ctx.db.subscription.findUnique({ where: { tenantId } }), planFor(ctx.db, tenantId), usageFor(ctx.db, tenantId),
      ctx.db.invoice.findMany({ where: { tenantId }, omit: { tenantId: true }, orderBy: { issuedAt: "desc" }, take: 24 }),
    ]);
    return {
      plan: plan.id, limits: plan.limits, eventsThisMonth: usage, status: subscription?.status ?? "ACTIVE", subscribedPlan: subscription?.plan ?? "free", provider: subscription?.provider ?? null,
      currentPeriodEnd: subscription?.currentPeriodEnd ?? null, cancelAtPeriodEnd: subscription?.cancelAtPeriodEnd ?? false, invoices, plans: PLANS,
      available: { STRIPE: enabled.STRIPE, RAZORPAY: enabled.RAZORPAY },
    };
  });

  api.workspace("billing:manage", "post", "/billing/checkout", "billing", { summary: "Start a paid subscription, or change the plan of an existing one", body: z.object({ plan: paidPlan, provider: z.enum(["STRIPE", "RAZORPAY"]) }) }, async (workspace, { req, body }) => {
    const { tenantId } = workspace;
    const price = prices[body.provider][body.plan];
    if (!enabled[body.provider] || !price) throw badRequest("This payment method is not set up for this plan");
    const current = await ctx.db.subscription.findUnique({ where: { tenantId } });
    const live = current?.providerSubscriptionId && current.status !== "CANCELED" ? current : null;
    if (live && live.plan === body.plan) throw conflict(`You are already on ${PLANS[body.plan].name}`);
    if (live && live.provider !== body.provider) throw conflict("Cancel the current subscription before switching payment provider");
    await auditWorkspace(ctx.db, req, workspace, { action: "billing.checkout_started", metadata: { plan: body.plan, provider: body.provider } });

    // Neither branch changes the plan here. Only a verified billing webhook does.
    if (body.provider === "STRIPE") {
      if (live) {
        const item = await call(`https://api.stripe.com/v1/subscriptions/${live.providerSubscriptionId}`, { headers: { authorization: `Bearer ${env.STRIPE_BILLING_SECRET_KEY}` } }, z.object({ items: z.object({ data: z.array(z.object({ id: z.string() })).min(1) }) }));
        await stripe(`/subscriptions/${live.providerSubscriptionId}`, { "items[0][id]": item.items.data[0]!.id, "items[0][price]": price, proration_behavior: "create_prorations", cancel_at_period_end: "false" }, z.object({ id: z.string() }));
        return { url: null };
      }
      const session = await stripe("/checkout/sessions", {
        mode: "subscription", "line_items[0][price]": price, "line_items[0][quantity]": "1", client_reference_id: tenantId,
        "subscription_data[metadata][tenant_id]": tenantId, ...(current?.providerCustomerId && current.provider === "STRIPE" && { customer: current.providerCustomerId }),
        success_url: `${env.APP_URL}/app/settings/billing?checkout=done`, cancel_url: `${env.APP_URL}/app/settings/billing`,
      }, z.object({ url: z.url() }));
      return { url: session.url };
    }
    if (live) {
      await call(`https://api.razorpay.com/v1/subscriptions/${live.providerSubscriptionId}`, {
        method: "PATCH", body: JSON.stringify({ plan_id: price, schedule_change_at: "now" }),
        headers: { "content-type": "application/json", authorization: `Basic ${Buffer.from(`${env.RAZORPAY_BILLING_KEY_ID}:${env.RAZORPAY_BILLING_KEY_SECRET}`).toString("base64")}` },
      }, z.object({ id: z.string() }), "Razorpay cannot change this subscription, for example because it is paid by UPI. Cancel it, then choose the new plan once it ends");
      return { url: null };
    }
    const subscription = await razorpay("/subscriptions", { plan_id: price, total_count: 120, customer_notify: 1, notes: { tenant_id: tenantId } }, z.object({ short_url: z.url() }));
    return { url: subscription.short_url };
  });

  api.workspace("billing:manage", "post", "/billing/cancel", "billing", { summary: "Cancel at the end of the paid period" }, async (workspace, { req }) => {
    const current = await ctx.db.subscription.findUnique({ where: { tenantId: workspace.tenantId } });
    if (!current?.providerSubscriptionId || current.status === "CANCELED") throw notFound("Active subscription");
    if (current.provider === "STRIPE") await stripe(`/subscriptions/${current.providerSubscriptionId}`, { cancel_at_period_end: "true" }, z.object({ id: z.string() }));
    else await razorpay(`/subscriptions/${current.providerSubscriptionId}/cancel`, { cancel_at_cycle_end: 1 }, z.object({ id: z.string() }));
    await ctx.db.subscription.update({ where: { tenantId: workspace.tenantId }, data: { cancelAtPeriodEnd: true } });
    await auditWorkspace(ctx.db, req, workspace, { action: "billing.cancel_requested" });
    return { cancelAtPeriodEnd: true };
  });

  interface Change {
    tenantId: string; subscriptionId: string; customerId: string | null; status: SubscriptionStatus; plan: PaidPlan | null; periodEnd: Date | null; at: Date;
    /** Undefined when the provider does not say, as with Razorpay. What the owner asked for then stands. */
    cancelAtPeriodEnd?: boolean;
  }
  async function applyChange(tx: Tx, provider: BillingProvider, change: Change): Promise<void> {
    const current = await tx.subscription.findUnique({ where: { tenantId: change.tenantId } });
    if (!current) return ctx.log.warn({ provider }, "billing event for an unknown workspace");
    // Late events, and events for a replaced subscription, must not undo the current state.
    if (current.providerUpdatedAt && current.providerUpdatedAt > change.at) return;
    const isOther = current.providerSubscriptionId !== null && current.providerSubscriptionId !== change.subscriptionId;
    const tell = (kind: string, title: string, body: string) =>
      notify(tx, change.tenantId, { type: "billing.change", title, body, link: "/app/settings/billing", dedupeKey: `billing:${change.subscriptionId}:${kind}:${change.at.getTime()}` });
    if (isOther && change.status === "CANCELED") return;
    if (isOther && current.status !== "CANCELED") {
      ctx.log.error({ provider, tenantId: change.tenantId, subscriptionId: change.subscriptionId }, "second active subscription for a workspace");
      await notify(tx, change.tenantId, { type: "billing.change", title: "A second subscription was started", body: "Your plan has not changed, but you may be charged twice. Contact support to have the extra subscription canceled and refunded.", link: "/app/settings/billing", dedupeKey: `billing:${change.subscriptionId}:second` });
      return;
    }
    const data: Prisma.SubscriptionUncheckedUpdateInput = {
      provider, providerSubscriptionId: change.subscriptionId, status: change.status, providerUpdatedAt: change.at, cancelAtPeriodEnd: change.cancelAtPeriodEnd ?? (isOther ? false : current.cancelAtPeriodEnd),
      ...(change.customerId && { providerCustomerId: change.customerId }), ...(change.plan && { plan: change.plan }), ...(change.periodEnd && { currentPeriodEnd: change.periodEnd }),
      pastDueSince: change.status === "PAST_DUE" ? (current.pastDueSince ?? change.at) : null,
    };
    // The period that failed to renew was never paid for, so it ends with the subscription.
    if (change.status === "CANCELED" && current.status === "PAST_DUE") data.currentPeriodEnd = change.at;
    const updated = await tx.subscription.update({ where: { tenantId: change.tenantId }, data });

    const planName = PLANS[updated.plan as PlanId].name;
    if (updated.status === "ACTIVE" && (current.plan !== updated.plan || current.status === "CANCELED")) await tell("plan", `You are now on ${planName}`, "The new limits apply right away.");
    else if (updated.status !== current.status) {
      if (updated.status === "ACTIVE") await tell("paid", `Your ${planName} payment went through`, "Your subscription is active again.");
      if (updated.status === "PAST_DUE") await tell("past-due", `The payment for your ${planName} plan failed`, `Your limits stay for ${PAST_DUE_GRACE_DAYS} days, then the Free limits apply. Check your payment method.`);
      if (updated.status === "CANCELED") await tell("canceled", `Your ${planName} subscription was canceled`, "The Free limits apply after the time you have paid for. Your data is kept for as long as the Free plan allows.");
    }
  }

  const stripeEvent = z.object({ id: z.string(), type: z.string(), created: z.number(), data: z.object({ object: z.unknown() }) });
  const stripeSubscription = z.object({
    id: z.string(), customer: z.string(), status: z.string(), cancel_at_period_end: z.boolean(), metadata: z.object({ tenant_id: z.uuid() }), current_period_end: z.number().nullish(),
    items: z.object({ data: z.array(z.object({ price: z.object({ id: z.string() }), current_period_end: z.number().nullish() })).min(1) }),
  });
  const stripeInvoice = z.object({ id: z.string(), customer: z.string(), amount_due: z.number().int(), currency: z.string(), status: z.string().nullable(), hosted_invoice_url: z.string().nullish(), created: z.number() });

  async function onStripe(tx: Tx, body: Buffer): Promise<{ id: string; type: string; apply: () => Promise<void> }> {
    const event = stripeEvent.parse(JSON.parse(body.toString("utf8")));
    return { id: event.id, type: event.type, apply: async () => {
      if (event.type.startsWith("customer.subscription.")) {
        const entity = stripeSubscription.parse(event.data.object);
        const item = entity.items.data[0]!;
        const end = entity.current_period_end ?? item.current_period_end;
        const status: SubscriptionStatus = event.type === "customer.subscription.deleted" || ["canceled", "incomplete_expired", "incomplete"].includes(entity.status) ? "CANCELED" : ["active", "trialing"].includes(entity.status) ? "ACTIVE" : "PAST_DUE";
        if (entity.status === "incomplete") return;
        await applyChange(tx, "STRIPE", { tenantId: entity.metadata.tenant_id, subscriptionId: entity.id, customerId: entity.customer, status, plan: planOf("STRIPE", item.price.id), periodEnd: end ? new Date(end * 1000) : null, cancelAtPeriodEnd: entity.cancel_at_period_end, at: new Date(event.created * 1000) });
      } else if (event.type === "invoice.paid" || event.type === "invoice.payment_failed" || event.type === "invoice.finalized") {
        const invoice = stripeInvoice.parse(event.data.object);
        const owner = await tx.subscription.findFirst({ where: { provider: "STRIPE", providerCustomerId: invoice.customer } });
        // Stripe does not order events. Failing here makes it retry once the subscription event has landed.
        if (!owner) throw new HttpError(409, "retry_later", "Subscription not known yet");
        const status = event.type === "invoice.payment_failed" ? "payment_failed" : (invoice.status ?? "open");
        const hostedUrl = invoice.hosted_invoice_url ?? null;
        const { count } = await tx.invoice.createMany({ skipDuplicates: true, data: { tenantId: owner.tenantId, provider: "STRIPE", providerInvoiceId: invoice.id, amountMinor: BigInt(invoice.amount_due), currency: invoice.currency.toUpperCase(), status, hostedUrl, issuedAt: new Date(invoice.created * 1000) } });
        // Finalizing always comes first, and a paid invoice stays paid, whatever order the events arrive in.
        if (count === 0 && event.type !== "invoice.finalized") await tx.invoice.updateMany({ where: { provider: "STRIPE", providerInvoiceId: invoice.id, ...(event.type !== "invoice.paid" && { status: { not: "paid" } }) }, data: { status, hostedUrl } });
      }
    } };
  }

  const razorpayEvent = z.object({
    event: z.string(), created_at: z.number(),
    payload: z.object({
      subscription: z.object({ entity: z.object({ id: z.string(), plan_id: z.string(), customer_id: z.string().nullish(), current_end: z.number().nullish(), notes: z.object({ tenant_id: z.uuid() }) }) }).optional(),
      payment: z.object({ entity: z.object({ id: z.string(), amount: z.number().int(), currency: z.string(), created_at: z.number() }) }).optional(),
    }),
  });
  const RAZORPAY_STATUS: Record<string, SubscriptionStatus> = {
    "subscription.activated": "ACTIVE", "subscription.charged": "ACTIVE", "subscription.resumed": "ACTIVE", "subscription.updated": "ACTIVE",
    "subscription.pending": "PAST_DUE", "subscription.halted": "PAST_DUE", "subscription.paused": "PAST_DUE", "subscription.cancelled": "CANCELED", "subscription.completed": "CANCELED",
  };
  async function onRazorpay(tx: Tx, body: Buffer, req: Request) {
    const event = razorpayEvent.parse(JSON.parse(body.toString("utf8")));
    const id = req.get("x-razorpay-event-id");
    if (!id) throw badRequest("Event id header is missing");
    return { id, type: event.event, apply: async () => {
      const entity = event.payload.subscription?.entity;
      const status = RAZORPAY_STATUS[event.event];
      if (!entity || !status) return;
      const { tenant_id: tenantId } = entity.notes;
      await applyChange(tx, "RAZORPAY", { tenantId, subscriptionId: entity.id, customerId: entity.customer_id ?? null, status, plan: planOf("RAZORPAY", entity.plan_id), periodEnd: entity.current_end ? new Date(entity.current_end * 1000) : null, at: new Date(event.created_at * 1000) });
      const payment = event.payload.payment?.entity;
      if (event.event === "subscription.charged" && payment) {
        await tx.invoice.createMany({ skipDuplicates: true, data: { tenantId, provider: "RAZORPAY", providerInvoiceId: payment.id, amountMinor: BigInt(payment.amount), currency: payment.currency, status: "paid", issuedAt: new Date(payment.created_at * 1000) } });
      }
    } };
  }

  /** Verified with the same adapters that verify merchant webhooks. */
  return async function billingWebhook(req: Request, res: Response): Promise<void> {
    const provider = String(req.params.provider).toUpperCase();
    if ((provider !== "STRIPE" && provider !== "RAZORPAY") || !enabled[provider]) throw notFound("Webhook address");
    const rawBody: unknown = req.body;
    if (!Buffer.isBuffer(rawBody)) throw badRequest("Request body is empty");
    const webhookSecret = (provider === "STRIPE" ? env.STRIPE_BILLING_WEBHOOK_SECRET : env.RAZORPAY_BILLING_WEBHOOK_SECRET) ?? "";
    try {
      await GATEWAYS[provider].verify({ rawBody, now: new Date(), headers: { "stripe-signature": req.get("stripe-signature"), "x-razorpay-signature": req.get("x-razorpay-signature") } }, { webhookSecret });
    } catch (error) {
      throw error instanceof SignatureError ? new HttpError(401, "invalid_signature", "Webhook signature could not be verified") : error;
    }
    try {
      await ctx.db.$transaction(async (tx) => {
        const event = provider === "STRIPE" ? await onStripe(tx, rawBody) : await onRazorpay(tx, rawBody, req);
        await tx.billingEvent.create({ data: { provider, providerEventId: event.id, type: event.type } });
        await event.apply();
      });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
    }
    res.json({ received: true });
  };
}
