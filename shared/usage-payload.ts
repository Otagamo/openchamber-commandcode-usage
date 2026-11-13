// Pure payload derivation, shared by the panel (fetches through the host's
// integration) and the service (fetches the API directly). No node imports:
// the panel bundle inlines this file.

export type UsagePayload = Record<string, unknown>;

/**
 * API paths. The leading slash is required: the host's `isGuestRequestPath`
 * rejects a path that does not start with one, so `host.request` would fail
 * before it ever reached the network.
 */
export const API_PATHS = {
  subscriptions: '/alpha/billing/subscriptions',
  credits: '/alpha/billing/credits',
  summary: '/alpha/usage/summary',
} as const;

/** The Current meter: rolling spend over this window, as a share of the monthly grant. */
export const CURRENT_WINDOW_HOURS = 12;

/** The summary endpoint takes any `since` timestamp, so the window is purely a choice. */
export const MIN_CURRENT_WINDOW_HOURS = 1;
export const MAX_CURRENT_WINDOW_HOURS = 24;

export const normalizeWindowHours = (value: unknown): number => {
  const hours = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(hours)) return CURRENT_WINDOW_HOURS;
  return Math.min(MAX_CURRENT_WINDOW_HOURS, Math.max(MIN_CURRENT_WINDOW_HOURS, Math.round(hours)));
};

export const windowSince = (hours: number, now = Date.now()): string => (
  new Date(now - normalizeWindowHours(hours) * 3_600_000).toISOString()
);

export const isRecord = (value: unknown): value is Record<string, unknown> => (
  typeof value === 'object' && value !== null && !Array.isArray(value)
);

// Display-name rules only. Every money cap comes from the API: the monthly grant
// is not fixed per plan (it varies with the plan tier, proration and the model
// pool an account draws from), so assuming one number per plan misreports usage.
const PLAN_RULES: ReadonlyArray<{ needles: readonly string[]; name: string }> = [
  { needles: ['enterprise'], name: 'Enterprise' },
  { needles: ['provider'], name: 'Provider' },
  { needles: ['team'], name: 'Team Pro' },
  { needles: ['ultra'], name: 'Ultra' },
  { needles: ['max', '20'], name: 'Max 20x' },
  { needles: ['max'], name: 'Max 10x' },
  { needles: ['goat'], name: 'GOAT' },
  { needles: ['pro'], name: 'Pro' },
  { needles: ['go'], name: 'Go' },
];

const DEFAULT_PLAN_NAME = 'Free';

export const planName = (planId: string): string => {
  const id = planId.toLowerCase();
  for (const rule of PLAN_RULES) {
    if (rule.needles.every((needle) => id.includes(needle))) return rule.name;
  }
  return DEFAULT_PLAN_NAME;
};

export const asNumber = (value: unknown): number | null => (
  typeof value === 'number' && Number.isFinite(value) ? value : null
);

export const asString = (value: unknown): string | null => (typeof value === 'string' ? value : null);

export const isoToMs = (value: unknown): number | null => {
  const text = asString(value);
  if (!text) return null;
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : null;
};

export type ApiWindow = { used: number; cap: number; exceeded: boolean; resetAt: number | null };

export const parseWindow = (value: unknown): ApiWindow | null => {
  if (!isRecord(value)) return null;
  const used = asNumber(value.used);
  const cap = asNumber(value.cap);
  if (used === null || cap === null) return null;
  return { used, cap, exceeded: value.exceeded === true, resetAt: asNumber(value.resetAt) };
};

/**
 * Size of the current monthly grant in USD.
 *
 * `credits.monthlyCredits` is what is *left*, not the grant, so the total has to
 * come from the response itself: `monthlyCreditsGranted` when the API reports it,
 * otherwise the period's monthly-pool spend plus the remaining balance. Returns
 * null when the two halves are not both present, so the panel can say
 * "unavailable" instead of inventing a denominator.
 */
