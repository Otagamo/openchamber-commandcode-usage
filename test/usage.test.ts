import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { runUsage, UsageError } from '../service/usage.ts';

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
  if (url.endsWith('/alpha/usage/summary')) {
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
    expect(payload.monthlyCap).toBe(70);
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

    expect(payload.error).toBe('Command Code auth file is invalid');
  });

  test('reports a missing login as an auth error without throwing', async () => {
    const payload = await runUsage({
      env: {},
      authFile: MISSING_LOGIN,
      opencodeAuthFile: MISSING_OPENCODE,
    });

    expect(payload.error).toBe('Command Code login not found; run cmd login');
    expect(payload.plan).toBe('Free');
    expect(payload.monthlyCap).toBeNull();
  });

  test('reports a 401 as an authentication error', async () => {
    const payload = await runUsage({
      env: { COMMANDCODE_API_KEY: 'bad' },
      fetchImpl: fetchStub(() => response(401, {})),
      opencodeAuthFile: MISSING_OPENCODE,
    });

    expect(payload.error).toBe('Command Code authentication unavailable; run cmd login');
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
    const error = new UsageError('auth', 'Command Code login not found; run cmd login');

    expect(error).toBeInstanceOf(UsageError);
    expect(error.kind).toBe('auth');
  });
});
