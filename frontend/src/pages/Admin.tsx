import { useEffect, useState } from 'react';
import { ShieldCheck, ArrowLeft, Scale, Snowflake, Search, FileSearch } from 'lucide-react';
import { Avatar, Empty, PageHead, Loading, ErrorNote, Modal } from '../ui';
import { disputes as disputesApi, bookings as bookingsApi, chat as chatApi, audit as auditApi, services as servicesApi } from '../api/endpoints';
import type { AuditLog, DisputeEntry, Message } from '../api/types';
import { useAsync, useAction, usePeople, personName, initialsOf, useToast } from '../hooks';
import { useSession } from '../session';
import { navigate } from '../router';
import { hours, formatDate, label, relative } from '../lib';

export function AdminHome() {
  const session = useSession();
  const [status, setStatus] = useState<'' | 'DISPUTED' | 'UNDER_REVIEW'>('');
  const [rows, setRows] = useState<DisputeEntry[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const first = useAsync(() => disputesApi.queue(status || undefined, 20), [status], session.isAdmin);
  useEffect(() => { if (first.data) { setRows(first.data.disputes); setCursor(first.data.nextCursor); } }, [first.data]);
  const more = useAction(async () => { if (!cursor) return; const r = await disputesApi.queue(status || undefined, 20, cursor); setRows(p => [...p, ...r.disputes]); setCursor(r.nextCursor); });
  if (!session.isAdmin) return <Empty>This area is for administrators.</Empty>;
  return <>
    <PageHead title="Community trust" subtitle="Disputes waiting for a decision, and the audit trail." action={<button className="outline" onClick={() => navigate('admin-audit')}><FileSearch size={16} /> Audit logs</button>} />
    <div className="chips">{([['', 'All open'], ['DISPUTED', 'Disputed'], ['UNDER_REVIEW', 'Under review']] as const).map(([v, t]) => <button key={v} className={'chip ' + (status === v ? 'active' : '')} onClick={() => setStatus(v)}>{t}</button>)}</div>
    {first.error && <ErrorNote onRetry={first.reload}>{first.error}</ErrorNote>}
    <section className="panel ledger">
      {rows.map(d => <button className="ledger-row notification" key={d.bookingId} onClick={() => navigate('admin-dispute', d.bookingId)}>
        <span className="notice-icon">{d.status === 'DISPUTED' ? <Snowflake size={20} /> : <Scale size={20} />}</span>
        <div><b>{label(d.status)} · {hours(d.costMinutes)} frozen</b><small>Booking {d.bookingId.slice(0, 8)} · created {relative(d.createdAt)}</small></div>
      </button>)}
      {first.loading && <Loading />}
      {!first.loading && !rows.length && !first.error && <Empty>No open cases. The community is at peace.</Empty>}
      {cursor && <button className="outline full" disabled={more.pending} onClick={() => more.run()}>Load more</button>}
    </section>
    <div className="soft-note"><ShieldCheck size={21} /><span>Decisions are final and settle the frozen credits. The database refuses a decision from an admin who is a party to the booking.</span></div>
  </>;
}

export function AdminDispute({ bookingId }: { bookingId: string }) {
  const session = useSession();
  const toast = useToast();
  const data = useAsync(async () => {
    const details = await disputesApi.details(bookingId);
    const [booking, service] = await Promise.all([bookingsApi.get(bookingId).then(r => r.booking).catch(() => null), null]);
    const svc = booking ? await servicesApi.get(booking.serviceId).then(r => r.data).catch(() => null) : service;
    return { details, booking, service: svc };
  }, [bookingId], session.isAdmin);
  const d = data.data?.details;
  const people = usePeople(d ? [d.providerId, d.consumerId] : []);
  const [messages, setMessages] = useState<Message[] | null>(null);
  const loadChat = useAction(async () => { const r = await chatApi.disputeMessages(bookingId, 50); setMessages(r.messages.slice().reverse()); });
  const [award, setAward] = useState(''), [occurred, setOccurred] = useState(true), [notes, setNotes] = useState(''), [confirm, setConfirm] = useState(false);
  useEffect(() => { if (d && award === '') setAward(d.costMinutes); }, [d, award]);
  const resolve = useAction(async () => {
    if (!/^\d+$/.test(award)) throw new Error('The provider award must be a whole number of minutes.');
    const r = await disputesApi.resolve(bookingId, { providerCreditMinutes: award, serviceOccurred: occurred, resolutionNotes: notes.trim() });
    setConfirm(false); toast(`Resolved: ${hours(r.providerCreditMinutes)} to the provider, ${hours(r.consumerRefundMinutes)} refunded.`); navigate('admin');
  });
  if (!session.isAdmin) return <Empty>This area is for administrators.</Empty>;
  if (data.error) return <><button className="back" onClick={() => navigate('admin')}><ArrowLeft size={17} /> Disputes</button><ErrorNote onRetry={data.reload}>{data.error}</ErrorNote></>;
  if (!d) return <Loading />;
  const provider = people[d.providerId]?.profile, consumer = people[d.consumerId]?.profile;
  const refund = (() => { try { const r = BigInt(d.costMinutes) - BigInt(award || '0'); return r < 0n ? null : r.toString(); } catch { return null; } })();
  return <>
    <button className="back" onClick={() => navigate('admin')}><ArrowLeft size={17} /> Disputes</button>
    <div className="detail-layout">
      <div className="panel"><div className="detail-content">
        <span className={'status status-' + d.status.toLowerCase()}>{label(d.status)}</span>
        <h1>{data.data?.service?.title ?? 'Booking'}</h1>
        <p className="muted">{data.data?.booking ? `${formatDate(data.data.booking.startAt)} · ` : ''}{hours(d.costMinutes)} frozen in escrow</p>
        <div className="parties"><div className="inline"><Avatar initials={initialsOf(provider)} /><div><b>{personName(provider, '…')}</b><small className="muted">Provider</small></div></div><div className="inline"><Avatar initials={initialsOf(consumer)} /><div><b>{personName(consumer, '…')}</b><small className="muted">Consumer</small></div></div></div>
        <h2>Reports</h2>
        {!d.reports.length && <p className="muted">No report was filed; the booking went under review automatically because nobody confirmed it.</p>}
        <ul className="report-list">{d.reports.map(r => <li key={r.id}><b>{r.reporterId === d.providerId ? 'Provider' : 'Consumer'} · {label(r.reason)}</b><span className="muted"> · {label(r.status)} · {formatDate(r.createdAt)}</span><p className="prewrap">{r.description}</p></li>)}</ul>
        <h2>Conversation</h2>
        {messages === null ? <button className="outline" disabled={loadChat.pending} onClick={() => loadChat.run()}><Search size={15} /> Read the conversation (audited)</button>
          : messages.length ? <div className="bubbles investigation">{messages.map(m => <div key={m.id} className={'bubble ' + (m.senderId === d.providerId ? 'sent' : '')}><small>{m.senderId === d.providerId ? 'Provider' : 'Consumer'} · {formatDate(m.createdAt)}</small>{m.content}</div>)}</div> : <p className="muted">No messages were exchanged.</p>}
        {loadChat.error && <p className="error">{loadChat.error}</p>}
      </div></div>
      <form className="panel form-panel" onSubmit={e => { e.preventDefault(); setConfirm(true); }}>
        <h2><Scale size={21} /> Decision</h2>
        <label>Did the service take place?<select value={occurred ? 'yes' : 'no'} onChange={e => setOccurred(e.target.value === 'yes')}><option value="yes">Yes, it took place</option><option value="no">No, it did not</option></select></label>
        <label>Minutes awarded to the provider<input type="number" min={0} step={1} required value={award} onChange={e => setAward(e.target.value)} /></label>
        <div className="summary-line"><span>Refunded to the consumer</span><strong>{refund === null ? '—' : hours(refund)}</strong></div>
        <div className="chips">{[['0', 'Full refund'], [d.costMinutes, 'Full award']].map(([v, t]) => <button type="button" key={t} className={'chip ' + (award === v ? 'active' : '')} onClick={() => setAward(v!)}>{t}</button>)}</div>
        <label>Resolution notes (internal)<textarea required maxLength={5000} value={notes} onChange={e => setNotes(e.target.value)} /></label>
        {resolve.error && <p className="error">{resolve.error}</p>}
        <button className="primary" disabled={resolve.pending || refund === null || !notes.trim()}>Resolve dispute</button>
      </form>
    </div>
    {confirm && <Modal title="Confirm the decision" onClose={() => setConfirm(false)}>
      <p>{hours(award)} to the provider, {refund === null ? '—' : hours(refund)} refunded. The service {occurred ? 'took place' : 'did not take place'}. This cannot be undone.</p>
      <div className="inline"><button className="outline" onClick={() => setConfirm(false)}>Back</button><button className="primary" disabled={resolve.pending} onClick={() => resolve.run()}>{resolve.pending ? 'Settling…' : 'Confirm'}</button></div>
    </Modal>}
  </>;
}

export function AdminAudit() {
  const session = useSession();
  const [rows, setRows] = useState<AuditLog[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<'' | 'SUCCESS' | 'FAILURE'>(''), [search, setSearch] = useState(''), [applied, setApplied] = useState('');
  const first = useAsync(() => auditApi.list({ limit: 50, outcome: outcome || undefined, search: applied.length >= 2 ? applied : undefined }), [outcome, applied], session.isAdmin);
  useEffect(() => { if (first.data) { setRows(first.data.auditLogs); setCursor(first.data.nextCursor); } }, [first.data]);
  const more = useAction(async () => { if (!cursor) return; const r = await auditApi.list({ limit: 50, cursor, outcome: outcome || undefined, search: applied.length >= 2 ? applied : undefined }); setRows(p => [...p, ...r.auditLogs]); setCursor(r.nextCursor); });
  const [open, setOpen] = useState<AuditLog | null>(null);
  const details = useAction(async (l: AuditLog) => { setOpen(await auditApi.details(l.id)); });
  if (!session.isAdmin) return <Empty>This area is for administrators.</Empty>;
  return <>
    <button className="back" onClick={() => navigate('admin')}><ArrowLeft size={17} /> Disputes</button>
    <PageHead title="Audit logs" subtitle="Every sensitive action, in order, forever." />
    <form className="chips audit-filters" onSubmit={e => { e.preventDefault(); setApplied(search.trim()); }}>
      {([['', 'All'], ['SUCCESS', 'Success'], ['FAILURE', 'Failure']] as const).map(([v, t]) => <button type="button" key={v} className={'chip ' + (outcome === v ? 'active' : '')} onClick={() => setOutcome(v)}>{t}</button>)}
      <span className="chips-gap" /><input aria-label="Search actions" placeholder="Search action or entity…" minLength={2} maxLength={100} value={search} onChange={e => setSearch(e.target.value)} /><button className="outline" type="submit">Search</button>
    </form>
    {first.error && <ErrorNote onRetry={first.reload}>{first.error}</ErrorNote>}
    <section className="panel ledger">
      {rows.map(l => <button className="ledger-row notification" key={l.id} onClick={() => details.run(l)}>
        <span className={'notice-icon ' + (l.outcome === 'FAILURE' ? 'negative' : '')}><ShieldCheck size={20} /></span>
        <div><b>{l.action} · {l.entityType}</b><small>{l.outcome} · {formatDate(l.createdAt)} · actor {l.actorUserId ? l.actorUserId.slice(0, 8) : 'system'}{l.entityId ? ` · entity ${l.entityId.slice(0, 8)}` : ''}</small></div>
      </button>)}
      {first.loading && <Loading />}
      {!first.loading && !rows.length && !first.error && <Empty>No audit events match.</Empty>}
      {cursor && <button className="outline full" disabled={more.pending} onClick={() => more.run()}>Load more</button>}
    </section>
    {open && <Modal title="Audit event" onClose={() => setOpen(null)}>
      <dl className="kv"><dt>Action</dt><dd>{open.action}</dd><dt>Entity</dt><dd>{open.entityType} {open.entityId ?? ''}</dd><dt>Outcome</dt><dd>{open.outcome}</dd><dt>Actor</dt><dd>{open.actorUserId ?? 'system'}</dd><dt>Request</dt><dd>{open.requestId ?? '—'}</dd><dt>When</dt><dd>{formatDate(open.createdAt)}</dd></dl>
      {open.oldValues || open.newValues ? <pre className="code">{JSON.stringify({ old: open.oldValues, new: open.newValues }, null, 2)}</pre> : <p className="muted">No change payload is exposed for this event.</p>}
      <div className="inline"><button className="outline" onClick={() => setOpen(null)}>Close</button></div>
    </Modal>}
  </>;
}
