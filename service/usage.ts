import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  API_PATHS,
  buildPayload,
  CURRENT_WINDOW_HOURS,
  emptyPayload,
  windowSince,
  isRecord,
  asString,
  type UsagePayload,
} from '../shared/usage-payload.ts';

// Native port of `cmduse -1 --json`: same Command Code API endpoints, same
// payload shape, no child process. This path is the fallback for the panel's
// integration call: it reads the local logins, so it needs no setup but no
// variable of the host reaches it either (see the env allowlist in the host).
const API_BASE = 'https://api.commandcode.ai';
const REQUEST_TIMEOUT_MS = 15_000;
const DEFAULT_AUTH_FILE = '.commandcode/auth.json';
// The OpenCode Command Code plugin reads COMMAND_CODE_API_KEY and cmduse read
// CMD_API_KEY; accept every spelling, then fall back to on-disk logins.
const API_KEY_ENV_VARS = ['COMMAND_CODE_API_KEY', 'COMMANDCODE_API_KEY', 'CMD_API_KEY'] as const;
const OPENCODE_AUTH_FILE = '.local/share/opencode/auth.json';
const OPENCODE_PROVIDER_IDS = ['commandcode', 'command-code'] as const;

export type { UsagePayload };

export type UsageFailureKind = 'auth' | 'api' | 'parse';

export class UsageError extends Error {
  readonly kind: UsageFailureKind;

  constructor(kind: UsageFailureKind, message: string) {
    super(message);
    this.name = 'UsageError';
    this.kind = kind;
  }
}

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
    throw new UsageError('auth', 'The Command Code credentials file cannot be read.');
  }
};

/** `~/.commandcode/auth.json`, written when you sign in to Command Code here. */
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

  throw new UsageError('auth', 'Command Code credentials not found. Add your API key in Settings → Integrations → Command Code.');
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

export type RunUsageOptions = {
  env?: NodeJS.ProcessEnv;
  fetchImpl?: FetchLike;
  /** Absolute path to the Command Code login file; defaults to ~/.commandcode/auth.json. */
  authFile?: string;
  /** Absolute path to OpenCode's provider auth store; defaults to the XDG data dir. */
  opencodeAuthFile?: string;
  /** Rolling-window size for the Current meter, clamped to 1-24 hours. */
  windowHours?: number;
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

  const currentSince = windowSince(options.windowHours ?? CURRENT_WINDOW_HOURS);
  const [subResult, creditsResult, summaryResult, currentResult] = await Promise.all([
    getJson(doFetch, API_PATHS.subscriptions, key),
    getJson(doFetch, API_PATHS.credits, key),
    getJson(doFetch, API_PATHS.summary, key),
    // Same endpoint, narrowed by the API's own since filter: no client-side
    // history is kept, so the window survives restarts and refresh timing.
    getJson(doFetch, `${API_PATHS.summary}?since=${encodeURIComponent(currentSince)}`, key),
  ]);

  const results = [subResult, creditsResult, summaryResult];
  const authFailed = results.some((result) => !result.ok && result.auth);
  const failed = results.some((result) => !result.ok);
  const error = authFailed
    ? 'Command Code rejected the API key. Check it in Settings → Integrations → Command Code.'
    : failed
      ? 'Command Code usage request failed'
      : null;

  return buildPayload(
    {
      subscription: subResult.ok ? subResult.body : null,
      creditsBody: creditsResult.ok ? creditsResult.body : null,
      summaryBody: summaryResult.ok ? summaryResult.body : null,
      // Soft: a failure here costs the Current meter, not the whole panel.
      currentBody: currentResult.ok ? currentResult.body : null,
    },
    error,
  );
};
