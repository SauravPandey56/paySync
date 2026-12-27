import { effectivePlan, EVENT_TYPES, GATEWAYS, isTimeZone, PLAN_IDS } from "@paysync/core";
import { DeliveryStatus, EventStatus, PaymentStatus, Prisma, Provider, ReconciliationStatus, ReviewState, RunStatus, SubscriptionStatus } from "@paysync/database";
import { z } from "zod";
import type { AppContext } from "../context.js";
import { notFound } from "../http/errors.js";
import { idParam, pageArgs, pageQuery, toPage, type Api } from "../http/router.js";
import { syncScope } from "./gateways.js";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const RANGES = { "24h": { steps: 24, unit: "hour" }, "7d": { steps: 7, unit: "day" }, "30d": { steps: 30, unit: "day" }, "90d": { steps: 90, unit: "day" } } as const;
const LENGTH = { "24h": DAY, "7d": 7 * DAY, "30d": 30 * DAY, "90d": 90 * DAY } as const;
const rangeSchema = z.enum(["24h", "7d", "30d", "90d"]);
const DIFFERENCES = Object.values(ReconciliationStatus).filter((status) => status !== "MATCHED");
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * The smallest UUIDv7 made at `instant`. A row recorded after an instant has a larger id, so the primary key
 * finds "since" without scanning a table that has no platform-wide date index. The slack covers clock drift.
 */
const idFloor = (instant: Date) => {
  const hex = Math.max(0, instant.getTime() - HOUR).toString(16).padStart(12, "0");
  return `${hex.slice(0, 8)}-${hex.slice(8)}-7000-8000-000000000000`;
};
const listQuery = pageQuery.extend({ tenantId: z.uuid().optional(), period: rangeSchema.optional(), q: z.string().trim().max(255).optional() });
const since = (period: keyof typeof LENGTH | undefined) => (period ? new Date(Date.now() - LENGTH[period]) : null);
const tenantOf = { select: { id: true, name: true } } as const;

