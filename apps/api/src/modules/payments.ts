import { GATEWAYS } from "@paysync/core";
import { PaymentStatus, Provider, RefundStatus } from "@paysync/database";
import { z } from "zod";
import type { AppContext } from "../context.js";
import { notFound } from "../http/errors.js";
import { idParam, pageArgs, pageQuery, toPage, type Api } from "../http/router.js";

const dateRange = { from: z.iso.datetime({ offset: true }).optional(), to: z.iso.datetime({ offset: true }).optional() };
const between = (column: string, { from, to }: { from?: string | undefined; to?: string | undefined }) =>
  from || to ? { [column]: { ...(from && { gte: new Date(from) }), ...(to && { lt: new Date(to) }) } } : {};
const gateway = { connection: { select: { id: true, name: true } } } as const;

export function paymentRoutes(api: Api, ctx: AppContext) {
  api.workspace("payments:read", "get", "/payments", "payments", {
    summary: "Search payments",
    query: pageQuery.extend({ ...dateRange, status: z.enum(PaymentStatus).optional(), provider: z.enum(Provider).optional(), q: z.string().trim().max(255).optional(), sort: z.enum(["occurredAt", "amountMinor"]).default("occurredAt") }),
  }, async ({ tenantId }, { query }) => {
    const { q } = query;
    const rows = await ctx.db.payment.findMany({
      where: {
        tenantId, ...between("occurredAt", query), ...(query.status && { status: query.status }), ...(query.provider && { provider: query.provider }),
        ...(q && { OR: [{ gatewayPaymentId: q }, { gatewayOrderId: q }, { orderRef: q }] }),
      },
      include: gateway, orderBy: [{ [query.sort]: query.order }, { id: query.order }], ...pageArgs(query),
    });
    return toPage(rows, query.limit, (row) => row);
  });

  api.workspace("payments:read", "get", "/payments/:id", "payments", { summary: "Payment with refunds, settlement entries and change history", params: idParam }, async ({ tenantId }, { params }) => {
    const payment = await ctx.db.payment.findFirst({ where: { id: params.id, tenantId }, include: gateway });
    if (!payment) throw notFound("Payment");
    const { connectionId, gatewayPaymentId } = payment;
    const [refunds, settlementItems, history] = await Promise.all([
      ctx.db.refund.findMany({ where: { connectionId, gatewayPaymentId }, orderBy: { occurredAt: "desc" } }),
      ctx.db.settlementItem.findMany({ where: { gatewayPaymentId, settlement: { connectionId } }, include: { settlement: { select: { id: true, gatewaySettlementId: true, settledAt: true } } } }),
      ctx.db.financialRecord.findMany({ where: { tenantId, entityType: "PAYMENT", entityId: payment.id }, orderBy: { createdAt: "asc" }, take: 100 }),
    ]);
    return { ...payment, refunds, settlementItems, history };
  });

  api.workspace("payments:read", "get", "/refunds", "payments", { summary: "List refunds", query: pageQuery.extend({ ...dateRange, status: z.enum(RefundStatus).optional(), q: z.string().trim().max(255).optional() }) }, async ({ tenantId }, { query }) => {
    const rows = await ctx.db.refund.findMany({
      where: { tenantId, ...between("occurredAt", query), ...(query.status && { status: query.status }), ...(query.q && { OR: [{ gatewayRefundId: query.q }, { gatewayPaymentId: query.q }] }) },
      include: gateway, orderBy: [{ occurredAt: query.order }, { id: query.order }], ...pageArgs(query),
    });
    return toPage(rows, query.limit, (row) => row);
  });

  async function settlementTotals(ids: string[]) {
    const totals = await ctx.db.settlementItem.groupBy({ by: ["settlementId", "kind"], where: { settlementId: { in: ids } }, _sum: { amountMinor: true, feeMinor: true, taxMinor: true, netMinor: true }, _count: true });
    return (id: string) => {
      const own = totals.filter((total) => total.settlementId === id);
      const sum = (field: "amountMinor" | "feeMinor" | "taxMinor" | "netMinor", kind?: string) => own.filter((total) => !kind || total.kind === kind).reduce((value, total) => value + (total._sum[field] ?? 0n), 0n);
      return {
        itemCount: own.reduce((count, total) => count + total._count, 0), paymentsMinor: sum("amountMinor", "PAYMENT"), refundsMinor: sum("amountMinor", "REFUND"),
        adjustmentsMinor: sum("amountMinor", "ADJUSTMENT") + sum("amountMinor", "CHARGEBACK"), feeMinor: sum("feeMinor"), taxMinor: sum("taxMinor"), netMinor: sum("netMinor"),
      };
    };
  }

  api.workspace("payments:read", "get", "/settlements", "payments", { summary: "List settlements with totals", query: pageQuery.extend(dateRange) }, async ({ tenantId }, { query }) => {
    const rows = await ctx.db.settlement.findMany({ where: { tenantId, ...between("settledAt", query) }, include: gateway, orderBy: [{ settledAt: query.order }, { id: query.order }], ...pageArgs(query) });
    const total = await settlementTotals(rows.map((row) => row.id));
    return toPage(rows, query.limit, (row) => ({ ...row, ...total(row.id) }));
  });
  api.workspace("payments:read", "get", "/settlements/:id", "payments", { summary: "Settlement with totals", params: idParam }, async ({ tenantId }, { params }) => {
    const settlement = await ctx.db.settlement.findFirst({ where: { id: params.id, tenantId }, include: gateway });
    if (!settlement) throw notFound("Settlement");
    return { ...settlement, ...(await settlementTotals([settlement.id]))(settlement.id) };
  });
  api.workspace("payments:read", "get", "/settlements/:id/items", "payments", { summary: "Entries in a settlement", params: idParam, query: pageQuery }, async ({ tenantId }, { params, query }) => {
    if (!(await ctx.db.settlement.findFirst({ where: { id: params.id, tenantId }, select: { id: true } }))) throw notFound("Settlement");
    const rows = await ctx.db.settlementItem.findMany({ where: { settlementId: params.id }, orderBy: { id: query.order }, ...pageArgs(query) });
    return toPage(rows, query.limit, (row) => row);
  });

  api.workspace("events:read", "get", "/overview", "workspace", { summary: "Dashboard figures for the last 7, 30 or 90 days", query: z.object({ days: z.coerce.number().pipe(z.union([z.literal(7), z.literal(30), z.literal(90)])).default(7) }) }, async ({ tenantId, tenant, permissions }, { query }) => {
    const { days } = query;
    const zone = tenant.timezone;
    const since = new Date(Date.now() - days * 86_400_000);
    const mayReadPayments = permissions.has("payments:read");
    const [events, deliveries, deadLetters, daily, volume, providers, connections, lastRun] = await Promise.all([
      ctx.db.webhookEvent.count({ where: { tenantId, receivedAt: { gte: since } } }),
      ctx.db.eventDelivery.groupBy({ by: ["status"], where: { tenantId, createdAt: { gte: since } }, _count: true }),
      ctx.db.deadLetterEvent.count({ where: { tenantId, resolvedAt: null } }),
      ctx.db.$queryRaw<Array<{ day: string; events: number; delivered: number; failed: number }>>`
        SELECT to_char(d.day, 'YYYY-MM-DD') AS day, COALESCE(e.n, 0)::int AS events, COALESCE(x.delivered, 0)::int AS delivered, COALESCE(x.failed, 0)::int AS failed
        FROM generate_series((now() AT TIME ZONE ${zone})::date - ${days - 1}::int, (now() AT TIME ZONE ${zone})::date, '1 day') AS d(day)
        LEFT JOIN (SELECT ("receivedAt" AT TIME ZONE 'UTC' AT TIME ZONE ${zone})::date AS day, count(*) AS n FROM "WebhookEvent" WHERE "tenantId" = ${tenantId}::uuid AND "receivedAt" >= ${since} GROUP BY 1) e ON e.day = d.day
        LEFT JOIN (SELECT ("createdAt" AT TIME ZONE 'UTC' AT TIME ZONE ${zone})::date AS day, count(*) FILTER (WHERE status = 'DELIVERED') AS delivered, count(*) FILTER (WHERE status = 'DEAD') AS failed
          FROM "EventDelivery" WHERE "tenantId" = ${tenantId}::uuid AND "createdAt" >= ${since} GROUP BY 1) x ON x.day = d.day
        ORDER BY 1`,
      mayReadPayments
        ? ctx.db.$queryRaw<Array<{ currency: string; captured: bigint; refunded: bigint; payments: number }>>`
            SELECT currency, sum("amountMinor")::bigint AS captured, sum("refundedMinor")::bigint AS refunded, count(*)::int AS payments
            FROM "Payment" WHERE "tenantId" = ${tenantId}::uuid AND status = 'CAPTURED' AND "occurredAt" >= ${since} GROUP BY currency ORDER BY count(*) DESC`
        : [],
      ctx.db.webhookEvent.groupBy({ by: ["provider"], where: { tenantId, receivedAt: { gte: since } }, _count: true }),
      ctx.db.gatewayConnection.findMany({ where: { tenantId }, select: { id: true, name: true, provider: true, status: true, lastEventAt: true, lastSignatureFailureAt: true } }),
      ctx.db.reconciliationRun.findFirst({ where: { tenantId, status: "COMPLETED" }, orderBy: { completedAt: "desc" }, select: { id: true, summary: true, completedAt: true, periodStart: true, periodEnd: true } }),
    ]);
    const count = (status: string) => deliveries.find((row) => row.status === status)?._count ?? 0;
    return {
      days, events, delivered: count("DELIVERED"), failed: count("DEAD"), retrying: count("RETRYING"), pending: count("PENDING") + count("DELIVERING"), openDeadLetters: deadLetters, daily,
      volume, providers: providers.map((row) => ({ provider: row.provider, label: GATEWAYS[row.provider].label, events: row._count })),
      gateways: connections.map((row) => ({
        id: row.id, name: row.name, provider: row.provider,
        health: row.status === "DISABLED" ? "disabled" : row.lastSignatureFailureAt && (!row.lastEventAt || row.lastSignatureFailureAt > row.lastEventAt) ? "failing" : row.lastEventAt ? "healthy" : "waiting",
      })),
      lastRun,
    };
  });
}
