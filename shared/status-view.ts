// The Work Status section rows: shared by the section page (integration first,
// service fallback) and the service it falls back to.

import { asNumber, isRecord } from './usage-payload.ts';

type Tone = 'default' | 'muted' | 'accent' | 'success' | 'warning' | 'error' | 'info';

/** One row, exactly as `guestStatusViewSchema` accepts it (the schema is strict). */
export type Row =
  | {
    kind: 'line';
    id: string;
    label: string;
    content?: { kind: 'bar'; value: number; tone?: Tone };
    value?: string;
    valueTone?: Tone;
    tooltip?: string;
  }
  | { kind: 'note'; id: string; text: string; tone?: 'muted' | 'info' | 'warning' | 'error' };

export type StatusView = { rows: Row[] };

/** The panel leaves these bars untoned; here a mostly-spent grant earns a colour. */
const toneOf = (usedPct: number): Tone => {
  if (usedPct >= 100) return 'error';
  if (usedPct >= 80) return 'warning';
  return 'success';
};

const percent = (used: number, cap: number): number => {
  if (!Number.isFinite(used) || !Number.isFinite(cap) || cap <= 0) return 0;
  return Math.min(100, Math.max(0, Math.round((used / cap) * 100)));
};

/** Whole dollars when large, cents when small: the wallet numbers here are tiny. */
const money = (value: number): string => `$${Math.abs(value) >= 100 ? value.toFixed(0) : value.toFixed(2)}`;

const resetText = (resetAt: number | null, now: number): string => {
  if (resetAt === null || !Number.isFinite(resetAt)) return 'Reset time unknown';
  const left = resetAt - now;
  const at = new Date(resetAt).toLocaleString();
  if (left <= 0) return `Resets due · ${at}`;
  const minutes = Math.floor(left / 60_000);
  const days = Math.floor(minutes / 1_440);
  const hours = Math.floor((minutes % 1_440) / 60);
  const rest = minutes % 60;
  const span = days > 0 ? `${days}d ${hours}h` : hours > 0 ? `${hours}h ${rest}m` : `${rest}m`;
  return `Resets in ${span} · ${at}`;
};

const meterRow = (
  id: string,
  label: string,
  used: number,
  cap: number,
  tooltip: string,
): Row => {
  const usedPct = percent(used, cap);
  return {
    kind: 'line',
    id,
    label,
    content: { kind: 'bar', value: usedPct, tone: toneOf(usedPct) },
    value: `${usedPct}%`,
    valueTone: toneOf(usedPct),
    tooltip,
  };
};

/**
 * Map one Command Code payload into Work Status rows.
 *
 * The panel's four meters in the same order, each with the details the panel
 * shows below its bar moved into the tooltip, so the section stays four lines.
 */
export const buildStatusView = (
  payload: Record<string, unknown>,
  windowHours: number,
  now = Date.now(),
): StatusView => {
  const error = typeof payload.error === 'string' ? payload.error : null;
  if (error !== null) return { rows: [{ kind: 'note', id: 'error', text: error, tone: 'warning' }] };

  const rows: Row[] = [];
  const cap = asNumber(payload.monthlyCap);
  const currentCost = asNumber(payload.currentCost);

  if (cap !== null && currentCost !== null) {
    rows.push(meterRow(
      'current',
      windowHours === 1 ? 'Current usage (1 hour)' : `Current usage (${windowHours} hours)`,
      currentCost,
      cap,
      `${money(currentCost)} of the ${money(cap)} monthly grant`,
    ));
  } else {
    rows.push({ kind: 'line', id: 'current', label: `Current usage (${windowHours} hours)`, value: '—' });
  }

  const remaining = asNumber(payload.monthlyCredits);
  if (cap !== null) {
    const used = Math.max(0, cap - (remaining ?? 0));
    rows.push(meterRow('monthly', 'Monthly', used, cap, `${money(used)} of ${money(cap)} used`));
  } else {
    rows.push({ kind: 'line', id: 'monthly', label: 'Monthly', value: '—', tooltip: 'The API reported no grant' });
  }

  const window = (id: 'fiveHour' | 'weekly', rowId: string, label: string): void => {
    const value = payload[id];
    if (!isRecord(value)) {
      rows.push({ kind: 'line', id: rowId, label, value: '—' });
      return;
    }
    const used = asNumber(value.used) ?? 0;
    const limit = asNumber(value.cap) ?? 0;
    const resetAt = asNumber(value.resetAt);
    rows.push({
      ...meterRow(rowId, label, used, limit, resetText(resetAt, now)),
    });
  };
  window('fiveHour', 'five-hour', '5-hour');
  window('weekly', 'weekly', 'Weekly');

  const periodEnd = typeof payload.periodEnd === 'string' ? payload.periodEnd : null;
  if (periodEnd !== null) {
    rows.push({ kind: 'note', id: 'period', text: `Period ends ${periodEnd}`, tone: 'muted' });
  }

  if (rows.length === 0) {
    rows.push({ kind: 'note', id: 'empty', text: 'No usage was reported.', tone: 'muted' });
  }
  return { rows };
};