export const monthlyGrant = (
  credits: Record<string, unknown> | null,
  summary: Record<string, unknown> | null,
): number | null => {
  const granted = credits ? asNumber(credits.monthlyCreditsGranted) : null;
  if (granted !== null && granted > 0) return granted;

  const remaining = credits ? asNumber(credits.monthlyCredits) : null;
  // totalMonthlyCredits excludes top-ups; totalCost is the fallback when the
  // response predates the split, and may include spend from purchased credits.
  const spent = summary
    ? asNumber(summary.totalMonthlyCredits) ?? asNumber(summary.totalCost)
    : null;
  if (remaining === null || spent === null) return null;
  return remaining + spent;
};

export const emptyPayload = (error: string | null): UsagePayload => ({
  plan: DEFAULT_PLAN_NAME,
  status: '—',
  periodEnd: null,
  periodStartAt: null,
  periodEndAt: null,
  monthlyCredits: 0,
  monthlyCap: null,
  purchasedCredits: 0,
  freeCredits: 0,
  fiveHour: null,
  weekly: null,
  currentCost: null,
  summary: { requests: null, cost: null, tokensIn: null, tokensOut: null, successRate: null },
  error,
});

export type PayloadInput = {
  /** `/alpha/billing/subscriptions` body, or null when the call failed. */
  subscription: unknown;
  /** `/alpha/billing/credits` body. */
  creditsBody: unknown;
  /** Billing-period `/alpha/usage/summary` body. */
  summaryBody: unknown;
  /** The same summary narrowed to `CURRENT_WINDOW_HOURS`; null when unavailable. */
  currentBody: unknown;
};

/** Map the four Command Code responses into the payload the panel renders. */
export const buildPayload = (
  { subscription, creditsBody, summaryBody, currentBody }: PayloadInput,
  error: string | null,
): UsagePayload => {
  let planId = 'free';
  let status = 'none';
  let periodStart: string | null = null;
  let periodEnd: string | null = null;
  if (isRecord(subscription) && isRecord(subscription.data)) {
    const data = subscription.data;
    planId = asString(data.planId) ?? planId;
    status = asString(data.status) ?? status;
    periodStart = asString(data.currentPeriodStart);
    periodEnd = asString(data.currentPeriodEnd);
  }

  const credits = isRecord(creditsBody) && isRecord(creditsBody.credits) ? creditsBody.credits : null;
  const limits = isRecord(creditsBody) && isRecord(creditsBody.windowLimits) ? creditsBody.windowLimits : null;
  const summary = isRecord(summaryBody) ? summaryBody : null;
  const current = isRecord(currentBody) ? currentBody : null;

  return {
    plan: planName(planId),
    status,
    periodEnd: periodEnd ? periodEnd.slice(0, 10) : null,
    periodStartAt: isoToMs(periodStart),
    periodEndAt: isoToMs(periodEnd),
    monthlyCredits: credits ? asNumber(credits.monthlyCredits) ?? 0 : 0,
    monthlyCap: monthlyGrant(credits, summary),
    purchasedCredits: credits ? asNumber(credits.purchasedCredits) ?? 0 : 0,
    freeCredits: credits ? asNumber(credits.freeCredits) ?? 0 : 0,
    fiveHour: limits ? parseWindow(limits.fiveHour) : null,
    weekly: limits ? parseWindow(limits.weekly) : null,
    currentCost: current ? asNumber(current.totalMonthlyCredits) ?? asNumber(current.totalCost) : null,
    summary: {
      requests: summary ? asNumber(summary.totalCount) : null,
      cost: summary ? asNumber(summary.totalCost) : null,
      tokensIn: summary ? asNumber(summary.totalTokensIn) : null,
      tokensOut: summary ? asNumber(summary.totalTokensOut) : null,
      successRate: summary ? asNumber(summary.successRate) : null,
    },
    error,
  };
};
