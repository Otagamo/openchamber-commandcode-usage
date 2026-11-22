// service/main.ts
import http from "node:http";

// service/usage.ts
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

// shared/usage-payload.ts
var API_PATHS = {
  subscriptions: "/alpha/billing/subscriptions",
  credits: "/alpha/billing/credits",
  summary: "/alpha/usage/summary"
};
var CURRENT_WINDOW_HOURS = 12;
var MIN_CURRENT_WINDOW_HOURS = 1;
var MAX_CURRENT_WINDOW_HOURS = 24;
var normalizeWindowHours = (value) => {
  const hours = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(hours))
    return CURRENT_WINDOW_HOURS;
  return Math.min(MAX_CURRENT_WINDOW_HOURS, Math.max(MIN_CURRENT_WINDOW_HOURS, Math.round(hours)));
};
var windowSince = (hours, now = Date.now()) => new Date(now - normalizeWindowHours(hours) * 3600000).toISOString();
var isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
var PLAN_RULES = [
  { needles: ["enterprise"], name: "Enterprise" },
  { needles: ["provider"], name: "Provider" },
  { needles: ["team"], name: "Team Pro" },
  { needles: ["ultra"], name: "Ultra" },
  { needles: ["max", "20"], name: "Max 20x" },
  { needles: ["max"], name: "Max 10x" },
  { needles: ["goat"], name: "GOAT" },
  { needles: ["pro"], name: "Pro" },
  { needles: ["go"], name: "Go" }
];
var DEFAULT_PLAN_NAME = "Free";
var planName = (planId) => {
  const id = planId.toLowerCase();
  for (const rule of PLAN_RULES) {
    if (rule.needles.every((needle) => id.includes(needle)))
      return rule.name;
  }
  return DEFAULT_PLAN_NAME;
};
var asNumber = (value) => typeof value === "number" && Number.isFinite(value) ? value : null;
var asString = (value) => typeof value === "string" ? value : null;
var isoToMs = (value) => {
  const text = asString(value);
  if (!text)
    return null;
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : null;
};
var parseWindow = (value) => {
  if (!isRecord(value))
    return null;
  const used = asNumber(value.used);
  const cap = asNumber(value.cap);
  if (used === null || cap === null)
    return null;
  return { used, cap, exceeded: value.exceeded === true, resetAt: asNumber(value.resetAt) };
};
var monthlyGrant = (credits, summary) => {
  const granted = credits ? asNumber(credits.monthlyCreditsGranted) : null;
  if (granted !== null && granted > 0)
    return granted;
  const remaining = credits ? asNumber(credits.monthlyCredits) : null;
  const spent = summary ? asNumber(summary.totalMonthlyCredits) ?? asNumber(summary.totalCost) : null;
  if (remaining === null || spent === null)
    return null;
  return remaining + spent;
};
var emptyPayload = (error) => ({
  plan: DEFAULT_PLAN_NAME,
  status: "—",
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
  error
});
var buildPayload = ({ subscription, creditsBody, summaryBody, currentBody }, error) => {
  let planId = "free";
  let status = "none";
  let periodStart = null;
  let periodEnd = null;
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
      successRate: summary ? asNumber(summary.successRate) : null
    },
    error
  };
};

// service/usage.ts
var API_BASE = "https://api.commandcode.ai";
var REQUEST_TIMEOUT_MS = 15000;
var DEFAULT_AUTH_FILE = ".commandcode/auth.json";
var API_KEY_ENV_VARS = ["COMMAND_CODE_API_KEY", "COMMANDCODE_API_KEY", "CMD_API_KEY"];
var OPENCODE_AUTH_FILE = ".local/share/opencode/auth.json";
var OPENCODE_PROVIDER_IDS = ["commandcode", "command-code"];

