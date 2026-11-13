import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { runUsage, UsageError } from '../service/usage.ts';
import {
  API_PATHS,
  CURRENT_WINDOW_HOURS,
  normalizeWindowHours,
} from '../shared/usage-payload.ts';

const response = (status: number, body: unknown) => ({
  status,
  ok: status >= 200 && status < 300,
  json: async () => body,
});

const fetchStub = (handler: (url: string) => unknown): typeof fetch => (
  (async (input: string | URL | Request) => handler(String(input))) as unknown as typeof fetch
);

const MISSING_LOGIN = '/nonexistent/commandcode/auth.json';
const MISSING_OPENCODE = '/nonexistent/opencode/auth.json';

const apiFetch = fetchStub((url) => {
  if (url.endsWith('/alpha/billing/subscriptions')) {
    return response(200, {
      data: {
        status: 'active',
        planId: 'individual-goat',
        currentPeriodStart: '2026-10-01T00:00:00.000Z',
        currentPeriodEnd: '2026-11-01T00:00:00.000Z',
      },
    });
  }
  if (url.endsWith('/alpha/billing/credits')) {
    return response(200, {
      credits: { monthlyCredits: 12.5, purchasedCredits: 1, freeCredits: 2 },
      windowLimits: {
        fiveHour: { used: 1, cap: 10, exceeded: false, resetAt: 1_900_000_000_000 },
        weekly: null,
      },
    });
  }
  if (url.includes('/alpha/usage/summary')) {
    return response(200, {
      totalCount: 42,
      totalCost: 3.5,
      successRate: 0.99,
      totalTokensIn: 1000,
      totalTokensOut: 2000,
    });
  }
  throw new Error(`unexpected url: ${url}`);
});

let dir = '';

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'cc-usage-'));
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('native Command Code usage', () => {
  test('maps the API responses into the cmduse-compatible payload', async () => {
    const payload = await runUsage({
      env: { COMMANDCODE_API_KEY: 'test-key' },
      fetchImpl: apiFetch,
      authFile: MISSING_LOGIN,
      opencodeAuthFile: MISSING_OPENCODE,
    });

    expect(payload.plan).toBe('GOAT');
    // 12.5 remaining + 3.5 spent this period (no monthlyCreditsGranted in the payload).
    expect(payload.monthlyCap).toBe(16);
    expect(payload.monthlyCredits).toBe(12.5);
    expect(payload.periodEnd).toBe('2026-11-01');
    expect(payload.periodStartAt).toBe(Date.parse('2026-10-01T00:00:00.000Z'));
    expect(payload.fiveHour).toEqual({ used: 1, cap: 10, exceeded: false, resetAt: 1_900_000_000_000 });
    expect(payload.weekly).toBeNull();
    expect(payload.summary).toEqual({
      requests: 42,
      cost: 3.5,
      tokensIn: 1000,
      tokensOut: 2000,
      successRate: 0.99,
    });
    expect(payload.error).toBeNull();
  });

  test('accepts every known env spelling', async () => {
    for (const name of ['COMMAND_CODE_API_KEY', 'CMD_API_KEY']) {
      const payload = await runUsage({
        env: { [name]: 'test-key' },
        fetchImpl: apiFetch,
        authFile: MISSING_LOGIN,
        opencodeAuthFile: MISSING_OPENCODE,
      });
      expect(payload.error).toBeNull();
      expect(payload.plan).toBe('GOAT');
    }
  });

  test('reads the apiKey from the Command Code login file, BOM included', async () => {
    const file = join(dir, 'auth.json');
    await writeFile(file, `\uFEFF${JSON.stringify({ apiKey: 'from-login', userId: 'u1' })}`, 'utf8');

    const payload = await runUsage({
      env: {},
      fetchImpl: apiFetch,
      authFile: file,
      opencodeAuthFile: MISSING_OPENCODE,
    });

    expect(payload.error).toBeNull();
  });

  test("falls back to OpenCode's provider store", async () => {
    const file = join(dir, 'opencode-auth.json');
    await writeFile(
      file,
      JSON.stringify({ commandcode: { type: 'oauth', access: 'oauth-key', refresh: 'browser-oauth' } }),
      'utf8',
    );

    const payload = await runUsage({
      env: {},
      fetchImpl: apiFetch,
      authFile: MISSING_LOGIN,
      opencodeAuthFile: file,
    });

    expect(payload.error).toBeNull();
  });

  test('reports an invalid login file distinctly', async () => {
    const file = join(dir, 'broken.json');
    await writeFile(file, '{ not json', 'utf8');

    const payload = await runUsage({
      env: {},
      authFile: file,
      opencodeAuthFile: MISSING_OPENCODE,
    });

    expect(payload.error).toBe('The Command Code credentials file cannot be read.');
  });

  test('reports a missing login as an auth error without throwing', async () => {
    const payload = await runUsage({
      env: {},
      authFile: MISSING_LOGIN,
      opencodeAuthFile: MISSING_OPENCODE,
    });

    expect(payload.error).toBe('Command Code credentials not found. Add your API key in Settings → Integrations → Command Code.');
    expect(payload.plan).toBe('Free');
    expect(payload.monthlyCap).toBeNull();
  });

  test('reports a 401 as an authentication error', async () => {
    const payload = await runUsage({
      env: { COMMANDCODE_API_KEY: 'bad' },
      fetchImpl: fetchStub(() => response(401, {})),
      opencodeAuthFile: MISSING_OPENCODE,
    });

    expect(payload.error).toBe('Command Code rejected the API key. Check it in Settings → Integrations → Command Code.');
    expect(payload.plan).toBe('Free');
  });

  test('reports a transport failure as a request error', async () => {
    const payload = await runUsage({
      env: { COMMANDCODE_API_KEY: 'test-key' },
      fetchImpl: fetchStub(() => {
        throw new Error('offline');
      }),
      opencodeAuthFile: MISSING_OPENCODE,
    });

    expect(payload.error).toBe('Command Code usage request failed');
  });

  test('exposes a typed UsageError for callers that map failures', () => {
    const error = new UsageError('auth', 'Command Code credentials not found. Add your API key in Settings → Integrations → Command Code.');

    expect(error).toBeInstanceOf(UsageError);
    expect(error.kind).toBe('auth');
  });
});

