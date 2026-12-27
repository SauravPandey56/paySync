import type { Plan, PlanId } from "@paysync/core/plans";
import type { Minor } from "./format";

export interface Page<T> { data: T[]; nextCursor: string | null }
export type Role = "OWNER" | "ADMIN" | "DEVELOPER" | "VIEWER";
export interface Workspace { id: string; name: string; status: "ACTIVE" | "SUSPENDED"; timezone: string; role: Role; permissions: string[] }
export interface Me { user: { id: string; name: string; email: string; emailVerified: boolean }; workspaces: Workspace[] }
export interface WorkspaceDetail { id: string; name: string; timezone: string; slackConnected: boolean; plan: PlanId; limits: Plan; eventsThisMonth: number; statusMessage: string }

export type Health = "healthy" | "failing" | "waiting" | "disabled" | "paused" | "suspended";
export interface Overview {
  days: number; events: number; delivered: number; failed: number; retrying: number; pending: number; openDeadLetters: number;
  daily: Array<{ day: string; events: number; delivered: number; failed: number }>;
  volume: Array<{ currency: string; captured: Minor; refunded: Minor; payments: number }>;
  providers: Array<{ provider: string; label: string; events: number }>;
  gateways: Array<{ id: string; name: string; provider: string; health: Health }>;
  lastRun: { id: string; summary: RunSummary; completedAt: string; periodStart: string; periodEnd: string } | null;
}

export type DeliveryStatus = "PENDING" | "DELIVERING" | "RETRYING" | "DELIVERED" | "DEAD";
export interface EventRow { id: string; provider: string; eventType: string; providerEventType: string; gatewayEventId: string; paymentRef: string | null; status: string; duplicateCount: number; occurredAt: string; receivedAt: string; gateway: string; deliveries: DeliveryStatus[] }
export interface Attempt { id: string; number: number; statusCode: number | null; durationMs: number; errorClass: string | null; error: string | null; responseSnippet: string | null; createdAt: string }
export interface Delivery {
  id: string; status: DeliveryStatus; attemptCount: number; attemptLimit: number; nextAttemptAt: string | null; lastErrorClass: string | null; lastError: string | null; lastStatusCode: number | null; deliveredAt: string | null; createdAt: string; eventId: string;
  endpoint: { id: string; url: string; description: string; active: boolean; deletedAt: string | null };
}
export interface DeliveryRow extends Delivery { event: { eventType: string; provider: string; paymentRef: string | null } }
export interface EventDetail extends Omit<EventRow, "gateway" | "deliveries"> {
  processError: string | null; processAttempts: number; lastDuplicateAt: string | null; processedAt: string | null; payloadPurgedAt: string | null; normalized: unknown; headers: Record<string, string>;
  connection: { id: string; name: string }; deliveries: Array<Delivery & { attempts: Attempt[] }>; replays: Array<{ id: string; operatorName: string; reason: string; createdAt: string }>;
}
export interface DeadLetter { id: string; eventId: string; errorClass: string; reason: string; resolution: string | null; resolvedAt: string | null; createdAt: string; eventType: string; provider: string; paymentRef: string | null; attempts: number | null; destination: string | null }
export interface Replay { id: string; eventId: string; eventType: string; provider: string; destination: string | null; outcome: string; operatorName: string; operatorType: string; reason: string; createdAt: string }

interface Ref { connection: { id: string; name: string } }
export interface Payment extends Ref { id: string; provider: string; gatewayPaymentId: string; gatewayOrderId: string | null; orderRef: string | null; status: string; amountMinor: Minor; refundedMinor: Minor; feeMinor: Minor | null; taxMinor: Minor | null; currency: string; method: string | null; occurredAt: string }
export interface Refund extends Ref { id: string; provider: string; gatewayRefundId: string; gatewayPaymentId: string | null; status: string; amountMinor: Minor; currency: string; occurredAt: string }
export interface SettlementItem { id: string; kind: string; gatewayRef: string; gatewayPaymentId: string | null; amountMinor: Minor; feeMinor: Minor; taxMinor: Minor; netMinor: Minor }
export interface PaymentDetail extends Payment {
  refunds: Refund[]; settlementItems: Array<SettlementItem & { settlement: { gatewaySettlementId: string; settledAt: string | null } }>;
  history: Array<{ id: string; sourceType: string; before: Record<string, unknown> | null; after: Record<string, unknown>; createdAt: string }>;
}
export interface Settlement extends Ref { id: string; provider: string; gatewaySettlementId: string; currency: string; reportedNetMinor: Minor | null; utr: string | null; settledAt: string | null; itemCount: number; paymentsMinor: Minor; refundsMinor: Minor; adjustmentsMinor: Minor; feeMinor: Minor; taxMinor: Minor; netMinor: Minor }