class UsageError extends Error {
  kind;
  constructor(kind, message) {
    super(message);
    this.name = "UsageError";
    this.kind = kind;
  }
}
var readKeyFromEnv = (env) => {
  for (const name of API_KEY_ENV_VARS) {
    const value = env[name]?.trim();
    if (value)
      return value;
  }
  return null;
};
var readJsonFile = async (path) => {
  let text;
  try {
    text = await readFile(path, "utf8");
  } catch {
    return { found: false, value: null };
  }
  try {
    return { found: true, value: JSON.parse(text.replace(/^\uFEFF/, "")) };
  } catch {
    throw new UsageError("auth", "The Command Code credentials file cannot be read.");
  }
};
var readLoginFile = async (authFile) => {
  const { value } = await readJsonFile(authFile);
  const key = isRecord(value) ? asString(value.apiKey)?.trim() : "";
  return key || null;
};
var readOpencodeStore = async (storeFile) => {
  const { value } = await readJsonFile(storeFile);
  if (!isRecord(value))
    return null;
  for (const id of OPENCODE_PROVIDER_IDS) {
    const entry = value[id];
    if (!isRecord(entry))
      continue;
    const key = (asString(entry.access) ?? asString(entry.key) ?? "").trim();
    if (key)
      return key;
  }
  return null;
};
var opencodeAuthPath = (env) => {
  const xdg = env.XDG_DATA_HOME?.trim();
  return xdg ? join(xdg, "opencode", "auth.json") : join(homedir(), OPENCODE_AUTH_FILE);
};
var readApiKey = async (env, authFile, opencodeAuthFile) => {
  const fromEnv = readKeyFromEnv(env);
  if (fromEnv)
    return fromEnv;
  const fromLogin = await readLoginFile(authFile);
  if (fromLogin)
    return fromLogin;
  const fromOpencode = await readOpencodeStore(opencodeAuthFile);
  if (fromOpencode)
    return fromOpencode;
  throw new UsageError("auth", "Command Code credentials not found. Add your API key in Settings → Integrations → Command Code.");
};
var getJson = async (doFetch, path, key) => {
  let response;
  try {
    response = await doFetch(`${API_BASE}${path}`, {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
  } catch {
    return { ok: false, auth: false };
  }
  if (response.status === 401 || response.status === 403)
    return { ok: false, auth: true };
  if (!response.ok)
    return { ok: false, auth: false };
  try {
    return { ok: true, body: await response.json() };
  } catch {
    return { ok: false, auth: false };
  }
};
var runUsage = async (options = {}) => {
  const env = options.env ?? process.env;
  const doFetch = options.fetchImpl ?? fetch;
  const authFile = options.authFile ?? join(homedir(), DEFAULT_AUTH_FILE);
  const opencodeAuthFile = options.opencodeAuthFile ?? opencodeAuthPath(env);
  let key;
  try {
    key = await readApiKey(env, authFile, opencodeAuthFile);
  } catch (error2) {
    return emptyPayload(error2 instanceof UsageError ? error2.message : "Command Code authentication unavailable");
  }
  const currentSince = windowSince(options.windowHours ?? CURRENT_WINDOW_HOURS);
  const [subResult, creditsResult, summaryResult, currentResult] = await Promise.all([
    getJson(doFetch, API_PATHS.subscriptions, key),
    getJson(doFetch, API_PATHS.credits, key),
    getJson(doFetch, API_PATHS.summary, key),
    getJson(doFetch, `${API_PATHS.summary}?since=${encodeURIComponent(currentSince)}`, key)
  ]);
  const results = [subResult, creditsResult, summaryResult];
  const authFailed = results.some((result) => !result.ok && result.auth);
  const failed = results.some((result) => !result.ok);
  const error = authFailed ? "Command Code rejected the API key. Check it in Settings → Integrations → Command Code." : failed ? "Command Code usage request failed" : null;
  return buildPayload({
    subscription: subResult.ok ? subResult.body : null,
    creditsBody: creditsResult.ok ? creditsResult.body : null,
    summaryBody: summaryResult.ok ? summaryResult.body : null,
    currentBody: currentResult.ok ? currentResult.body : null
  }, error);
};

// shared/status-view.ts
var toneOf = (usedPct) => {
  if (usedPct >= 100)
    return "error";
  if (usedPct >= 80)
    return "warning";
  return "success";
};
var percent = (used, cap) => {
  if (!Number.isFinite(used) || !Number.isFinite(cap) || cap <= 0)
    return 0;
  return Math.min(100, Math.max(0, Math.round(used / cap * 100)));
};
var money = (value) => `$${Math.abs(value) >= 100 ? value.toFixed(0) : value.toFixed(2)}`;
var resetText = (resetAt, now) => {
  if (resetAt === null || !Number.isFinite(resetAt))
    return "Reset time unknown";
  const left = resetAt - now;
  const at = new Date(resetAt).toLocaleString();
  if (left <= 0)
    return `Resets due · ${at}`;
  const minutes = Math.floor(left / 60000);
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor(minutes % 1440 / 60);
  const rest = minutes % 60;
  const span = days > 0 ? `${days}d ${hours}h` : hours > 0 ? `${hours}h ${rest}m` : `${rest}m`;
  return `Resets in ${span} · ${at}`;
};
var meterRow = (id, label, used, cap, tooltip) => {
  const usedPct = percent(used, cap);
  return {
    kind: "line",
    id,
    label,
    content: { kind: "bar", value: usedPct, tone: toneOf(usedPct) },
    value: `${usedPct}%`,
    valueTone: toneOf(usedPct),
    tooltip
  };
};
var buildStatusView = (payload, windowHours, now = Date.now()) => {
  const error = typeof payload.error === "string" ? payload.error : null;
  if (error !== null)
    return { rows: [{ kind: "note", id: "error", text: error, tone: "warning" }] };
  const rows = [];
  const cap = asNumber(payload.monthlyCap);
  const currentCost = asNumber(payload.currentCost);
  if (cap !== null && currentCost !== null) {
    rows.push(meterRow("current", windowHours === 1 ? "Current usage (1 hour)" : `Current usage (${windowHours} hours)`, currentCost, cap, `${money(currentCost)} of the ${money(cap)} monthly grant`));
  } else {
    rows.push({ kind: "line", id: "current", label: `Current usage (${windowHours} hours)`, value: "—" });
  }
  const remaining = asNumber(payload.monthlyCredits);
  if (cap !== null) {
    const used = Math.max(0, cap - (remaining ?? 0));
    rows.push(meterRow("monthly", "Monthly", used, cap, `${money(used)} of ${money(cap)} used`));
  } else {
    rows.push({ kind: "line", id: "monthly", label: "Monthly", value: "—", tooltip: "The API reported no grant" });
  }
  const window = (id, rowId, label) => {
    const value = payload[id];
    if (!isRecord(value)) {
      rows.push({ kind: "line", id: rowId, label, value: "—" });
      return;
    }
    const used = asNumber(value.used) ?? 0;
    const limit = asNumber(value.cap) ?? 0;
    const resetAt = asNumber(value.resetAt);
    rows.push({
      ...meterRow(rowId, label, used, limit, resetText(resetAt, now))
    });
  };
  window("fiveHour", "five-hour", "5-hour");
  window("weekly", "weekly", "Weekly");
  const periodEnd = typeof payload.periodEnd === "string" ? payload.periodEnd : null;
  if (periodEnd !== null) {
    rows.push({ kind: "note", id: "period", text: `Period ends ${periodEnd}`, tone: "muted" });
  }
  if (rows.length === 0) {
    rows.push({ kind: "note", id: "empty", text: "No usage was reported.", tone: "muted" });
  }
  return { rows };
};

// service/main.ts
var port = Number(process.env.OPENCHAMBER_SERVICE_PORT);
var token = process.env.OPENCHAMBER_SERVICE_TOKEN ?? "";
if (!Number.isInteger(port) || port < 1 || port > 65535 || !token) {
  process.stderr.write(`OPENCHAMBER_SERVICE_PORT and OPENCHAMBER_SERVICE_TOKEN are required
`);
  process.exit(1);
}
var json = (res, status, body) => {
  res.writeHead(status, {
    "Cache-Control": "no-store",
    "Content-Type": "application/json; charset=utf-8"
  });
  res.end(JSON.stringify(body));
};
var safeUsageFailure = (error) => {
  if (error instanceof UsageError) {
    return {
      status: error.kind === "auth" ? 503 : 502,
      body: { error: error.message }
    };
  }
  return { status: 502, body: { error: "Command Code usage failed" } };
};
var server = http.createServer((req, res) => {
  if (req.headers.authorization !== `Bearer ${token}`) {
    json(res, 401, { error: "unauthorized" });
    return;
  }
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  if (req.method === "GET" && url.pathname === "/health") {
    json(res, 200, { ok: true });
    return;
  }
  if (req.method === "GET" && url.pathname === "/status") {
    const hours = Number(url.searchParams.get("hours") ?? "");
    const windowHours = Number.isFinite(hours) && hours > 0 ? hours : undefined;
    runUsage({ windowHours }).then((payload) => json(res, 200, buildStatusView(payload, windowHours ?? 12)), (error) => json(res, 200, buildStatusView({ error: error instanceof UsageError ? error.message : "Command Code usage failed" }, windowHours ?? 12)));
    return;
  }
  if (req.method === "GET" && url.pathname === "/usage") {
    const hours = url.searchParams.get("hours");
    const windowHours = hours === null || hours.trim() === "" ? undefined : Number(hours);
    runUsage({ windowHours }).then((payload) => json(res, 200, payload), (error) => {
      const failure = safeUsageFailure(error);
      json(res, failure.status, failure.body);
    });
    return;
  }
  json(res, 404, { error: "not-found" });
});
server.on("error", () => process.exit(1));
server.listen(port, "127.0.0.1");