/** Read-only views for administrators of the platform. None returns credentials, event payloads, headers or merchants' responses. */
export function adminViews(api: Api, ctx: AppContext) {
  const { db } = ctx;
  async function tenantNames(ids: string[]) {
    const names = new Map((await db.tenant.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } })).map((row) => [row.id, row.name]));
    return (id: string) => ({ id, name: names.get(id) ?? "Unknown" });
  }

  api.admin("read", "get", "/admin/activity", {
    summary: "Platform activity over time, with the period before it",
    query: z.object({ range: rangeSchema.default("7d"), timezone: z.string().max(64).refine(isTimeZone, "Choose a valid timezone").default("Asia/Kolkata") }),
  }, async (_actor, { query: { range, timezone } }) => {
    const { steps, unit } = RANGES[range];
    const step = `1 ${unit}`;
    const [window] = await db.$queryRaw<[{ start: Date }]>`SELECT (date_trunc(${unit}, now() AT TIME ZONE ${timezone}) - ${steps - 1}::int * ${step}::interval) AT TIME ZONE ${timezone} AS start`;
    const { start } = window;
    const length = LENGTH[range];
    const before = new Date(start.getTime() - length);
    // The earlier period stops at the same point, so a day that has only begun is not compared with a full one.
    const beforeEnd = new Date(Date.now() - length);

    type Row = { at: string; current: boolean; total: number } & Record<string, unknown>;
    const tally = <T extends Row>(table: string, column: string, extra = Prisma.empty, floor = true) => {
      const at = Prisma.raw(`"${column}"`);
      return db.$queryRaw<T[]>`
        SELECT to_char(date_trunc(${unit}, ${at} AT TIME ZONE 'UTC' AT TIME ZONE ${timezone}), 'YYYY-MM-DD"T"HH24:MI') AS at, ${at} >= ${start} AS current, count(*)::int AS total ${extra}
        FROM ${Prisma.raw(`"${table}"`)} WHERE (${at} >= ${start} OR (${at} >= ${before} AND ${at} < ${beforeEnd})) ${floor ? Prisma.sql`AND id >= ${idFloor(before)}::uuid` : Prisma.empty} GROUP BY 1, 2`;
    };
    const [buckets, events, deliveries, payments, refunds, settlements, joined, growthBase, runs] = await Promise.all([
      db.$queryRaw<Array<{ at: string }>>`SELECT to_char(generate_series(date_trunc(${unit}, now() AT TIME ZONE ${timezone}) - ${steps - 1}::int * ${step}::interval, date_trunc(${unit}, now() AT TIME ZONE ${timezone}), ${step}::interval), 'YYYY-MM-DD"T"HH24:MI') AS at`,
      tally<Row & { processed: number }>("WebhookEvent", "receivedAt", Prisma.sql`, count(*) FILTER (WHERE status = 'PROCESSED')::int AS processed`),
      tally<Row & { delivered: number; failed: number }>("EventDelivery", "createdAt", Prisma.sql`, count(*) FILTER (WHERE status = 'DELIVERED')::int AS delivered, count(*) FILTER (WHERE status = 'DEAD')::int AS failed`),
      tally("Payment", "occurredAt"),
      tally("Refund", "occurredAt"),
      // A settlement is often recorded days before its payout date, so its id says nothing about that date.
      tally("Settlement", "settledAt", Prisma.empty, false),
      tally("Tenant", "createdAt", Prisma.empty, false),
      db.tenant.count({ where: { createdAt: { lt: start } } }),
      db.reconciliationRun.findMany({ where: { status: "COMPLETED", id: { gte: idFloor(start) }, completedAt: { gte: start } }, select: { id: true, summary: true } }),
    ]);

    const sum = (rows: Row[], current: boolean, key = "total") => rows.reduce((value, row) => (row.current === current ? value + Number(row[key]) : value), 0);
    const totals = (current: boolean) => ({
      events: sum(events, current), processed: sum(events, current, "processed"), deliveries: sum(deliveries, current), delivered: sum(deliveries, current, "delivered"), failed: sum(deliveries, current, "failed"),
      payments: sum(payments, current), refunds: sum(refunds, current), settlements: sum(settlements, current), workspaces: sum(joined, current),
    });
    const read = (rows: Row[]) => {
      const byBucket = new Map(rows.filter((row) => row.current).map((row) => [row.at, row]));
      return (at: string, key = "total") => Number(byBucket.get(at)?.[key] ?? 0);
    };
    const [event, delivery, payment, refund, settlement, tenant] = [events, deliveries, payments, refunds, settlements, joined].map((rows) => read(rows)) as [Read, Read, Read, Read, Read, Read];
    let workspaces = growthBase;
    const counts: Record<string, number> = {};
    for (const { summary } of runs) for (const [status, value] of Object.entries((summary as { counts?: Record<string, number> } | null)?.counts ?? {})) counts[status] = (counts[status] ?? 0) + value;
    return {
      range, timezone, unit,
      series: buckets.map(({ at }) => ({
        at, events: event(at), delivered: delivery(at, "delivered"), failed: delivery(at, "failed"), payments: payment(at), refunds: refund(at), settlements: settlement(at), workspaces: (workspaces += tenant(at)),
      })),
      current: totals(true), previous: totals(false),
      reconciliation: {
        runs: runs.length, counts,
        toReview: runs.length === 0 ? 0 : await db.reconciliationItem.count({ where: { runId: { in: runs.map((run) => run.id) }, status: { in: DIFFERENCES }, review: { not: "RESOLVED" } } }),
      },
    };
  });

  api.admin("read", "get", "/admin/health", { summary: "State of the database, Redis and background work" }, async () => {
    const timed = async (probe: () => Promise<unknown>) => {
      const started = performance.now();
      return probe().then(() => Math.max(1, Math.round(performance.now() - started)), () => null);
    };
    const [databaseMs, redisMs, due, moving, scheduled] = await Promise.all([
      timed(() => db.$queryRaw`SELECT 1`), timed(() => ctx.redis.ping()),
      db.processingJob.findFirst({ where: { dispatchedAt: null, availableAt: { lte: new Date() } }, orderBy: { availableAt: "asc" }, select: { availableAt: true } }),
      db.eventDelivery.groupBy({ by: ["status"], where: { status: { in: ["PENDING", "DELIVERING", "RETRYING"] } }, _count: true }),
      db.reconciliationRun.findFirst({ where: { status: "COMPLETED", scheduleId: { not: null } }, orderBy: { id: "desc" }, select: { id: true, tenantId: true, completedAt: true } }),
    ]);
    const backlog = (status: DeliveryStatus) => moving.find((row) => row.status === status)?._count ?? 0;
    return {
      uptimeSeconds: Math.floor(process.uptime()), databaseMs, redisMs, oldestDueAt: due?.availableAt ?? null, waiting: backlog("PENDING") + backlog("DELIVERING"), retrying: backlog("RETRYING"),
      lastScheduledRun: scheduled && { id: scheduled.id, completedAt: scheduled.completedAt, tenant: (await tenantNames([scheduled.tenantId]))(scheduled.tenantId) },
    };
  });

  api.admin("read", "get", "/admin/security", { summary: "Sign-in failures and closed accounts" }, async () => {
    const createdAt = { gte: new Date(Date.now() - DAY) };
    const now = new Date();
    const [adminFailures, userFailures, lockedUsers, disabledUsers] = await Promise.all([
      db.auditLog.count({ where: { actorType: "ADMIN", action: "admin.login_failed", createdAt } }), db.auditLog.count({ where: { actorType: "USER", action: "auth.login_failed", createdAt } }),
      db.user.count({ where: { lockedUntil: { gt: now } } }), db.user.count({ where: { disabledAt: { not: null } } }),
    ]);
    return { adminFailures, userFailures, lockedUsers, disabledUsers };
  });

  const userFields = { id: true, name: true, email: true, emailVerifiedAt: true, disabledAt: true, lockedUntil: true, createdAt: true, memberships: { select: { role: true, tenant: tenantOf }, orderBy: { createdAt: "asc" } }, sessions: { select: { lastSeenAt: true }, orderBy: { lastSeenAt: "desc" }, take: 1 } } satisfies Prisma.UserSelect;
  const presentUser = ({ sessions, lockedUntil, ...user }: Prisma.UserGetPayload<{ select: typeof userFields }>) => ({ ...user, locked: lockedUntil !== null && lockedUntil > new Date(), lastSeenAt: sessions[0]?.lastSeenAt ?? null });
  api.admin("read", "get", "/admin/users", { summary: "Search users", query: pageQuery.extend({ q: z.string().trim().max(200).optional(), status: z.enum(["active", "disabled", "locked", "unconfirmed"]).optional() }) }, async (_actor, { query }) => {
    const { q, status } = query;
    const rows = await db.user.findMany({
      where: {
        ...(q && { OR: [{ email: { contains: q, mode: "insensitive" } }, { name: { contains: q, mode: "insensitive" } }, ...(UUID.test(q) ? [{ id: q }] : [])] }),
        ...(status === "active" && { disabledAt: null }), ...(status === "disabled" && { disabledAt: { not: null } }), ...(status === "locked" && { lockedUntil: { gt: new Date() } }), ...(status === "unconfirmed" && { emailVerifiedAt: null }),
      },
      select: userFields, orderBy: { id: query.order }, ...pageArgs(query),
    });
    return toPage(rows, query.limit, presentUser);
  });
  api.admin("read", "get", "/admin/users/:id", { summary: "User with workspaces and recent activity", params: idParam }, async (_actor, { params: { id } }) => {
    const [user, sessions, activity] = await Promise.all([
      db.user.findUnique({ where: { id }, select: userFields }), db.session.count({ where: { userId: id, expiresAt: { gt: new Date() } } }),
      db.auditLog.findMany({ where: { createdAt: { gte: new Date(Date.now() - 90 * DAY) }, OR: [{ actorType: "USER", actorId: id }, { actorType: "ADMIN", targetId: id }] }, orderBy: { createdAt: "desc" }, take: 15 }),
    ]);
    if (!user) throw notFound("User");
    return { ...presentUser(user), openSessions: sessions, activity };
  });

  const paymentFields = {
    id: true, provider: true, gatewayPaymentId: true, gatewayOrderId: true, orderRef: true, status: true, amountMinor: true, refundedMinor: true, feeMinor: true, taxMinor: true, currency: true, method: true, occurredAt: true,
    connection: { select: { name: true, tenant: tenantOf } },
  } satisfies Prisma.PaymentSelect;
  const presentPayment = ({ connection, ...payment }: Prisma.PaymentGetPayload<{ select: typeof paymentFields }>) => ({ ...payment, gateway: connection.name, tenant: connection.tenant });
  api.admin("read", "get", "/admin/payments", { summary: "Search payments in every workspace", query: listQuery.extend({ status: z.enum(PaymentStatus).optional(), provider: z.enum(Provider).optional() }) }, async (_actor, { query }) => {
    const { q, tenantId, status, provider } = query;
    const from = since(query.period);
    const rows = await db.payment.findMany({
      where: {
        ...(tenantId && { tenantId }), ...(status && { status }), ...(provider && { provider }), ...(from && { id: { gte: idFloor(from) }, occurredAt: { gte: from } }),
        ...(q && { OR: [{ gatewayPaymentId: q }, { gatewayOrderId: q }, { orderRef: q }] }),
      },
      select: paymentFields, orderBy: { id: query.order }, ...pageArgs(query),
    });
    return toPage(rows, query.limit, presentPayment);
  });
  const TRACKED = ["status", "amountMinor", "refundedMinor", "feeMinor", "taxMinor"];
  const tracked = (state: Prisma.JsonValue) => (state && typeof state === "object" && !Array.isArray(state) ? Object.fromEntries(TRACKED.map((key) => [key, state[key] ?? null])) : null);
  api.admin("read", "get", "/admin/payments/:id", { summary: "Payment with refunds, settlement entries and change history", params: idParam }, async (_actor, { params: { id } }) => {
    const payment = await db.payment.findUnique({ where: { id }, select: { ...paymentFields, tenantId: true, connectionId: true } });
    if (!payment) throw notFound("Payment");
    const { tenantId, connectionId, ...rest } = payment;
    const { gatewayPaymentId } = payment;
    const [refunds, settlementItems, history] = await Promise.all([
      db.refund.findMany({ where: { connectionId, gatewayPaymentId }, select: { id: true, gatewayRefundId: true, status: true, amountMinor: true, currency: true, occurredAt: true }, orderBy: { occurredAt: "desc" } }),
      db.settlementItem.findMany({ where: { gatewayPaymentId, settlement: { connectionId } }, select: { id: true, kind: true, amountMinor: true, feeMinor: true, taxMinor: true, netMinor: true, settlement: { select: { gatewaySettlementId: true, settledAt: true } } } }),
      db.financialRecord.findMany({ where: { tenantId, entityType: "PAYMENT", entityId: id }, orderBy: { createdAt: "asc" }, take: 100, select: { id: true, sourceType: true, before: true, after: true, createdAt: true } }),
    ]);
    return { ...presentPayment(rest), refunds, settlementItems, history: history.map((entry) => ({ ...entry, before: tracked(entry.before), after: tracked(entry.after) })) };
  });

  const eventFields = {
    id: true, provider: true, eventType: true, providerEventType: true, gatewayEventId: true, paymentRef: true, status: true, duplicateCount: true, receivedAt: true,
    connection: { select: { name: true, tenant: tenantOf } },
  } satisfies Prisma.WebhookEventSelect;
  api.admin("read", "get", "/admin/events", {
    summary: "Search webhook events in every workspace",
    query: listQuery.extend({ status: z.enum(EventStatus).optional(), provider: z.enum(Provider).optional(), eventType: z.enum(EVENT_TYPES).optional(), delivery: z.enum(DeliveryStatus).optional() }),
  }, async (_actor, { query }) => {
    const { q, tenantId, status, provider, eventType, delivery } = query;
    const from = since(query.period);
    const rows = await db.webhookEvent.findMany({
      where: {
        ...(tenantId && { tenantId }), ...(status && { status }), ...(provider && { provider }), ...(eventType && { eventType }), ...(delivery && { deliveries: { some: { status: delivery } } }),
        ...(from && { id: { gte: idFloor(from) }, receivedAt: { gte: from } }), ...(q && { OR: [{ paymentRef: q }, { gatewayEventId: q }, { providerEventType: q }, ...(UUID.test(q) ? [{ id: q }] : [])] }),
      },
      select: { ...eventFields, deliveries: { select: { status: true } } }, orderBy: { id: query.order }, ...pageArgs(query),
    });
    return toPage(rows, query.limit, ({ connection, deliveries, ...row }) => ({ ...row, gateway: connection.name, tenant: connection.tenant, deliveries: deliveries.map((item) => item.status) }));
  });
  api.admin("read", "get", "/admin/events/:id", { summary: "Webhook event with deliveries and attempts, without its contents", params: idParam }, async (_actor, { params: { id } }) => {
    const event = await db.webhookEvent.findUnique({
      where: { id },
      select: {
        ...eventFields, processError: true, processAttempts: true, lastDuplicateAt: true, occurredAt: true, processedAt: true,
        deliveries: {
          select: {
            id: true, status: true, attemptCount: true, attemptLimit: true, nextAttemptAt: true, lastErrorClass: true, lastError: true, lastStatusCode: true, deliveredAt: true, endpoint: { select: { url: true } },
            attempts: { select: { id: true, number: true, statusCode: true, durationMs: true, errorClass: true, error: true, createdAt: true }, orderBy: { number: "desc" }, take: 50 },
          },
          orderBy: { createdAt: "asc" },
        },
        replays: { select: { id: true, operatorName: true, reason: true, createdAt: true }, orderBy: { createdAt: "desc" }, take: 50 },
      },
    });
    if (!event) throw notFound("Event");
    const { connection, ...rest } = event;
    return { ...rest, gateway: connection.name, tenant: connection.tenant };
  });
  api.admin("read", "get", "/admin/deliveries", { summary: "Deliveries in every workspace", query: listQuery.omit({ q: true }).extend({ status: z.enum(DeliveryStatus).optional() }) }, async (_actor, { query }) => {
    const from = since(query.period);
    const rows = await db.eventDelivery.findMany({
      where: { ...(query.tenantId && { tenantId: query.tenantId }), ...(query.status && { status: query.status }), ...(from && { id: { gte: idFloor(from) }, createdAt: { gte: from } }) },
      select: {
        id: true, eventId: true, status: true, attemptCount: true, attemptLimit: true, nextAttemptAt: true, lastErrorClass: true, lastError: true, lastStatusCode: true, createdAt: true, updatedAt: true,
        event: { select: { eventType: true, provider: true } }, endpoint: { select: { url: true, tenant: tenantOf } },
      },
      orderBy: { id: query.order }, ...pageArgs(query),
    });
    return toPage(rows, query.limit, ({ event, endpoint, ...row }) => ({ ...row, ...event, destination: endpoint.url, tenant: endpoint.tenant }));
  });

  const runFields = { id: true, tenantId: true, periodStart: true, periodEnd: true, timezone: true, status: true, error: true, summary: true, scheduleId: true, createdAt: true, completedAt: true } satisfies Prisma.ReconciliationRunSelect;
  api.admin("read", "get", "/admin/runs", { summary: "Reconciliation runs in every workspace", query: listQuery.omit({ q: true }).extend({ status: z.enum(RunStatus).optional() }) }, async (_actor, { query }) => {
    const from = since(query.period);
    const rows = await db.reconciliationRun.findMany({
      where: { ...(query.tenantId && { tenantId: query.tenantId }), ...(query.status && { status: query.status }), ...(from && { id: { gte: idFloor(from) }, createdAt: { gte: from } }) }, select: runFields, orderBy: { id: query.order }, ...pageArgs(query),
    });
    const tenant = await tenantNames(rows.map((row) => row.tenantId));
    return toPage(rows, query.limit, ({ tenantId, ...row }) => ({ ...row, tenant: tenant(tenantId) }));
  });
  api.admin("read", "get", "/admin/runs/:id", { summary: "Reconciliation run", params: idParam }, async (_actor, { params: { id } }) => {
    const run = await db.reconciliationRun.findUnique({ where: { id }, select: { ...runFields, settlementLagDays: true, connectionId: true } });
    if (!run) throw notFound("Run");
    const { tenantId, connectionId, ...rest } = run;
    const [tenant, connection, toReview] = await Promise.all([
      tenantNames([tenantId]), connectionId ? db.gatewayConnection.findUnique({ where: { id: connectionId }, select: { name: true } }) : null, db.reconciliationItem.count({ where: { runId: id, status: { in: DIFFERENCES }, review: { not: "RESOLVED" } } }),
    ]);
    return { ...rest, tenant: tenant(tenantId), gateway: connection?.name ?? null, toReview };
  });
  api.admin("read", "get", "/admin/runs/:id/items", {
    summary: "Results of a reconciliation run", params: idParam, query: pageQuery.extend({ status: z.enum(ReconciliationStatus).optional(), review: z.enum(ReviewState).optional(), onlyMismatches: z.enum(["true", "false"]).optional() }),
  }, async (_actor, { params, query }) => {
    const rows = await db.reconciliationItem.findMany({
      where: { runId: params.id, ...(query.onlyMismatches === "true" && { status: { in: DIFFERENCES } }), ...(query.status && { status: query.status }), ...(query.review && { review: query.review }) },
      select: { id: true, status: true, review: true, reviewNote: true, orderRef: true, gatewayPaymentId: true, settlementRef: true, currency: true, expectedMinor: true, actualMinor: true, matchedBy: true, explanation: true },
      orderBy: { id: query.order }, ...pageArgs(query),
    });
    return toPage(rows, query.limit, (row) => row);
  });

  api.admin("read", "get", "/admin/gateways", { summary: "Gateway capabilities, connections and recent problems" }, async () => {
    const day = new Date(Date.now() - DAY);
    const [connections, events] = await Promise.all([
      db.gatewayConnection.findMany({ select: { id: true, name: true, provider: true, mode: true, status: true, lastEventAt: true, lastSignatureFailureAt: true, signatureFailures: true, lastValidatedAt: true, lastValidationError: true, lastSyncedAt: true, tenant: tenantOf } }),
      db.webhookEvent.groupBy({ by: ["provider"], where: { id: { gte: idFloor(day) }, receivedAt: { gte: day } }, _count: true }),
    ]);
    const active = connections.filter((row) => row.status === "ACTIVE");
    const signature = (row: (typeof active)[number]) => row.lastSignatureFailureAt !== null && (!row.lastEventAt || row.lastSignatureFailureAt > row.lastEventAt);
    const latest = (dates: Array<Date | null>) => dates.reduce((last, date) => (date && (!last || date > last) ? date : last), null);
    return {
      providers: Object.entries(GATEWAYS).map(([id, adapter]) => {
        const own = active.filter((row) => row.provider === id);
        return {
          id, label: adapter.label, credentialCheck: Boolean(adapter.checkCredentials), syncs: syncScope(adapter), live: own.filter((row) => row.mode === "LIVE").length, test: own.filter((row) => row.mode === "TEST").length,
          disabled: connections.filter((row) => row.provider === id && row.status === "DISABLED").length, signatureFailing: own.filter(signature).length, credentialsFailing: own.filter((row) => row.lastValidationError).length,
          eventsDay: events.find((row) => row.provider === id)?._count ?? 0, lastEventAt: latest(own.map((row) => row.lastEventAt)), lastSyncedAt: latest(own.map((row) => row.lastSyncedAt)),
        };
      }),
      // The gateway's own error text stays with the workspace: it can quote parts of a request.
      problems: active.filter((row) => signature(row) || row.lastValidationError).slice(0, 100).map((row) => ({
        id: row.id, name: row.name, provider: row.provider, mode: row.mode, tenant: row.tenant, signature: signature(row), signatureFailures: row.signatureFailures, lastSignatureFailureAt: row.lastSignatureFailureAt, credentials: Boolean(row.lastValidationError), lastValidatedAt: row.lastValidatedAt,
      })),
    };
  });

  api.admin("read", "get", "/admin/subscriptions", {
    summary: "Subscriptions in every workspace", query: pageQuery.extend({ plan: z.enum(PLAN_IDS).optional(), status: z.enum(SubscriptionStatus).optional(), ending: z.enum(["true"]).optional() }),
  }, async (_actor, { query }) => {
    const rows = await db.subscription.findMany({
      where: { ...(query.plan && { plan: query.plan }), ...(query.status && { status: query.status }), ...(query.ending && { cancelAtPeriodEnd: true }) },
      select: { id: true, plan: true, status: true, provider: true, currentPeriodEnd: true, cancelAtPeriodEnd: true, pastDueSince: true, createdAt: true, tenant: tenantOf }, orderBy: { id: query.order }, ...pageArgs(query),
    });
    return toPage(rows, query.limit, (row) => ({ ...row, effectivePlan: effectivePlan(row) }));
  });
  api.admin("read", "get", "/admin/revenue", { summary: "Subscriptions by plan, and what has been invoiced" }, async () => {
    const now = new Date();
    const yearAgo = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11, 1));
    const paid = { plan: { not: "free" } };
    const [plans, billed, pastDue, ending, renewing, months, byPlan, failedInvoices] = await Promise.all([
      db.subscription.groupBy({ by: ["plan", "status"], _count: true }), db.subscription.count({ where: { ...paid, status: "ACTIVE", provider: { not: null } } }),
      db.subscription.count({ where: { ...paid, status: "PAST_DUE" } }), db.subscription.count({ where: { ...paid, cancelAtPeriodEnd: true, status: { not: "CANCELED" } } }),
      db.subscription.count({ where: { ...paid, status: "ACTIVE", cancelAtPeriodEnd: false, provider: { not: null }, currentPeriodEnd: { gte: now, lt: new Date(now.getTime() + 7 * DAY) } } }),
      db.$queryRaw<Array<{ month: string; currency: string; amountMinor: bigint; invoices: number }>>`
        SELECT to_char("issuedAt", 'YYYY-MM') AS month, currency, sum("amountMinor")::bigint AS "amountMinor", count(*)::int AS invoices FROM "Invoice" WHERE status = 'paid' AND "issuedAt" >= ${yearAgo} GROUP BY 1, 2 ORDER BY 1, 2`,
      db.$queryRaw<Array<{ plan: string; currency: string; amountMinor: bigint; invoices: number }>>`
        SELECT s.plan, i.currency, sum(i."amountMinor")::bigint AS "amountMinor", count(*)::int AS invoices FROM "Invoice" i JOIN "Subscription" s ON s."tenantId" = i."tenantId" WHERE i.status = 'paid' AND i."issuedAt" >= ${yearAgo} GROUP BY 1, 2 ORDER BY 3 DESC`,
      db.invoice.count({ where: { status: "payment_failed", issuedAt: { gte: yearAgo } } }),
    ]);
    const count = (plan: string, status?: SubscriptionStatus) => plans.filter((row) => row.plan === plan && (!status || row.status === status)).reduce((total, row) => total + row._count, 0);
    const from = Array.from({ length: 12 }, (_, index) => new Date(Date.UTC(yearAgo.getUTCFullYear(), yearAgo.getUTCMonth() + index, 1)).toISOString().slice(0, 7));
    return {
      plans: PLAN_IDS.map((plan) => ({ plan, active: count(plan, "ACTIVE"), pastDue: count(plan, "PAST_DUE"), canceled: count(plan, "CANCELED") })),
      billed, pastDue, ending, renewing, months: from, invoiced: months, byPlan, failedInvoices,
    };
  });
}
type Read = (at: string, key?: string) => number;
