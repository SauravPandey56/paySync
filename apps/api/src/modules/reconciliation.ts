import { randomUUID } from "node:crypto";
import { applyPayments, applyRefunds, applySettlement, csvCell, IMPORT_COLUMNS, isCurrency, minorToDecimal, nextRunAt, parseImport, queueRun, recordFinancialChanges, scheduledRun, sha256Hex, type LedgerContext, type Outcome, type ParsedImport } from "@paysync/core";
import { ImportKind, isUniqueViolation, OrderStatus, ReconciliationStatus, ReviewState, ScheduleFrequency, type Prisma, type Tx } from "@paysync/database";
import express, { type Request } from "express";
import { z } from "zod";
import { auditWorkspace } from "../audit.js";
import type { AppContext } from "../context.js";
import { badRequest, conflict, forbidden, notFound } from "../http/errors.js";
import { idParam, pageArgs, pageQuery, toPage, type Api } from "../http/router.js";
import type { WorkspaceActor } from "../http/session.js";

const BATCH = 250;
const MAX_PERIOD_DAYS = 93;
const MAX_SCHEDULES = 20;
const kindSchema = z.enum(ImportKind);

const mappingSchema = z.string().max(2000).transform((value, issue) => {
  try {
    return z.record(z.string(), z.string().min(1).max(200)).parse(JSON.parse(value));
  } catch {
    issue.addIssue({ code: "custom", message: "Send the mapping as a JSON object of PaySync column to file column" });
    return z.NEVER;
  }
});

type ImportContext = Pick<LedgerContext, "tenantId" | "sourceId"> & { targetId: string; ledger: LedgerContext | null };

type OrderRow = Extract<ParsedImport, { kind: "ORDERS" }>["rows"][number];

async function applyOrders(tx: Tx, context: Pick<ImportContext, "tenantId" | "targetId" | "sourceId">, rows: OrderRow[], sourceType: "IMPORT" | "API" = "IMPORT"): Promise<Outcome[]> {
  const { tenantId, targetId: storeId, sourceId } = context;
  const source = { tenantId, sourceType, sourceId };
  // Locked in one order, so parallel batches neither deadlock nor record a stale "before".
  await tx.$queryRaw`SELECT 1 FROM "InternalOrder" WHERE "storeId" = ${storeId}::uuid AND "orderRef" = ANY(${rows.map((row) => row.orderRef)}) ORDER BY "id" FOR UPDATE`;
  const inserted = await tx.internalOrder.createManyAndReturn({ skipDuplicates: true, data: rows.map((row) => ({ tenantId, storeId, ...row })) });
  await recordFinancialChanges(tx, source, "ORDER", inserted.map((row) => ({ id: row.id, before: null, after: row })));
  const fresh = new Set(inserted.map((row) => row.orderRef));
  const outcomes: Outcome[] = [];
  for (const row of rows) {
    if (fresh.delete(row.orderRef)) {
      outcomes.push("created");
      continue;
    }
    const where = { storeId_orderRef: { storeId, orderRef: row.orderRef } };
    const current = await tx.internalOrder.findUniqueOrThrow({ where });
    const same = current.status === row.status && current.amountMinor === row.amountMinor && current.refundedMinor === row.refundedMinor
      && current.currency === row.currency && current.paymentRef === row.paymentRef && current.occurredAt.getTime() === row.occurredAt.getTime();
    if (same) {
      outcomes.push("unchanged");
      continue;
    }
    // Orders are the merchant's own data, so a newer file may correct them. The old values stay in the trail.
    const updated = await tx.internalOrder.update({ where, data: row });
    await recordFinancialChanges(tx, source, "ORDER", [{ id: current.id, before: current, after: updated }]);
    outcomes.push("updated");
  }
  return outcomes;
}

type Task = (tx: Tx) => Promise<Outcome[]>;
const batches = <T>(rows: T[], run: (tx: Tx, batch: T[]) => Promise<Outcome[]>): Task[] =>
  Array.from({ length: Math.ceil(rows.length / BATCH) }, (_, index) => (tx) => run(tx, rows.slice(index * BATCH, (index + 1) * BATCH)));