describe('monthly grant', () => {
  const grantFetch = (credits: unknown, summary: unknown) => fetchStub((url) => {
    if (url.endsWith('/alpha/billing/subscriptions')) {
      return response(200, { data: { status: 'active', planId: 'individual-goat' } });
    }
    if (url.endsWith('/alpha/billing/credits')) return response(200, { credits });
    return response(200, summary);
  });

  const run = (credits: unknown, summary: unknown) => runUsage({
    env: { CMD_API_KEY: 'test-key' },
    fetchImpl: grantFetch(credits, summary),
    authFile: MISSING_LOGIN,
    opencodeAuthFile: MISSING_OPENCODE,
  });

  test('uses monthlyCreditsGranted when the API reports it', async () => {
    const payload = await run({ monthlyCredits: 20, monthlyCreditsGranted: 80 }, { totalMonthlyCredits: 60 });
    expect(payload.monthlyCap).toBe(80);
  });

  test('derives the grant from monthly-pool spend plus the remaining balance', async () => {
    // Live GOAT account: 20.7530 remaining, 50.8730 spent, no monthlyCreditsGranted.
    const payload = await run({ monthlyCredits: 20.7530889939 }, { totalMonthlyCredits: 50.873051867 });
    expect(payload.monthlyCap).toBeCloseTo(71.6261408609, 6);
    // Used (cap - remaining) must equal the period spend, not a plan constant.
    expect((payload.monthlyCap as number) - (payload.monthlyCredits as number)).toBeCloseTo(50.873051867, 6);
  });

  test('reports no grant instead of inventing one', async () => {
    const payload = await run({ monthlyCredits: 10 }, {});
    expect(payload.monthlyCap).toBeNull();
  });
});

