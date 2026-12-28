import { useEffect, useRef, useState } from 'react';
import { Hourglass, LockKeyhole, Wallet as WalletIcon, Plus, Sparkles } from 'lucide-react';
import { PageHead, Loading, ErrorNote, Empty } from '../ui';
import { wallet as walletApi } from '../api/endpoints';
import type { WalletTransaction } from '../api/types';
import { useAsync } from '../hooks';
import { navigate } from '../router';
import { addMinutes, hour, hours, isCredit, ledgerLabel, formatDate } from '../lib';

export interface WalletSummary { balance: string; reserved: string; openHolds: number }

/** Balance plus the credits held in escrow, from the two routes that own them. */
export function useWalletSummary(enabled = true) {
  return useAsync<WalletSummary>(async () => {
    const [b, r] = await Promise.all([walletApi.balance(), walletApi.reserved()]);
    return { balance: b.balanceMinutes, reserved: r.reserved.reservedMinutes, openHolds: r.reserved.openHolds };
  }, [], enabled);
}

/** Counts the displayed hours from the previous confirmed value to the new one. Numbers only move after the server answered. */
function AnimatedHours({ minutes }: { minutes: string }) {
  const target = Number(minutes);
  const [shown, setShown] = useState(target);
  const prev = useRef(target);
  useEffect(() => {
    const from = prev.current, to = target; prev.current = target;
    if (!Number.isFinite(to) || from === to || window.matchMedia('(prefers-reduced-motion: reduce)').matches) { setShown(to); return; }
    const start = performance.now(), ms = 900; let raf = 0;
    const tick = (t: number) => { const k = Math.min(1, (t - start) / ms), e = 1 - Math.pow(1 - k, 3); setShown(Math.round(from + (to - from) * e)); if (k < 1) raf = requestAnimationFrame(tick); };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target]);
  if (!Number.isFinite(target)) return <>{minutes}</>;
  return <>{hour(shown).replace('h', '')}</>;
}

export function WalletPage() {
  const summary = useWalletSummary();
  const [filter, setFilter] = useState('All');
  const [rows, setRows] = useState<WalletTransaction[]>([]);
  const [offset, setOffset] = useState(0);
  const page = useAsync(() => walletApi.transactions(20, offset), [offset]);
  useEffect(() => { if (page.data) setRows(r => offset === 0 ? page.data!.transactions : [...r, ...page.data!.transactions]); }, [page.data, offset]);
  const visible = rows.filter(l => filter === 'All' || (filter === 'Received' ? isCredit(l.amountMinutes) : !isCredit(l.amountMinutes)));
  const total = summary.data ? addMinutes(summary.data.balance, summary.data.reserved) : null;
  return <>
    <PageHead title="My Time Wallet" subtitle="Time is your currency. Every minute has a story." action={<button className="primary" onClick={() => navigate('offer')}>Earn Time</button>} />
    {summary.error && <ErrorNote onRetry={summary.reload}>{summary.error}</ErrorNote>}
    <div className="wallet-feature">
      <section className="wallet-balance"><span><Hourglass size={18} /> Available time</span>
        <strong>{summary.data ? <AnimatedHours minutes={summary.data.balance} /> : '…'} <small>hours</small></strong>
        <p>{summary.data ? `${summary.data.balance} minutes ready to exchange for skills and experiences.` : 'Loading your balance…'}</p>
        <div className="wallet-gold-orb"><Hourglass size={100} strokeWidth={1} /></div>
        {summary.data && Number(summary.data.reserved) > 0 && <div className="escrow-particles" aria-hidden="true">{Array.from({ length: Math.min(12, summary.data.openHolds * 4) }, (_, i) => <i key={i} style={{ '--p-delay': -(i * .7) + 's', '--p-x': (10 + (i * 37) % 80) + '%' } as React.CSSProperties} />)}</div>}
      </section>
      <section className="panel wallet-stat"><LockKeyhole size={28} /><h2>{summary.data ? hour(summary.data.reserved) : '…'}</h2><b>Reserved credits</b>
        <p>{summary.data ? `${summary.data.openHolds} open hold${summary.data.openHolds === 1 ? '' : 's'}, safely kept in escrow.` : 'Safely held in escrow for upcoming bookings.'}</p>
        <button className="text-link" onClick={() => navigate('bookings')}>View bookings</button></section>
      <section className="panel wallet-stat"><WalletIcon size={28} /><h2>{total === null ? '…' : hour(total)}</h2><b>Total time</b><p>Available and currently reserved time.</p></section>
    </div>
    <div className="panel ledger">
      <div className="section-heading"><h2>Transaction history</h2><select aria-label="Transaction type" value={filter} onChange={e => setFilter(e.target.value)}><option>All</option><option>Received</option><option>Spent</option></select></div>
      {page.error && <ErrorNote onRetry={page.reload}>{page.error}</ErrorNote>}
      {visible.map(l => { const credit = isCredit(l.amountMinutes); return <div className="ledger-row" key={l.id}>
        <span className={'ledger-icon ' + (credit ? 'positive' : 'negative')}>{credit ? <Plus size={19} /> : <Hourglass size={19} />}</span>
        <div><b>{ledgerLabel[l.type] ?? l.type}</b><small>{formatDate(l.createdAt)} · balance after {hours(l.balanceAfterMinutes)}{l.bookingId && <> · <button className="text-link inline-link" onClick={() => navigate('booking', l.bookingId!)}>booking</button></>}</small></div>
        <strong className={credit ? 'positive-text' : 'negative-text'}>{credit ? '+' : '−'}{hours(l.amountMinutes.replace('-', ''))}</strong>
      </div>; })}
      {page.loading && <Loading />}
      {!page.loading && !visible.length && !page.error && <Empty>No transactions in this view.</Empty>}
      {page.data?.pagination.hasMore && <button className="outline full" onClick={() => setOffset(o => o + 20)} disabled={page.loading}><Sparkles size={15} /> Load older</button>}
    </div>
  </>;
}
