import { useEffect, useState } from 'react';
import { ArrowLeft, ShieldCheck, MessageCircle, Star, AlertTriangle, Check, X, Hourglass, Clock3, Snowflake, Undo2, Scale } from 'lucide-react';
import { Art, Avatar, Empty, PageHead, Loading, ErrorNote, Steps, Modal } from '../ui';
import { bookings as bookingsApi, services as servicesApi, chat as chatApi, reviews as reviewsApi, disputes as disputesApi } from '../api/endpoints';
import type { Booking, BookingStatus, Cancellation, Completion, Escrow, HistoryEntry, ReportReason, Resolution, ServiceDetail } from '../api/types';
import { useAsync, useAction, usePeople, usePerson, shortName, personName, initialsOf, useToast } from '../hooks';
import { useSession } from '../session';
import { navigate } from '../router';
import { hours, formatDate, label, bookingStep, activeBooking, relative } from '../lib';
import { artFor } from './Marketplace';
import { isApiError } from '../api/client';

const FILTERS: Record<string, BookingStatus[] | null> = { All: null, Active: ['REQUESTED', 'CONFIRMED', 'AWAITING_COMPLETION', 'UNDER_REVIEW', 'DISPUTED'], History: ['COMPLETED', 'CANCELLED', 'REJECTED', 'EXPIRED'] };

