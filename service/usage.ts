import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

// Native port of `cmduse -1 --json`: same Command Code API endpoints, same
// payload shape, no child process. The API key comes from the Command Code
// login file (route B) because the OpenChamber host does not forward custom
// environment variables to guest services.
const API_BASE = 'https://api.commandcode.ai';
const REQUEST_TIMEOUT_MS = 15_000;
const DEFAULT_AUTH_FILE = '.commandcode/auth.json';
// The Current meter: rolling spend over this window, as a share of the monthly grant.
const CURRENT_WINDOW_HOURS = 12;
// The OpenCode Command Code plugin reads COMMAND_CODE_API_KEY and cmduse read
// CMD_API_KEY; accept every spelling, then fall back to on-disk logins.
const API_KEY_ENV_VARS = ['COMMAND_CODE_API_KEY', 'COMMANDCODE_API_KEY', 'CMD_API_KEY'] as const;
const OPENCODE_AUTH_FILE = '.local/share/opencode/auth.json';
const OPENCODE_PROVIDER_IDS = ['commandcode', 'command-code'] as const;

export type UsagePayload = Record<string, unknown>;

export type UsageFailureKind = 'auth' | 'api' | 'parse';

export class UsageError extends Error {
  readonly kind: UsageFailureKind;

  constructor(kind: UsageFailureKind, message: string) {
    super(message);
    this.name = 'UsageError';
    this.kind = kind;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => (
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

const planName = (planId: string): string => {
  const id = planId.toLowerCase();
  for (const rule of PLAN_RULES) {
    if (rule.needles.every((needle) => id.includes(needle))) return rule.name;
  }
  return DEFAULT_PLAN_NAME;
};

const asNumber = (value: unknown): number | null => (
  typeof value === 'number' && Number.isFinite(value) ? value : null
);

const asString = (value: unknown): string | null => (typeof value === 'string' ? value : null);

const isoToMs = (value: unknown): number | null => {
  const text = asString(value);
  if (!text) return null;
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : null;
};

type ApiWindow = { used: number; cap: number; exceeded: boolean; resetAt: number | null };

/**
 * Size of the current monthly grant in USD.
 *
 * `credits.monthlyCredits` is what is *left*, not the grant, so the total has to
 * come from the response itself: `monthlyCreditsGranted` when the API reports it,
 * otherwise the period's monthly-pool spend plus the remaining balance. Returns
 * null when the two halves are not both present, so the panel can say
 * "unavailable" instead of inventing a denominator.
 */
const monthlyGrant = (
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

const parseWindow = (value: unknown): ApiWindow | null => {
  if (!isRecord(value)) return null;
  const used = asNumber(value.used);
  const cap = asNumber(value.cap);
  if (used === null || cap === null) return null;
  return { used, cap, exceeded: value.exceeded === true, resetAt: asNumber(value.resetAt) };
};

// Env overrides only work when the value reaches the service process; the
// OpenChamber host does not forward custom vars, so on-disk logins matter most.
const readKeyFromEnv = (env: NodeJS.ProcessEnv): string | null => {
  for (const name of API_KEY_ENV_VARS) {
    const value = env[name]?.trim();
    if (value) return value;
  }
  return null;
};

const readJsonFile = async (path: string): Promise<{ found: boolean; value: unknown }> => {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch {
    return { found: false, value: null };
  }
  try {
    // A BOM from Windows editors would make JSON.parse throw.
    return { found: true, value: JSON.parse(text.replace(/^\uFEFF/, '')) };
  } catch {
    throw new UsageError('auth', 'Command Code auth file is invalid');
  }
};

/** `~/.commandcode/auth.json` (written by `cmd login`). */
const readLoginFile = async (authFile: string): Promise<string | null> => {
  const { value } = await readJsonFile(authFile);
  const key = isRecord(value) ? asString(value.apiKey)?.trim() : '';
  return key || null;
};

/** OpenCode's provider store, where the browser-OAuth plugin saves its key. */
const readOpencodeStore = async (storeFile: string): Promise<string | null> => {
  const { value } = await readJsonFile(storeFile);
  if (!isRecord(value)) return null;
  for (const id of OPENCODE_PROVIDER_IDS) {
    const entry = value[id];
    if (!isRecord(entry)) continue;
    const key = (asString(entry.access) ?? asString(entry.key) ?? '').trim();
    if (key) return key;
  }
  return null;
};

const opencodeAuthPath = (env: NodeJS.ProcessEnv): string => {
  const xdg = env.XDG_DATA_HOME?.trim();
  return xdg ? join(xdg, 'opencode', 'auth.json') : join(homedir(), OPENCODE_AUTH_FILE);
};

const readApiKey = async (
  env: NodeJS.ProcessEnv,
  authFile: string,
  opencodeAuthFile: string,
): Promise<string> => {
  const fromEnv = readKeyFromEnv(env);
  if (fromEnv) return fromEnv;

  const fromLogin = await readLoginFile(authFile);
  if (fromLogin) return fromLogin;

  const fromOpencode = await readOpencodeStore(opencodeAuthFile);
  if (fromOpencode) return fromOpencode;

  throw new UsageError('auth', 'Command Code login not found; run cmd login');
};

type Fetched = { ok: true; body: unknown } | { ok: false; auth: boolean };

type FetchLike = typeof fetch;

const getJson = async (doFetch: FetchLike, path: string, key: string): Promise<Fetched> => {
  let response: Response;
  try {
    response = await doFetch(`${API_BASE}${path}`, {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    return { ok: false, auth: false };
  }

  if (response.status === 401 || response.status === 403) return { ok: false, auth: true };
  if (!response.ok) return { ok: false, auth: false };

  try {
    return { ok: true, body: await response.json() };
  } catch {
    return { ok: false, auth: false };
  }
};

const emptyPayload = (error: string | null): UsagePayload => ({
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

export type RunUsageOptions = {
  env?: NodeJS.ProcessEnv;
  fetchImpl?: FetchLike;
  /** Absolute path to the Command Code login file; defaults to ~/.commandcode/auth.json. */
  authFile?: string;
  /** Absolute path to OpenCode's provider auth store; defaults to the XDG data dir. */
  opencodeAuthFile?: string;
};

/**
 * Fetch plan, credits and usage from the Command Code API and return a payload
 * with the same shape as `cmduse -1 --json`. A missing/invalid login or a failed
 * request comes back as the payload's `error` string, never as a thrown error,
 * so the panel keeps its authentication flow.
 */
export const runUsage = async (options: RunUsageOptions = {}): Promise<UsagePayload> => {
  const env = options.env ?? process.env;
  const doFetch = options.fetchImpl ?? fetch;
  const authFile = options.authFile ?? join(homedir(), DEFAULT_AUTH_FILE);
  const opencodeAuthFile = options.opencodeAuthFile ?? opencodeAuthPath(env);

  let key: string;
  try {
    key = await readApiKey(env, authFile, opencodeAuthFile);
  } catch (error) {
    return emptyPayload(error instanceof UsageError ? error.message : 'Command Code authentication unavailable');
  }

  const currentSince = new Date(Date.now() - CURRENT_WINDOW_HOURS * 3_600_000).toISOString();
  const [subResult, creditsResult, summaryResult, currentResult] = await Promise.all([
    getJson(doFetch, '/alpha/billing/subscriptions', key),
    getJson(doFetch, '/alpha/billing/credits', key),
    getJson(doFetch, '/alpha/usage/summary', key),
    // Same endpoint, narrowed by the API's own since filter: no client-side
    // history is kept, so the window survives restarts and refresh timing.
    getJson(doFetch, `/alpha/usage/summary?since=${encodeURIComponent(currentSince)}`, key),
  ]);

  const results = [subResult, creditsResult, summaryResult];
  const authFailed = results.some((result) => !result.ok && result.auth);
  const failed = results.some((result) => !result.ok);
  const error = authFailed
    ? 'Command Code authentication unavailable; run cmd login'
    : failed
      ? 'Command Code usage request failed'
      : null;

  let planId = 'free';
  let status = 'none';
  let periodStart: string | null = null;
  let periodEnd: string | null = null;
  if (subResult.ok && isRecord(subResult.body) && isRecord(subResult.body.data)) {
    const data = subResult.body.data;
    planId = asString(data.planId) ?? planId;
    status = asString(data.status) ?? status;
    periodStart = asString(data.currentPeriodStart);
    periodEnd = asString(data.currentPeriodEnd);
  }

  const credits = creditsResult.ok && isRecord(creditsResult.body) && isRecord(creditsResult.body.credits)
    ? creditsResult.body.credits
    : null;
  const limits = creditsResult.ok && isRecord(creditsResult.body) && isRecord(creditsResult.body.windowLimits)
    ? creditsResult.body.windowLimits
    : null;
  const summary = summaryResult.ok && isRecord(summaryResult.body) ? summaryResult.body : null;
  // Soft: a failure here costs the Current meter, not the whole panel.
  const current = currentResult.ok && isRecord(currentResult.body) ? currentResult.body : null;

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
