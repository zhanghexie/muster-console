export type HarnessQuotaStatus = 'unchecked' | 'not-installed' | 'not-configured' | 'disabled' |
  'manual' | 'unsupported' | 'sign-in' | 'other-route' | 'no-data' | 'ready' | 'rate-limited' | 'failed';

export type QuotaPeriod = 'five-hour' | 'week' | 'month' | 'other';

export interface HarnessQuotaWindow {
  period: QuotaPeriod;
  label?: string;
  durationMinutes?: number;
  remainingPercent?: number;
  resetsAt?: number;
  unlimited?: boolean;
}

export interface HarnessQuotaBalance {
  type: 'balance' | 'credits' | 'key-budget';
  amount: string;
  currency?: string;
}

export interface HarnessQuotaReading {
  id: string;
  label?: string;
  status: HarnessQuotaStatus;
  checkedAt?: number;
  windows?: HarnessQuotaWindow[];
  balances?: HarnessQuotaBalance[];
}

export interface HarnessQuotaRow {
  id: string;
  name: string;
  readings: HarnessQuotaReading[];
  help?: { url: string; command?: string };
}

export interface HarnessQuotaSnapshot {
  workspaceId: string;
  rows: HarnessQuotaRow[];
}

export function isVisibleHarnessQuotaRow(row: HarnessQuotaRow): boolean {
  return row.readings.some(reading => reading.status !== 'disabled' && reading.status !== 'not-installed');
}
