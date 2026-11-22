// The Work Status rows Command Code's service answers with.
import { describe, expect, test } from 'bun:test';
import { guestStatusViewSchema } from '@openchamber/sdk/schemas';
import { buildStatusView } from '../shared/status-view.ts';

const payload = {
  plan: 'Pro',
  status: 'active',
  periodEnd: '2026-12-01',
  monthlyCredits: 750,
  monthlyCap: 1000,
  currentCost: 120,
  fiveHour: { used: 40, cap: 100, resetAt: Date.parse('2026-11-22T20:00:00.000Z'), exceeded: false },
  weekly: { used: 500, cap: 1000, resetAt: Date.parse('2026-11-28T00:00:00.000Z'), exceeded: false },
  error: null,
};

describe('work status rows', () => {
  test('answers rows the host schema accepts, in the panel order', () => {
    const view = buildStatusView(payload, 12, Date.parse('2026-11-22T18:00:00.000Z'));
    // The host validates with a strict schema: an extra key would drop the view.
    expect(guestStatusViewSchema.safeParse(view).success).toBe(true);
    expect(view.rows.map((row) => row.id)).toEqual(['current', 'monthly', 'five-hour', 'weekly', 'period']);
    const monthly = view.rows.find((row) => row.id === 'monthly');
    expect(monthly?.kind === 'line' ? monthly.value : null).toBe('25%');
  });

  test('names the window from the panel setting', () => {
    const view = buildStatusView(payload, 1);
    expect(view.rows[0]?.kind === 'line' ? view.rows[0].label : '').toBe('Current usage (1 hour)');
  });

  test('turns a failure into one note', () => {
    const view = buildStatusView({ error: 'Command Code rejected the API key.' }, 12);
    expect(guestStatusViewSchema.safeParse(view).success).toBe(true);
    expect(view.rows).toHaveLength(1);
    expect(view.rows[0]?.kind).toBe('note');
  });

  test('says a meter is unavailable instead of drawing a zero bar', () => {
    const view = buildStatusView({ monthlyCredits: 0, monthlyCap: null, fiveHour: null, weekly: null }, 12);
    const monthly = view.rows.find((row) => row.id === 'monthly');
    expect(monthly?.kind === 'line' ? monthly.content : 'none').toBeUndefined();
  });
});