describe('current window', () => {
  test('asks for the last 12 hours and reports that spend apart from the period total', async () => {
    const urls: string[] = [];
    const payload = await runUsage({
      env: { CMD_API_KEY: 'test-key' },
      fetchImpl: fetchStub((url) => {
        urls.push(url);
        if (url.endsWith('/alpha/billing/subscriptions')) {
          return response(200, { data: { status: 'active', planId: 'individual-goat' } });
        }
        if (url.endsWith('/alpha/billing/credits')) {
          return response(200, { credits: { monthlyCredits: 10 } });
        }
        if (url.includes('since=')) return response(200, { totalMonthlyCredits: 4.15 });
        return response(200, { totalMonthlyCredits: 50 });
      }),
      authFile: MISSING_LOGIN,
      opencodeAuthFile: MISSING_OPENCODE,
    });

    const since = urls.find((url) => url.includes('since='));
    expect(since).toBeDefined();
    const at = new Date(new URL(since as string).searchParams.get('since') as string).getTime();
    const hours = (Date.now() - at) / 3_600_000;
    expect(hours).toBeGreaterThan(11.9);
    expect(hours).toBeLessThan(12.1);

    expect(payload.currentCost).toBe(4.15);
    // The grant keeps using the billing-period spend, not the rolling window.
    expect(payload.monthlyCap).toBe(60);
  });

  test('follows the requested window size', async () => {
    const urls: string[] = [];
    await runUsage({
      env: { CMD_API_KEY: 'test-key' },
      windowHours: 3,
      fetchImpl: fetchStub((url) => {
        urls.push(url);
        if (url.endsWith('/alpha/billing/subscriptions')) {
          return response(200, { data: { status: 'active', planId: 'individual-goat' } });
        }
        if (url.endsWith('/alpha/billing/credits')) return response(200, { credits: {} });
        return response(200, { totalMonthlyCredits: 1 });
      }),
      authFile: MISSING_LOGIN,
      opencodeAuthFile: MISSING_OPENCODE,
    });

    const since = urls.find((url) => url.includes('since=')) as string;
    const at = new Date(new URL(since).searchParams.get('since') as string).getTime();
    const hours = (Date.now() - at) / 3_600_000;
    expect(hours).toBeGreaterThan(2.9);
    expect(hours).toBeLessThan(3.1);
  });

  test('clamps the window to 1–24 hours and defaults when unset', () => {
    expect(normalizeWindowHours(0)).toBe(1);
    expect(normalizeWindowHours(48)).toBe(24);
    expect(normalizeWindowHours(7.7)).toBe(8);
    expect(normalizeWindowHours('abc')).toBe(CURRENT_WINDOW_HOURS);
    expect(normalizeWindowHours(undefined)).toBe(CURRENT_WINDOW_HOURS);
  });

  test('leaves the window empty when that request fails', async () => {
    const payload = await runUsage({
      env: { CMD_API_KEY: 'test-key' },
      fetchImpl: fetchStub((url) => {
        if (url.includes('since=')) throw new Error('offline');
        if (url.endsWith('/alpha/billing/subscriptions')) {
          return response(200, { data: { status: 'active', planId: 'individual-goat' } });
        }
        if (url.endsWith('/alpha/billing/credits')) return response(200, { credits: { monthlyCredits: 10 } });
        return response(200, { totalMonthlyCredits: 50 });
      }),
      authFile: MISSING_LOGIN,
      opencodeAuthFile: MISSING_OPENCODE,
    });

    expect(payload.currentCost).toBeNull();
    expect(payload.monthlyCap).toBe(60);
    expect(payload.error).toBeNull();
  });
});

describe('api paths', () => {
  test('satisfy the host guest-request rules and stay on the integration origin', () => {
    for (const path of Object.values(API_PATHS)) {
      // The host's isGuestRequestPath rejects a path that does not start with
      // '/', so a relative path never reaches the network.
      expect(path.startsWith('/')).toBe(true);
      expect(path.includes('\\')).toBe(false);
      expect(path.includes('://')).toBe(false);
      expect(path.split('/').some((segment) => segment === '.' || segment === '..')).toBe(false);
      expect(new URL(path, 'https://api.commandcode.ai/').origin).toBe('https://api.commandcode.ai');
    }
  });
});
