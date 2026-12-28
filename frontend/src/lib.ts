/** Display helpers. Minute amounts are bigint decimal strings; they are never converted for arithmetic. */

export function hours(minutes: string | number): string {
  const m = typeof minutes === 'string' ? Number(minutes) : minutes;
  if (!Number.isFinite(m)) return String(minutes) + ' min';
  const sign = m < 0 ? '−' : '';
  const abs = Math.abs(m);
  if (abs < 60) return `${sign}${abs}m`;
  const h = Math.floor(abs / 60), r = abs % 60;
  return sign + (r ? `${h}h ${r}m` : `${h}h`);
}
/** The design's short form: "2h", "1.5h". */
export const hour = (minutes: string | number) => {
  const m = typeof minutes === 'string' ? Number(minutes) : minutes;
  if (!Number.isFinite(m)) return String(minutes) + ' min';
  return Number((m / 60).toFixed(2)).toString() + 'h';
};

/** Add two decimal minute strings without going through floating point. */
export function addMinutes(a: string, b: string): string {
  try { return (BigInt(a) + BigInt(b)).toString(); } catch { return a; }
}
export function compareMinutes(a: string, b: string): number {
  try { const x = BigInt(a), y = BigInt(b); return x < y ? -1 : x > y ? 1 : 0; } catch { return 0; }
}
/** Progress ratio in [0, 1] from two minute strings. */
export function ratio(part: string, whole: string): number {
  const p = Number(part), w = Number(whole);
  if (!Number.isFinite(p) || !Number.isFinite(w) || w <= 0) return 0;
  return Math.min(1, Math.max(0, p / w));
}

export function formatDate(iso: string | null | undefined, timeZone?: string | null, opts: Intl.DateTimeFormatOptions = {}) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: timeZone || undefined, ...opts });
}
export function formatDay(iso: string | null | undefined, timeZone?: string | null) {
  return formatDate(iso, timeZone, { hour: undefined, minute: undefined });
}
export function relative(iso: string): string {
  const diff = (Date.now() - new Date(iso).getTime()) / 1000;
  if (!Number.isFinite(diff)) return '';
  const abs = Math.abs(diff), ago = diff >= 0;
  const f = (n: number, u: string) => `${ago ? '' : 'in '}${n} ${u}${n === 1 ? '' : 's'}${ago ? ' ago' : ''}`;
  if (abs < 60) return ago ? 'just now' : 'in a moment';
  if (abs < 3600) return f(Math.floor(abs / 60), 'minute');
  if (abs < 86400) return f(Math.floor(abs / 3600), 'hour');
  return f(Math.floor(abs / 86400), 'day');
}

/** Human label for enum values: AWAITING_COMPLETION → "Awaiting completion". */
export function label(value: string) {
  return value.toLowerCase().replace(/_/g, ' ').replace(/^\w/, c => c.toUpperCase());
}

export const ledgerLabel: Record<string, string> = {
  INITIAL_CREDIT: 'Welcome credit', RESERVATION: 'Booking reservation', RELEASE: 'Time earned from a session',
  REFUND: 'Refund', CANCELLATION_COMPENSATION: 'Cancellation compensation', DONATION_SENT: 'Wish contribution', DONATION_REFUND: 'Wish refund',
};

/** Whether a wallet ledger row adds to the balance: the backend signs amountMinutes. */
export const isCredit = (amount: string) => !amount.startsWith('-') && amount !== '0';

export const bookingStep = (status: string) =>
  status === 'COMPLETED' ? 2 : ['AWAITING_COMPLETION', 'UNDER_REVIEW', 'DISPUTED'].includes(status) ? 1 : 0;

export const activeBooking = (status: string) => ['REQUESTED', 'CONFIRMED', 'AWAITING_COMPLETION', 'UNDER_REVIEW', 'DISPUTED'].includes(status);

/** Build an ISO timestamp with offset from a date input value and a time input value, in the browser's zone. */
export function toStartAt(date: string, time: string): string | null {
  if (!date || !time) return null;
  const d = new Date(`${date}T${time}:00`);
  if (Number.isNaN(d.getTime())) return null;
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const pad = (n: number) => String(Math.abs(n)).padStart(2, '0');
  const local = `${date}T${time}:00`;
  return `${local}${sign}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`;
}

export const browserTimezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

export const timezones: string[] = (() => {
  try {
    const list = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone');
    if (list?.length) return list;
  } catch { /* older browsers */ }
  return ['Asia/Beirut', 'Europe/London', 'Europe/Paris', 'America/New_York', 'UTC'];
})();
