export const PLAN_IDS = ["free", "starter", "growth", "business"] as const;
export type PlanId = (typeof PLAN_IDS)[number];

export interface Plan {
  name: string;
  eventsPerMonth: number;
  gateways: number;
  endpoints: number;
  members: number;
  stores: number;
  payloadRetentionDays: number;
  apiSync: boolean;
}

/** The single source of plan limits, used by the API, the worker and the pricing page. */
export const PLANS: Record<PlanId, Plan> = {
  free: { name: "Free", eventsPerMonth: 5_000, gateways: 2, endpoints: 1, members: 2, stores: 1, payloadRetentionDays: 7, apiSync: false },
  starter: { name: "Starter", eventsPerMonth: 50_000, gateways: 3, endpoints: 5, members: 5, stores: 3, payloadRetentionDays: 30, apiSync: false },
  growth: { name: "Growth", eventsPerMonth: 500_000, gateways: 10, endpoints: 20, members: 20, stores: 10, payloadRetentionDays: 90, apiSync: true },
  business: { name: "Business", eventsPerMonth: 5_000_000, gateways: 50, endpoints: 100, members: 100, stores: 50, payloadRetentionDays: 365, apiSync: true },
};

export const PAST_DUE_GRACE_DAYS = 7;

export interface SubscriptionState {
  plan: string;
  status: "ACTIVE" | "PAST_DUE" | "CANCELED";
  currentPeriodEnd: Date | null;
  pastDueSince: Date | null;
}

const isPlanId = (value: string): value is PlanId => (PLAN_IDS as readonly string[]).includes(value);

/** The plan whose limits apply now. Unpaid subscriptions fall back to Free after a grace period. */
export function effectivePlan(subscription: SubscriptionState | null, now = new Date()): PlanId {
  if (!subscription || !isPlanId(subscription.plan)) return "free";
  if (subscription.status === "ACTIVE") return subscription.plan;
  if (subscription.status === "PAST_DUE") {
    const since = subscription.pastDueSince ?? now;
    return now.getTime() - since.getTime() < PAST_DUE_GRACE_DAYS * 86_400_000 ? subscription.plan : "free";
  }
  return subscription.currentPeriodEnd && subscription.currentPeriodEnd > now ? subscription.plan : "free";
}

export const usagePeriod = (date = new Date()) => date.toISOString().slice(0, 7);