export interface RunSummary { counts: Record<string, number>; matched: number; mismatched: number; records: number; orders: number; payments: number; settlements: number }
export interface Run { id: string; connectionId: string | null; storeId: string | null; periodStart: string; periodEnd: string; timezone: string; settlementLagDays: number; status: "QUEUED" | "RUNNING" | "COMPLETED" | "FAILED" | "CANCELED"; error: string | null; summary: RunSummary | null; scheduleId: string | null; createdAt: string; completedAt: string | null }
export interface Schedule { id: string; connectionId: string | null; storeId: string | null; frequency: "DAILY" | "WEEKLY" | "MONTHLY"; timeOfDay: string; weekday: number | null; dayOfMonth: number | null; lookbackDays: number; settlementLagDays: number; active: boolean; nextRunAt: string; lastRun: { id: string; status: Run["status"]; createdAt: string } | null }
export type Review = "OPEN" | "UNDER_REVIEW" | "RESOLVED";
export interface RunItem { id: string; status: string; review: Review; reviewNote: string | null; orderRef: string | null; gatewayPaymentId: string | null; settlementRef: string | null; currency: string | null; expectedMinor: Minor | null; actualMinor: Minor | null; matchedBy: string | null; explanation: string }
export interface ImportRow { id: string; kind: string; filename: string; rowCount: number; createdCount: number; updatedCount: number; unchangedCount: number; createdAt: string }
export interface ImportOutcome { imported: boolean; rowCount: number; issueCount: number; issues: Array<{ line: number; column: string; message: string }>; headers?: string[]; missing?: string[]; columns?: { required: string[]; optional: string[] }; created?: number; updated?: number; unchanged?: number }

export interface CredentialField { key: string; label: string; help: string; secret: boolean; required: boolean; options?: string[] }
export interface Provider { id: string; label: string; docsUrl: string; credentialFields: CredentialField[]; signsBody: boolean; capabilities: { webhooks: boolean; credentialCheck: boolean; apiSync: string[] } }
export interface Gateway {
  id: string; provider: string; label: string; name: string; mode: "TEST" | "LIVE"; status: "ACTIVE" | "DISABLED"; store: { id: string; name: string }; webhookUrl: string; health: Health;
  credentials: Array<{ key: string; label: string; configured: boolean; value: string | null }>; canCheck: boolean; syncs: string[]; credentialsStored: boolean; signsBody: boolean; lastEventAt: string | null; signatureFailures: number;
  lastSignatureFailureAt: string | null; lastValidatedAt: string | null; lastValidationError: string | null; lastSyncedAt: string | null; rotationEndsAt: string | null;
}
export interface Endpoint { id: string; url: string; description: string; eventTypes: string[]; active: boolean; maxAttempts: number; timeoutMs: number; health: Health; consecutiveFailures: number; circuitOpenUntil: string | null; lastSuccessAt: string | null; lastFailureAt: string | null; rotationEndsAt: string | null }
export interface Store { id: string; name: string; gateways: number; createdAt: string }

export interface ApiKey { id: string; name: string; prefix: string; scopes: string[]; expiresAt: string | null; lastUsedAt: string | null; revokedAt: string | null; createdAt: string }
export interface Member { id: string; userId: string; name: string; email: string; role: Role; joinedAt: string }
export interface Invitation { id: string; email: string; role: Role; expiresAt: string; expired: boolean }
export interface Notification { id: string; type: string; title: string; body: string; link: string | null; count: number; readAt: string | null; lastSeenAt: string }
export interface Preference { type: string; label: string; email: boolean; slack: boolean; inApp: boolean }
export interface SessionRow { id: string; ip: string | null; userAgent: string | null; lastSeenAt: string; createdAt: string; current: boolean }
export interface AuditRow { id: string; actorType: string; actorName: string; action: string; targetType: string | null; targetId: string | null; metadata: Record<string, unknown>; ip: string | null; createdAt: string }
export interface Billing {
  plan: PlanId; limits: Plan; eventsThisMonth: number; status: "ACTIVE" | "PAST_DUE" | "CANCELED"; subscribedPlan: PlanId; provider: string | null; currentPeriodEnd: string | null; cancelAtPeriodEnd: boolean;
  invoices: Array<{ id: string; amountMinor: Minor; currency: string; status: string; hostedUrl: string | null; issuedAt: string }>; plans: Record<PlanId, Plan>; available: { STRIPE: boolean; RAZORPAY: boolean };
}
