import type { PlanId } from "@paysync/core/plans";
import type { Minor } from "./format";
import type { Attempt, AuditRow, DeliveryStatus, Run, RunItem } from "./types";

export type Range = "24h" | "7d" | "30d" | "90d";
export const RANGES: Array<[Range, string]> = [["24h", "24 hours"], ["7d", "7 days"], ["30d", "30 days"], ["90d", "90 days"]];
export interface TenantRef { id: string; name: string }

export interface PlatformOverview {
  tenants: Record<string, number>; users: number; activeUsers: number; eventsTotal: number; eventsDay: number; deliveries: Record<string, number>; deadLetters: number;
  gateways: Array<{ provider: string; label: string; connections: number; failing: number }>; runs: Record<string, number>; outboxBacklog: number; stuckEvents: number;
}
export interface Queues { available: boolean; data: Array<{ name: string; waiting: number; active: number; delayed: number; failed: number; workers: number }> }
export interface PlatformHealth { uptimeSeconds: number; databaseMs: number | null; redisMs: number | null; oldestDueAt: string | null; waiting: number; retrying: number; lastScheduledRun: { id: string; completedAt: string; tenant: TenantRef } | null }
export interface Security { adminFailures: number; userFailures: number; lockedUsers: number; disabledUsers: number }

interface Totals { events: number; processed: number; deliveries: number; delivered: number; failed: number; payments: number; refunds: number; settlements: number; workspaces: number }
export interface Activity {
  range: Range; unit: "hour" | "day"; series: Array<{ at: string; events: number; delivered: number; failed: number; payments: number; refunds: number; settlements: number; workspaces: number }>;
  current: Totals; previous: Totals; reconciliation: { runs: number; counts: Record<string, number>; toReview: number };
}

export interface AdminUserRow { id: string; name: string; email: string; emailVerifiedAt: string | null; disabledAt: string | null; locked: boolean; createdAt: string; lastSeenAt: string | null; memberships: Array<{ role: string; tenant: TenantRef }> }
export interface AdminUserDetail extends AdminUserRow { openSessions: number; activity: AdminAuditRow[] }
export interface AdminAuditRow extends AuditRow { tenantId: string | null }

export interface AdminPayment {
  id: string; provider: string; gatewayPaymentId: string; gatewayOrderId: string | null; orderRef: string | null; status: string; amountMinor: Minor; refundedMinor: Minor; feeMinor: Minor | null; taxMinor: Minor | null; currency: string; method: string | null;
  occurredAt: string; gateway: string; tenant: TenantRef;
}
type Tracked = Record<string, string | number | null>;
export interface AdminPaymentDetail extends AdminPayment {
  refunds: Array<{ id: string; gatewayRefundId: string; status: string; amountMinor: Minor; currency: string; occurredAt: string }>;
  settlementItems: Array<{ id: string; kind: string; amountMinor: Minor; feeMinor: Minor; taxMinor: Minor; netMinor: Minor; settlement: { gatewaySettlementId: string; settledAt: string | null } }>;
  history: Array<{ id: string; sourceType: string; before: Tracked | null; after: Tracked | null; createdAt: string }>;
}

export interface AdminEvent { id: string; provider: string; eventType: string; providerEventType: string; gatewayEventId: string; paymentRef: string | null; status: string; duplicateCount: number; receivedAt: string; gateway: string; tenant: TenantRef; deliveries: DeliveryStatus[] }
export interface AdminEventDetail extends Omit<AdminEvent, "deliveries"> {
  processError: string | null; processAttempts: number; lastDuplicateAt: string | null; occurredAt: string; processedAt: string | null; replays: Array<{ id: string; operatorName: string; reason: string; createdAt: string }>;
  deliveries: Array<{ id: string; status: DeliveryStatus; attemptCount: number; attemptLimit: number; nextAttemptAt: string | null; lastErrorClass: string | null; lastError: string | null; lastStatusCode: number | null; deliveredAt: string | null; endpoint: { url: string }; attempts: Array<Omit<Attempt, "responseSnippet">> }>;
}
export interface AdminDelivery { id: string; eventId: string; status: DeliveryStatus; attemptCount: number; attemptLimit: number; nextAttemptAt: string | null; lastErrorClass: string | null; lastError: string | null; lastStatusCode: number | null; createdAt: string; updatedAt: string; eventType: string; provider: string; destination: string; tenant: TenantRef }

export type AdminRun = Pick<Run, "id" | "periodStart" | "periodEnd" | "timezone" | "status" | "error" | "summary" | "scheduleId" | "createdAt" | "completedAt"> & { tenant: TenantRef };
export interface AdminRunDetail extends AdminRun { settlementLagDays: number; gateway: string | null; toReview: number }
export type AdminRunItem = RunItem;

export interface AdminGateways {
  providers: Array<{ id: string; label: string; credentialCheck: boolean; syncs: string[]; live: number; test: number; disabled: number; signatureFailing: number; credentialsFailing: number; eventsDay: number; lastEventAt: string | null; lastSyncedAt: string | null }>;
  problems: Array<{ id: string; name: string; provider: string; mode: string; tenant: TenantRef; signature: boolean; signatureFailures: number; lastSignatureFailureAt: string | null; credentials: boolean; lastValidatedAt: string | null }>;
}
export interface AdminSubscription { id: string; plan: PlanId; effectivePlan: PlanId; status: "ACTIVE" | "PAST_DUE" | "CANCELED"; provider: string | null; currentPeriodEnd: string | null; cancelAtPeriodEnd: boolean; pastDueSince: string | null; createdAt: string; tenant: TenantRef }
export interface Revenue {
  plans: Array<{ plan: PlanId; active: number; pastDue: number; canceled: number }>; billed: number; pastDue: number; ending: number; renewing: number; months: string[];
  invoiced: Array<{ month: string; currency: string; amountMinor: Minor; invoices: number }>; byPlan: Array<{ plan: PlanId; currency: string; amountMinor: Minor; invoices: number }>; failedInvoices: number;
}