/** Service titles for a list of bookings, fetched once per service. */
function useServices(ids: string[]) {
  const [map, setMap] = useState<Record<string, ServiceDetail>>({});
  const key = Array.from(new Set(ids)).sort().join(',');
  useEffect(() => {
    let alive = true;
    const missing = Array.from(new Set(ids)).filter(id => !map[id]);
    if (!missing.length) return;
    Promise.all(missing.map(id => servicesApi.get(id).then(r => [id, r.data] as const).catch(() => null))).then(rs => {
      if (alive) setMap(m => ({ ...m, ...Object.fromEntries(rs.filter((r): r is readonly [string, ServiceDetail] => !!r)) }));
    });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return map;
}

export function Bookings() {
  const session = useSession();
  const [filter, setFilter] = useState('All'), [role, setRole] = useState<'' | 'consumer' | 'provider'>('');
  const list = useAsync(async () => bookingsApi.list({ limit: 100, role: role || undefined }), [role]);
  const all = list.data?.bookings ?? [];
  const rows = all.filter(b => !FILTERS[filter] || FILTERS[filter]!.includes(b.status));
  const services = useServices(rows.map(b => b.serviceId));
  const people = usePeople(rows.map(b => b.yourRole === 'consumer' ? b.providerId : b.consumerId));
  return <>
    <PageHead title="My bookings" subtitle="Every shared hour starts with a promise." action={<button className="primary" onClick={() => navigate('explore')}>Find a skill</button>} />
    <div className="chips">{Object.keys(FILTERS).map(f => <button key={f} className={'chip ' + (filter === f ? 'active' : '')} onClick={() => setFilter(f)}>{f}</button>)}
      <span className="chips-gap" />
      {[['', 'Both roles'], ['consumer', 'I booked'], ['provider', 'I provide']].map(([v, t]) => <button key={v} className={'chip ' + (role === v ? 'active' : '')} onClick={() => setRole(v as typeof role)}>{t}</button>)}</div>
    {list.error && <ErrorNote onRetry={list.reload}>{list.error}</ErrorNote>}
    {list.loading && <Loading />}
    <div className="booking-list">{rows.map(b => {
      const s = services[b.serviceId]; const other = people[b.yourRole === 'consumer' ? b.providerId : b.consumerId]?.profile;
      return <article className="panel booking-row" key={b.id}>
        <Art index={artFor(s?.category_name)} />
        <div className="booking-description"><span className={'status status-' + b.status.toLowerCase()}>{label(b.status)}</span><h2>{s?.title ?? 'Session'}</h2>
          <p>{b.yourRole === 'consumer' ? 'With' : 'For'} {shortName(other, '…')} · {formatDate(b.startAt, session.profile?.timezone)}</p>
          <div className="inline"><ShieldCheck size={18} className="gold" /> {hours(b.costMinutes)} {b.status === 'COMPLETED' ? 'settled' : ['CANCELLED', 'REJECTED', 'EXPIRED'].includes(b.status) ? 'returned' : 'held in escrow'}</div>
          <Steps active={bookingStep(b.status)} /></div>
        <div className="booking-actions"><button className="primary" onClick={() => navigate('booking', b.id)}>Open</button></div>
      </article>; })}</div>
    {list.data && !rows.length && <Empty>No bookings in this view.</Empty>}
  </>;
}

const REASONS: [ReportReason, string][] = [['NO_SHOW', 'The other person did not show up'], ['SERVICE_NOT_COMPLETED', 'The service was not completed'], ['SERVICE_NOT_AS_DESCRIBED', 'Not as described'], ['INAPPROPRIATE_BEHAVIOR', 'Inappropriate behaviour'], ['OTHER', 'Something else']];

/** The escrow, drawn as the design's three-step track plus the state of the held credits. */
function EscrowVisual({ escrow, booking }: { escrow: Escrow | null; booking: Booking }) {
  const status = escrow?.status ?? (activeBooking(booking.status) ? 'RESERVED' : null);
  const icon = status === 'FROZEN' ? <Snowflake size={18} /> : status === 'RELEASED' ? <Check size={18} /> : status === 'REFUNDED' ? <Undo2 size={18} /> : status === 'SPLIT' ? <Scale size={18} /> : <ShieldCheck size={18} />;
  const text = status === 'RESERVED' ? `${hours(booking.costMinutes)} reserved and protected until the session is confirmed.`
    : status === 'FROZEN' ? 'The held credits are frozen while the dispute is reviewed.'
    : status === 'RELEASED' ? `${hours(escrow?.providerCreditMinutes ?? booking.costMinutes)} released to the provider.`
    : status === 'REFUNDED' ? `${hours(escrow?.refundedMinutes ?? booking.costMinutes)} returned to the consumer.`
    : status === 'SPLIT' ? `Split: ${hours(escrow?.providerCreditMinutes ?? '0')} to the provider, ${hours(escrow?.refundedMinutes ?? '0')} refunded.`
    : 'No credits are held for this booking.';
  return <div className={'escrow-visual escrow-' + (status ?? 'none').toLowerCase()}>
    <div className="escrow-lane"><span className="escrow-node">You</span><span className="escrow-track"><i className="escrow-orb" /><i className="escrow-orb" /><i className="escrow-orb" /></span><span className="escrow-node escrow-vault">{icon}</span><span className="escrow-track second"><i className="escrow-orb" /><i className="escrow-orb" /></span><span className="escrow-node">Provider</span></div>
    <p>{text}{escrow?.settledAt && <small className="muted"> · settled {formatDate(escrow.settledAt)}</small>}</p>
  </div>;
}

export function BookingDetail({ id }: { id: string }) {
  const session = useSession();
  const toast = useToast();
  const tz = session.profile?.timezone;
  const data = useAsync(async () => {
    const { booking } = await bookingsApi.get(id);
    const [escrow, completion, history, service, resolution] = await Promise.all([
      bookingsApi.escrow(id).then(r => r.escrow).catch(() => null),
      bookingsApi.completion(id).then(r => r.completion).catch(() => null),
      bookingsApi.history(id).then(r => r.history).catch(() => [] as HistoryEntry[]),
      servicesApi.get(booking.serviceId).then(r => r.data).catch(() => null),
      ['DISPUTED', 'UNDER_REVIEW', 'COMPLETED'].includes(booking.status) ? disputesApi.resolution(id).catch(() => null) : Promise.resolve<Resolution | null>(null),
    ]);
    return { booking, escrow, completion, history, service, resolution };
  }, [id]);
  const b = data.data?.booking;
  const other = usePerson(b ? (b.yourRole === 'consumer' ? b.providerId : b.consumerId) : null, true);
  const [cancelPreview, setCancelPreview] = useState<Cancellation | null>(null), [reason, setReason] = useState('');
  const [report, setReport] = useState(false), [reportReason, setReportReason] = useState<ReportReason>('NO_SHOW'), [reportText, setReportText] = useState('');
  const [review, setReview] = useState(false), [rating, setRating] = useState(5), [comment, setComment] = useState('');
  const [reviewed, setReviewed] = useState(false);
  const done = (msg: string) => { toast(msg); data.reload(); };
  const respond = useAction(async (kind: 'accept' | 'reject') => { await (kind === 'accept' ? bookingsApi.accept(id) : bookingsApi.reject(id)); done(kind === 'accept' ? 'Booking confirmed.' : 'Booking declined. The credits were returned.'); });
  const preview = useAction(async () => { setCancelPreview((await bookingsApi.cancellationPreview(id)).cancellation); });
  const cancel = useAction(async () => { const r = await bookingsApi.cancel(id, reason.trim() || undefined); setCancelPreview(null); done(`Cancelled. ${hours(r.cancellation.refundMinutes)} refunded${r.cancellation.penaltyMinutes !== '0' ? `, ${hours(r.cancellation.penaltyMinutes)} kept as compensation` : ''}.`); });
  const confirm = useAction(async () => { await bookingsApi.confirm(id); done('Thanks for confirming.'); });
  const noReport = useAction(async () => { await bookingsApi.noReport(id); done('Noted. Nothing to report.'); });
  const sendReport = useAction(async () => { await disputesApi.report(id, reportReason, reportText.trim()); setReport(false); done('Report submitted. The credits are frozen until an admin decides.'); });
  const sendReview = useAction(async () => { await reviewsApi.submit(id, rating, comment.trim() || undefined); setReview(false); setReviewed(true); toast('Review posted.'); });
  const openChat = useAction(async () => {
    try { const c = await chatApi.forBooking(id); navigate('messages', c.id); }
    catch (e) { if (isApiError(e) && e.status === 404) throw new Error('The conversation opens once the booking is confirmed.'); throw e; }
  });
  if (data.error) return <><button className="back" onClick={() => navigate('bookings')}><ArrowLeft size={17} /> My bookings</button><ErrorNote onRetry={data.reload}>{data.error}</ErrorNote></>;
  if (!data.data || !b) return <Loading />;
  const { escrow, completion, history, service, resolution } = data.data;
  const op = other?.profile;
  const isProvider = b.yourRole === 'provider';
  const canRespond = isProvider && b.status === 'REQUESTED';
  const canCancel = ['REQUESTED', 'CONFIRMED'].includes(b.status);
  const myConfirmedAt = completion ? (isProvider ? completion.providerConfirmedAt : completion.consumerConfirmedAt) : null;
  const myNoReportAt = completion ? (isProvider ? completion.providerNoReportAt : completion.consumerNoReportAt) : null;
  // A CONFIRMED booking whose end time has passed is settled by the first confirm/report; the backend flips it to AWAITING_COMPLETION then.
  const ended = new Date(b.endAt).getTime() <= Date.now();
  const inWindow = (b.status === 'CONFIRMED' && ended) || (!!completion && completion.windowOpen && ['AWAITING_COMPLETION', 'UNDER_REVIEW'].includes(b.status));
  const stepLabels: [string, string, string] = b.status === 'CANCELLED' ? ['Booked', 'Cancelled', 'Refunded'] : b.status === 'REJECTED' || b.status === 'EXPIRED' ? ['Requested', label(b.status), 'Refunded'] : ['Booked', 'In progress', 'Completed'];
  const step = ['CANCELLED', 'REJECTED', 'EXPIRED'].includes(b.status) ? 2 : b.status === 'CONFIRMED' && ended ? 1 : bookingStep(b.status);
  return <>
    <button className="back" onClick={() => navigate('bookings')}><ArrowLeft size={17} /> My bookings</button>
    <div className="detail-layout booking-detail">
      <div className="panel">
        <Art index={artFor(service?.category_name)} className="detail-art" />
        <div className="detail-content">
          <span className={'status status-' + b.status.toLowerCase()}>{label(b.status)}</span>
          <h1>{service?.title ?? 'Session'}</h1>
          <div className="inline"><Avatar initials={initialsOf(op)} /><b>{isProvider ? 'Booked by' : 'With'} {personName(op, '…')}</b>{other?.summary && other.summary.reviewCount > 0 && <><Star size={16} className="gold" />{other.summary.averageRating?.toFixed(1)}</>}</div>
          <p className="inline"><Clock3 size={18} /> {formatDate(b.startAt, tz)} → {formatDate(b.endAt, tz, { day: undefined, month: undefined, year: undefined })} · {hours(b.costMinutes)}</p>
          {b.status === 'REQUESTED' && <p className="muted">The provider can accept until {formatDate(b.acceptanceDeadline, tz)}; after that the request expires and the credits return.</p>}
          {b.wishId && <p className="muted">Paid from a wish.</p>}
          <Steps active={step} labels={stepLabels} />
          <h2>Escrow</h2>
          <EscrowVisual escrow={escrow} booking={b} />
          {resolution && <div className="soft-note"><Scale size={21} /><span>Admin decision: {resolution.serviceOccurred ? 'the service took place' : 'the service did not take place'}. {hours(resolution.providerCreditMinutes)} to the provider, {hours(resolution.consumerRefundMinutes)} refunded. {formatDate(resolution.createdAt, tz)}</span></div>}
          {completion && ['AWAITING_COMPLETION', 'UNDER_REVIEW', 'DISPUTED', 'COMPLETED'].includes(b.status) && <>
            <h2>Completion</h2>
            <ul className="completion-list">
              <li className={completion.consumerConfirmedAt ? 'done' : ''}><Check size={15} /> Consumer confirmed {completion.consumerConfirmedAt ? relative(completion.consumerConfirmedAt) : '— not yet'}</li>
              <li className={completion.providerConfirmedAt ? 'done' : ''}><Check size={15} /> Provider confirmed {completion.providerConfirmedAt ? relative(completion.providerConfirmedAt) : '— not yet'}</li>
              {completion.reportDeadline && <li><Hourglass size={15} /> Report window {completion.windowOpen ? 'closes' : 'closed'} {formatDate(completion.reportDeadline, tz)}</li>}
            </ul></>}
          {history.length > 0 && <><h2>History</h2><ol className="history">{history.map((h, i) => <li key={i}><b>{label(h.to)}</b><span className="muted"> · {h.by.toLowerCase()} · {formatDate(h.at, tz)}</span>{h.reason && <p>“{h.reason}”</p>}</li>)}</ol></>}
        </div>
      </div>
      <aside className="panel form-panel booking-side">
        <h2>Actions</h2>
        {canRespond && <><button className="primary full" disabled={respond.pending} onClick={() => respond.run('accept')}><Check size={17} /> Accept booking</button><button className="quiet danger full" disabled={respond.pending} onClick={() => respond.run('reject')}><X size={17} /> Decline</button></>}
        {canCancel && <button className="outline full" disabled={preview.pending} onClick={() => preview.run()}>{preview.pending ? 'Calculating…' : 'Preview cancellation'}</button>}
        {inWindow && !myConfirmedAt && <button className="primary full" disabled={confirm.pending} onClick={() => confirm.run()}><Check size={17} /> Confirm the session happened</button>}
        {inWindow && !myNoReportAt && !myConfirmedAt && <button className="outline full" disabled={noReport.pending} onClick={() => noReport.run()}>Nothing to report</button>}
        {inWindow && <button className="quiet danger full" onClick={() => setReport(true)}><AlertTriangle size={16} /> Report a problem</button>}
        {b.status === 'COMPLETED' && !reviewed && <button className="primary full" onClick={() => setReview(true)}><Star size={16} /> Leave a review</button>}
        {reviewed && <p className="muted">Thank you for your review.</p>}
        <button className="outline full" disabled={openChat.pending} onClick={() => openChat.run()}><MessageCircle size={16} /> Message</button>
        {[respond.error, preview.error, confirm.error, noReport.error, openChat.error].filter(Boolean).map((e, i) => <p className="error" role="alert" key={i}>{e}</p>)}
        {!canRespond && !canCancel && !inWindow && b.status !== 'COMPLETED' && <p className="muted">Nothing to do right now.</p>}
        <div className="soft-note"><ShieldCheck size={24} /><span>Both of you confirm after the session. If nobody does within 24 hours, an admin reviews it.</span></div>
      </aside>
    </div>
    {cancelPreview && <Modal title="Cancel this booking?" onClose={() => setCancelPreview(null)}>
      <p>{cancelPreview.hoursLeft > 0 ? `${Math.floor(cancelPreview.hoursLeft)} hours before the start.` : 'The session is about to start.'} {isProvider ? 'Providers cancel without penalty.' : `Penalty: ${cancelPreview.penaltyPercentage}% (${label(cancelPreview.rule).toLowerCase()}).`}</p>
      <div className="summary-line"><span>Refunded to {cancelPreview.refundTo === 'WISH' ? 'the wish' : 'your wallet'}</span><strong>{hours(cancelPreview.refundMinutes)}</strong></div>
      <div className="summary-line"><span>Kept as compensation</span><b>{hours(cancelPreview.penaltyMinutes)}</b></div>
      {cancelPreview.note && <p className="muted">{cancelPreview.note}</p>}
      <label>Reason (optional)<input maxLength={500} value={reason} onChange={e => setReason(e.target.value)} /></label>
      {cancel.error && <p className="error">{cancel.error}</p>}
      <div className="inline"><button className="outline" onClick={() => setCancelPreview(null)}>Keep booking</button><button className="primary" disabled={cancel.pending} onClick={() => cancel.run()}>{cancel.pending ? 'Cancelling…' : 'Confirm cancellation'}</button></div>
    </Modal>}
    {report && <Modal title="Report a problem" onClose={() => setReport(false)}>
      <p>Reporting freezes the held credits until an admin reviews the booking.</p>
      <label>What happened?<select value={reportReason} onChange={e => setReportReason(e.target.value as ReportReason)}>{REASONS.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></label>
      <label>Details<textarea required maxLength={5000} value={reportText} onChange={e => setReportText(e.target.value)} /></label>
      {sendReport.error && <p className="error">{sendReport.error}</p>}
      <div className="inline"><button className="outline" onClick={() => setReport(false)}>Back</button><button className="primary" disabled={sendReport.pending || !reportText.trim()} onClick={() => sendReport.run()}>Submit report</button></div>
    </Modal>}
    {review && <Modal title="How was it?" onClose={() => setReview(false)}>
      <div className="stars" role="radiogroup" aria-label="Rating">{[1, 2, 3, 4, 5].map(n => <button key={n} type="button" role="radio" aria-checked={rating === n} className={'star-btn ' + (n <= rating ? 'on' : '')} onClick={() => setRating(n)}><Star size={26} fill={n <= rating ? '#d9a74b' : 'none'} /></button>)}</div>
      <label>Comment (optional)<textarea maxLength={2000} value={comment} onChange={e => setComment(e.target.value)} /></label>
      {sendReview.error && <p className="error">{sendReview.error}</p>}
      <div className="inline"><button className="outline" onClick={() => setReview(false)}>Back</button><button className="primary" disabled={sendReview.pending} onClick={() => sendReview.run()}>Post review</button></div>
    </Modal>}
  </>;
}