function importTasks(data: ParsedImport, context: ImportContext): Task[] {
  if (data.kind === "ORDERS") return batches(data.rows, (tx, rows) => applyOrders(tx, context, rows));
  const { ledger } = context;
  if (!ledger) throw new Error("A gateway is required for this import");
  switch (data.kind) {
    case "PAYMENTS": return batches(data.rows, (tx, rows) => applyPayments(tx, ledger, rows));
    case "REFUNDS": return batches(data.rows, (tx, rows) => applyRefunds(tx, ledger, rows));
    case "SETTLEMENTS": return data.rows.map((row) => async (tx) => [await applySettlement(tx, ledger, row.settlement, row.items)]);
  }
}

export function reconciliationRoutes(api: Api, ctx: AppContext) {
  /** Imports go into a store (orders) or a gateway connection (everything else). */
  async function resolveTarget(tenantId: string, kind: ImportKind, targetId: string, sourceId: string): Promise<ImportContext> {
    if (kind === "ORDERS") {
      if (!(await ctx.db.store.findFirst({ where: { id: targetId, tenantId } }))) throw notFound("Store");
      return { tenantId, targetId, sourceId, ledger: null };
    }
    const connection = await ctx.db.gatewayConnection.findFirst({ where: { id: targetId, tenantId } });
    if (!connection) throw notFound("Gateway");
    return { tenantId, targetId, sourceId, ledger: { tenantId, connectionId: connection.id, provider: connection.provider, sourceType: "IMPORT", sourceId } };
  }
  function requireMember(workspace: WorkspaceActor): string {
    if (workspace.actor.type !== "USER") throw forbidden("This action needs a signed-in member");
    return workspace.actor.id;
  }

  api.workspace("reconciliation:read", "get", "/imports/template/:kind", "reconciliation", { summary: "CSV template for an import", params: z.object({ kind: kindSchema }) }, async (_workspace, { params, res }) => {
    const { required, optional } = IMPORT_COLUMNS[params.kind];
    res.type("text/csv").attachment(`paysync-${params.kind.toLowerCase()}.csv`).send(`${[...required, ...optional].join(",")}\n`);
  });

  api.workspace("reconciliation:write", "post", "/imports", "reconciliation", {
    summary: "Import a CSV file sent as a text/csv body. With dryRun=true it is only validated. mapping is a JSON object from PaySync column to the file's header", status: 201,
    before: [express.raw({ type: "text/csv", limit: "5mb" })],
    query: z.object({ kind: kindSchema, targetId: z.uuid(), filename: z.string().trim().min(1).max(200), dryRun: z.enum(["true", "false"]).default("false"), mapping: mappingSchema.optional() }),
  }, async (workspace, { req, query }) => {
    const createdById = requireMember(workspace);
    const { tenantId, tenant } = workspace;
    const raw: unknown = req.body;
    if (!Buffer.isBuffer(raw) || raw.length === 0) throw badRequest("Send the file as a text/csv body");
    const batchId = randomUUID();
    const context = await resolveTarget(tenantId, query.kind, query.targetId, batchId);
    const text = raw.toString("utf8");
    if (text.includes("\uFFFD")) throw badRequest("The file is not UTF-8. Export it again as CSV UTF-8");
    const { issues, rowCount, data, headers, missing } = parseImport(query.kind, text, tenant.timezone, query.mapping);
    if (query.dryRun === "true" || issues.length > 0) return { imported: false, rowCount, issueCount: issues.length, issues: issues.slice(0, 200), headers, missing, columns: IMPORT_COLUMNS[query.kind] };

    // The same file read with another mapping is another import.
    const mapping = query.mapping && Object.keys(query.mapping).length > 0 ? query.mapping : null;
    const sha256 = sha256Hex(mapping ? Buffer.concat([raw, Buffer.from(JSON.stringify(Object.entries(mapping).sort()))]) : raw);
    const identity = { tenantId, kind: query.kind, targetId: query.targetId, sha256 };
    if (await ctx.db.importBatch.findUnique({ where: { tenantId_kind_targetId_sha256: identity } })) throw conflict("This exact file was already imported");
    const totals: Record<Outcome, number> = { created: 0, updated: 0, unchanged: 0 };
    // Every row is idempotent, so a failure part-way is repaired by importing the same file again.
    for (const task of importTasks(data, context)) {
      const outcomes = await ctx.db.$transaction(task, { timeout: 60_000 });
      for (const outcome of outcomes) totals[outcome] += 1;
    }
    try {
      await ctx.db.importBatch.create({
        data: { id: batchId, ...identity, filename: query.filename, content: new Uint8Array(raw), ...(mapping && { mapping }), rowCount, createdCount: totals.created, updatedCount: totals.updated, unchangedCount: totals.unchanged, createdById },
      });
    } catch (error) {
      throw isUniqueViolation(error) ? conflict("This exact file was already imported") : error;
    }
    await auditWorkspace(ctx.db, req, workspace, { action: "import.completed", targetType: "import", targetId: batchId, metadata: { kind: query.kind, rows: rowCount, ...totals } });
    return { imported: true, id: batchId, rowCount, issueCount: 0, issues: [], ...totals };
  });

  const minor = z.union([z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), z.string().regex(/^\d{1,18}$/)]).transform(BigInt);
  const orderSchema = z.object({
    orderRef: z.string().trim().min(1).max(200), paymentRef: z.string().trim().min(1).max(200).nullable().default(null), status: z.enum(OrderStatus),
    amountMinor: minor, refundedMinor: minor.default(0n), currency: z.string().refine(isCurrency, "Use an ISO 4217 code such as INR"), createdAt: z.iso.datetime({ offset: true }),
  });
  api.workspace("reconciliation:write", "post", "/orders", "reconciliation", {
    summary: "Create or update up to 250 of your own orders. Sending the same orders again changes nothing",
    body: z.object({
      storeId: z.uuid(),
      orders: z.array(orderSchema).min(1).max(BATCH).refine((orders) => new Set(orders.map((order) => order.orderRef)).size === orders.length, "An orderRef appears more than once"),
    }),
  }, async ({ tenantId, actor }, { body }) => {
    if (!(await ctx.db.store.findFirst({ where: { id: body.storeId, tenantId } }))) throw notFound("Store");
    const rows = body.orders.map(({ createdAt, ...order }) => ({ ...order, occurredAt: new Date(createdAt) }));
    // Each change is written to the append-only trail with the key or member that made it.
    const outcomes = await ctx.db.$transaction((tx) => applyOrders(tx, { tenantId, targetId: body.storeId, sourceId: actor.id }, rows, "API"), { timeout: 20_000 });
    const tally = (outcome: Outcome) => outcomes.filter((item) => item === outcome).length;
    return { created: tally("created"), updated: tally("updated"), unchanged: tally("unchanged") };
  });

  api.workspace("reconciliation:read", "get", "/imports", "reconciliation", { summary: "Import history", query: pageQuery }, async ({ tenantId }, { query }) => {
    const rows = await ctx.db.importBatch.findMany({ where: { tenantId }, omit: { content: true, sha256: true, tenantId: true }, orderBy: [{ createdAt: query.order }, { id: query.order }], ...pageArgs(query) });
    return toPage(rows, query.limit, (row) => row);
  });

  const lockTenant = (tx: Tx, tenantId: string) => tx.$queryRaw`SELECT 1 FROM "Tenant" WHERE "id" = ${tenantId}::uuid FOR UPDATE`;
  async function checkScope(tenantId: string, { connectionId, storeId }: { connectionId?: string | null | undefined; storeId?: string | null | undefined }): Promise<void> {
    if (connectionId && !(await ctx.db.gatewayConnection.findFirst({ where: { id: connectionId, tenantId } }))) throw notFound("Gateway");
    if (storeId && !(await ctx.db.store.findFirst({ where: { id: storeId, tenantId } }))) throw notFound("Store");
  }
  /** Refuses a run that would only repeat one still in progress. */
  const startRun = (workspace: WorkspaceActor, req: Request, data: Prisma.ReconciliationRunCreateManyInput) => ctx.db.$transaction(async (tx) => {
    const { tenantId, connectionId = null, storeId = null, periodStart, periodEnd, settlementLagDays } = data;
    await lockTenant(tx, tenantId);
    if (await tx.reconciliationRun.findFirst({ where: { tenantId, connectionId, storeId, periodStart, periodEnd, settlementLagDays, status: { in: ["QUEUED", "RUNNING"] } } })) throw conflict("The same reconciliation is already running");
    const run = (await queueRun(tx, data))!;
    await auditWorkspace(tx, req, workspace, { action: "reconciliation.started", targetType: "run", targetId: run.id, ...(run.scheduleId && { metadata: { scheduleId: run.scheduleId } }) });
    return { id: run.id, status: run.status };
  });

  api.workspace("reconciliation:write", "post", "/reconciliation/runs", "reconciliation", {
    summary: "Start a reconciliation run", status: 202,
    body: z.object({
      periodStart: z.iso.datetime({ offset: true }), periodEnd: z.iso.datetime({ offset: true }), connectionId: z.uuid().nullish(), storeId: z.uuid().nullish(), settlementLagDays: z.number().int().min(0).max(60).default(3),
    }).refine((value) => new Date(value.periodStart) < new Date(value.periodEnd), { path: ["periodEnd"], message: "End must be after start" })
      .refine((value) => new Date(value.periodEnd).getTime() - new Date(value.periodStart).getTime() <= MAX_PERIOD_DAYS * 86_400_000, { path: ["periodEnd"], message: `Choose at most ${MAX_PERIOD_DAYS} days` }),
  }, async (workspace, { req, body }) => {
    const { tenantId, tenant } = workspace;
    const createdById = requireMember(workspace);
    await checkScope(tenantId, body);
    return startRun(workspace, req, { tenantId, connectionId: body.connectionId ?? null, storeId: body.storeId ?? null, periodStart: new Date(body.periodStart), periodEnd: new Date(body.periodEnd), timezone: tenant.timezone, settlementLagDays: body.settlementLagDays, createdById });
  });
  api.workspace("reconciliation:write", "post", "/reconciliation/runs/:id/cancel", "reconciliation", { summary: "Cancel a run that has not finished", params: idParam }, async (workspace, { req, params }) => {
    await loadRun(workspace.tenantId, params.id);
    return ctx.db.$transaction(async (tx) => {
      // The worker saves results only while the run is still RUNNING, so nothing appears after this.
      const { count } = await tx.reconciliationRun.updateMany({ where: { id: params.id, status: { in: ["QUEUED", "RUNNING"] } }, data: { status: "CANCELED", completedAt: new Date() } });
      if (count === 0) throw conflict("This run has already finished");
      await auditWorkspace(tx, req, workspace, { action: "reconciliation.canceled", targetType: "run", targetId: params.id });
      return { status: "CANCELED" };
    });
  });

  const scheduleSchema = z.object({
    connectionId: z.uuid().nullable(), storeId: z.uuid().nullable(), frequency: z.enum(ScheduleFrequency), timeOfDay: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a time such as 06:30"),
    weekday: z.number().int().min(1).max(7).nullable(), dayOfMonth: z.number().int().min(1).max(28).nullable(), lookbackDays: z.number().int().min(1).max(MAX_PERIOD_DAYS), settlementLagDays: z.number().int().min(0).max(60),
  });
  type Schedule = z.infer<typeof scheduleSchema>;
  /** Drops the fields the frequency does not use, so equal schedules look equal. */
  function normalize(schedule: Schedule): Schedule {
    const weekday = schedule.frequency === "WEEKLY" ? schedule.weekday : null;
    const dayOfMonth = schedule.frequency === "MONTHLY" ? schedule.dayOfMonth : null;
    if (schedule.frequency === "WEEKLY" && !weekday) throw badRequest("Some fields are invalid", { weekday: "Choose a day of the week" });
    if (schedule.frequency === "MONTHLY" && !dayOfMonth) throw badRequest("Some fields are invalid", { dayOfMonth: "Choose a day of the month" });
    return { ...schedule, weekday, dayOfMonth };
  }
  async function assertUnique(tx: Tx, tenantId: string, { connectionId, storeId, frequency, weekday, dayOfMonth }: Schedule, exceptId?: string): Promise<void> {
    await lockTenant(tx, tenantId);
    if (await tx.reconciliationSchedule.findFirst({ where: { tenantId, connectionId, storeId, frequency, weekday, dayOfMonth, ...(exceptId && { id: { not: exceptId } }) } })) throw conflict("A schedule for the same records on the same days already exists");
  }
  async function loadSchedule(tenantId: string, id: string) {
    const schedule = await ctx.db.reconciliationSchedule.findFirst({ where: { id, tenantId } });
    if (!schedule) throw notFound("Schedule");
    return schedule;
  }
  api.workspace("reconciliation:read", "get", "/reconciliation/schedules", "reconciliation", { summary: "List reconciliation schedules with their latest run" }, async ({ tenantId }) => ({
    data: (await ctx.db.reconciliationSchedule.findMany({ where: { tenantId }, omit: { tenantId: true }, orderBy: { createdAt: "asc" }, include: { runs: { orderBy: { createdAt: "desc" }, take: 1, select: { id: true, status: true, createdAt: true } } } }))
      .map(({ runs, ...schedule }) => ({ ...schedule, lastRun: runs[0] ?? null })),
  }));
  api.workspace("reconciliation:write", "post", "/reconciliation/schedules", "reconciliation", {
    summary: "Run reconciliation on a schedule, on the workspace's clock. Each run covers the given number of whole days before it", status: 201,
    body: scheduleSchema.extend({ connectionId: z.uuid().nullable().default(null), storeId: z.uuid().nullable().default(null), weekday: scheduleSchema.shape.weekday.default(null), dayOfMonth: scheduleSchema.shape.dayOfMonth.default(null), lookbackDays: scheduleSchema.shape.lookbackDays.default(7), settlementLagDays: scheduleSchema.shape.settlementLagDays.default(3) }),
  }, async (workspace, { req, body }) => {
    const { tenantId, tenant } = workspace;
    const createdById = requireMember(workspace);
    const schedule = normalize(body);
    await checkScope(tenantId, schedule);
    return ctx.db.$transaction(async (tx) => {
      await assertUnique(tx, tenantId, schedule);
      if ((await tx.reconciliationSchedule.count({ where: { tenantId } })) >= MAX_SCHEDULES) throw conflict(`A workspace can have ${MAX_SCHEDULES} schedules. Delete one first`);
      const created = await tx.reconciliationSchedule.create({ data: { tenantId, createdById, ...schedule, nextRunAt: nextRunAt(schedule, tenant.timezone, new Date()) } });
      await auditWorkspace(tx, req, workspace, { action: "reconciliation.schedule_created", targetType: "schedule", targetId: created.id, metadata: { ...schedule } });
      return { id: created.id, nextRunAt: created.nextRunAt };
    });
  });
  api.workspace("reconciliation:write", "patch", "/reconciliation/schedules/:id", "reconciliation", { summary: "Change, pause or resume a schedule", params: idParam, body: scheduleSchema.extend({ active: z.boolean() }).partial() }, async (workspace, { req, params, body }) => {
    const { tenantId, tenant } = workspace;
    const current = await loadSchedule(tenantId, params.id);
    const { active = current.active, ...changes } = body;
    const schedule = normalize(scheduleSchema.parse({ ...current, ...changes }));
    await checkScope(tenantId, schedule);
    return ctx.db.$transaction(async (tx) => {
      await assertUnique(tx, tenantId, schedule, current.id);
      // Counted from now: resuming does not run what was missed while paused.
      const updated = await tx.reconciliationSchedule.update({ where: { id: current.id }, data: { ...schedule, active, nextRunAt: nextRunAt(schedule, tenant.timezone, new Date()) } });
      await auditWorkspace(tx, req, workspace, { action: "reconciliation.schedule_updated", targetType: "schedule", targetId: current.id, metadata: body });
      return { id: updated.id, active: updated.active, nextRunAt: updated.nextRunAt };
    });
  });
  api.workspace("reconciliation:write", "delete", "/reconciliation/schedules/:id", "reconciliation", { summary: "Delete a schedule. Its past runs are kept", params: idParam, status: 204 }, async (workspace, { req, params }) => {
    const { id } = await loadSchedule(workspace.tenantId, params.id);
    await ctx.db.$transaction([ctx.db.reconciliationSchedule.delete({ where: { id } }), auditWorkspace(ctx.db, req, workspace, { action: "reconciliation.schedule_deleted", targetType: "schedule", targetId: id })]);
  });
  api.workspace("reconciliation:write", "post", "/reconciliation/schedules/:id/run", "reconciliation", { summary: "Run a schedule now, without changing when it runs next", params: idParam, status: 202 }, async (workspace, { req, params }) => {
    const createdById = requireMember(workspace);
    return startRun(workspace, req, { ...scheduledRun(await loadSchedule(workspace.tenantId, params.id), workspace.tenant.timezone, new Date()), createdById });
  });

  api.workspace("reconciliation:read", "get", "/reconciliation/runs", "reconciliation", { summary: "List runs", query: pageQuery }, async ({ tenantId }, { query }) => {
    const rows = await ctx.db.reconciliationRun.findMany({ where: { tenantId }, orderBy: [{ createdAt: query.order }, { id: query.order }], ...pageArgs(query) });
    return toPage(rows, query.limit, (row) => row);
  });
  async function loadRun(tenantId: string, id: string) {
    const run = await ctx.db.reconciliationRun.findFirst({ where: { id, tenantId } });
    if (!run) throw notFound("Reconciliation run");
    return run;
  }
  api.workspace("reconciliation:read", "get", "/reconciliation/runs/:id", "reconciliation", { summary: "Get a run", params: idParam }, async ({ tenantId }, { params }) => loadRun(tenantId, params.id));

  const itemFilters = z.object({ status: z.enum(ReconciliationStatus).optional(), review: z.enum(ReviewState).optional(), onlyMismatches: z.enum(["true", "false"]).optional() });
  const itemWhere = (runId: string, filters: z.infer<typeof itemFilters>) => ({
    runId, ...(filters.onlyMismatches === "true" && { status: { not: ReconciliationStatus.MATCHED } }), ...(filters.status && { status: filters.status }), ...(filters.review && { review: filters.review }),
  });
  api.workspace("reconciliation:read", "get", "/reconciliation/runs/:id/items", "reconciliation", { summary: "Results of a run", params: idParam, query: pageQuery.extend(itemFilters.shape) }, async ({ tenantId }, { params, query }) => {
    await loadRun(tenantId, params.id);
    const rows = await ctx.db.reconciliationItem.findMany({ where: itemWhere(params.id, query), orderBy: { id: query.order }, ...pageArgs(query) });
    return toPage(rows, query.limit, (row) => row);
  });
  api.workspace("reconciliation:write", "patch", "/reconciliation/items/:id", "reconciliation", { summary: "Record a review decision", params: idParam, body: z.object({ review: z.enum(ReviewState), note: z.string().trim().max(1000).default("") }) }, async (workspace, { req, params, body }) => {
    const reviewedById = requireMember(workspace);
    const item = await ctx.db.reconciliationItem.findFirst({ where: { id: params.id, tenantId: workspace.tenantId } });
    if (!item) throw notFound("Reconciliation item");
    if (body.review === "RESOLVED" && body.note.length < 3) throw badRequest("Some fields are invalid", { note: "Explain how this was resolved" });
    const updated = await ctx.db.reconciliationItem.update({ where: { id: item.id }, data: { review: body.review, reviewNote: body.note, reviewedById, reviewedAt: new Date() } });
    await auditWorkspace(ctx.db, req, workspace, { action: "reconciliation.reviewed", targetType: "reconciliation_item", targetId: item.id, metadata: { from: item.review, to: body.review, note: body.note } });
    return updated;
  });

  api.workspace("reconciliation:read", "get", "/reconciliation/runs/:id/export", "reconciliation", { summary: "Download results as CSV", params: idParam, query: itemFilters }, async ({ tenantId }, { params, query, res }) => {
    const run = await loadRun(tenantId, params.id);
    res.type("text/csv").attachment(`paysync-reconciliation-${run.id}.csv`);
    res.write("status,review,order_ref,payment_id,settlement_id,currency,expected,actual,matched_by,explanation,review_note\n");
    const money = (minor: bigint | null, currency: string | null) => (minor === null || currency === null ? null : minorToDecimal(minor, currency));
    let cursor: string | undefined;
    do {
      const rows = await ctx.db.reconciliationItem.findMany({ where: itemWhere(run.id, query), orderBy: { id: "asc" }, ...pageArgs({ limit: 999, cursor }) });
      for (const row of rows.slice(0, 999)) {
        res.write(`${[row.status, row.review, row.orderRef, row.gatewayPaymentId, row.settlementRef, row.currency, money(row.expectedMinor, row.currency), money(row.actualMinor, row.currency), row.matchedBy, row.explanation, row.reviewNote].map(csvCell).join(",")}\n`);
      }
      cursor = rows.length > 999 ? rows[998]?.id : undefined;
    } while (cursor);
    res.end();
  });
}
