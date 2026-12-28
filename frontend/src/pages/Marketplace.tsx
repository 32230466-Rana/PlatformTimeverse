import { useEffect, useState, type FormEvent } from 'react';
import { ArrowLeft, Clock3, ShieldCheck, Plus, Star, Search, SlidersHorizontal, Compass, Code2, Camera, Languages, GraduationCap, Coffee, Sparkles, Pencil, Power, CalendarDays, X } from 'lucide-react';
import { Art, Avatar, Empty, PageHead, ServiceCard, Loading, ErrorNote } from '../ui';
import { categories as categoriesApi, services as servicesApi, bookings as bookingsApi, reviews as reviewsApi, wishes as wishesApi, availability as availabilityApi, uuid } from '../api/endpoints';
import type { Category, ServiceSummary, Wish } from '../api/types';
import { useAsync, useAction, useDebounced, usePeople, usePerson, shortName, personName, initialsOf, useToast } from '../hooks';
import { useSession } from '../session';
import { navigate } from '../router';
import { hour, hours, toStartAt, compareMinutes, formatDate } from '../lib';
import { useWalletSummary } from './Wallet';

/** Category chips: the backend's categories, with the design's icons matched by name. */
const iconFor = (name: string) => {
  const n = name.toLowerCase();
  if (n.includes('tech') || n.includes('digital') || n.includes('cod')) return Code2;
  if (n.includes('design') || n.includes('media') || n.includes('photo')) return Camera;
  if (n.includes('lang')) return Languages;
  if (n.includes('edu') || n.includes('study') || n.includes('tutor')) return GraduationCap;
  if (n.includes('life') || n.includes('cook') || n.includes('home')) return Coffee;
  return Sparkles;
};
/** Card artwork index by category name, so the approved illustrations stay with their themes. */
export const artFor = (categoryName: string | undefined) => {
  const n = (categoryName ?? '').toLowerCase();
  if (n.includes('tech') || n.includes('digital') || n.includes('cod')) return 1;
  if (n.includes('design') || n.includes('media') || n.includes('photo')) return 2;
  if (n.includes('lang')) return 3;
  if (n.includes('life') || n.includes('cook') || n.includes('bak')) return 4;
  if (n.includes('edu')) return 5;
  return 0;
};

export function useCategories() {
  return useAsync(async () => (await categoriesApi.list(undefined, 1, 100)).data, []);
}

export function Filters({ categories, category, onCategory, query, onQuery }: { categories: Category[]; category: string; onCategory: (id: string) => void; query: string; onQuery: (s: string) => void }) {
  return <>
    <div className="search-field"><Search size={19} /><input aria-label="Search services" placeholder="What skill or help are you looking for?" value={query} onChange={e => onQuery(e.target.value)} maxLength={150} /><SlidersHorizontal size={18} /></div>
    <div className="chips">
      <button onClick={() => onCategory('')} className={category === '' ? 'chip active' : 'chip'}><Compass size={15} />All</button>
      {categories.map(c => { const I = iconFor(c.name); return <button key={c.id} onClick={() => onCategory(c.id)} className={category === c.id ? 'chip active' : 'chip'}><I size={15} />{c.name}</button>; })}
    </div>
  </>;
}

export function Explore({ initialCategory = '' }: { initialCategory?: string }) {
  const [query, setQuery] = useState(''), [category, setCategory] = useState(initialCategory), [page, setPage] = useState(1);
  const search = useDebounced(query.trim(), 350);
  const cats = useCategories();
  const list = useAsync(async () => servicesApi.list({ search: search || undefined, categoryId: category || undefined, page, limit: 20 }), [search, category, page]);
  useEffect(() => { setPage(1); }, [search, category]);
  const rows = list.data?.data ?? [];
  const people = usePeople(rows.map(r => r.provider_id), true);
  return <>
    <PageHead title="Discover new possibilities" subtitle="Share what you know. Learn what you love." action={<button className="primary" onClick={() => navigate('offer')}><Plus size={17} /> Offer a skill</button>} />
    <div className="explore-hero"><div><span className="eyebrow">THE SKILL MARKETPLACE</span><h2>Something new<br />awaits you.</h2><p>One hour of your time can open an entirely new world.</p></div><Art index={2} /></div>
    <Filters categories={cats.data ?? []} category={category} onCategory={setCategory} query={query} onQuery={setQuery} />
    <div className="section-heading"><h2>Explore skills</h2><span className="muted">{list.data ? `${list.data.pagination.total} services` : ''}</span></div>
    {list.error && <ErrorNote onRetry={list.reload}>{list.error}</ErrorNote>}
    {list.loading && !list.data && <Loading />}
    <div className="services-grid large">{rows.map(s => {
      const p = people[s.provider_id];
      return <ServiceCard key={s.id} title={s.title} category={s.category_name} art={artFor(s.category_name)} minutes={s.cost_minutes}
        name={shortName(p?.profile, 'Provider')} initials={initialsOf(p?.profile)} rating={p?.summary?.averageRating ?? null} count={p?.summary?.reviewCount}
        onClick={() => navigate('service', s.id)} />;
    })}</div>
    {list.data && !rows.length && <Empty>No matching services.</Empty>}
    {list.data && list.data.pagination.totalPages > 1 && <div className="pager">
      <button className="outline" disabled={page <= 1} onClick={() => setPage(p => p - 1)}>Previous</button>
      <span className="muted">Page {page} of {list.data.pagination.totalPages}</span>
      <button className="outline" disabled={page >= list.data.pagination.totalPages} onClick={() => setPage(p => p + 1)}>Next</button>
    </div>}
  </>;
}

const SLOTS = ['08:00', '09:00', '10:00', '11:00', '12:00', '13:00', '14:00', '15:00', '16:00', '17:00', '18:00', '19:00', '20:00'];

export function ServiceDetail({ id }: { id: string }) {
  const session = useSession();
  const toast = useToast();
  const svc = useAsync(async () => (await servicesApi.get(id)).data, [id]);
  const s = svc.data;
  const provider = usePerson(s?.provider_id, true);
  const reviewList = useAsync(async () => s ? reviewsApi.received(s.provider_id, 5) : null, [s?.provider_id], !!s && session.status === 'authenticated');
  const wallet = useWalletSummary(session.status === 'authenticated');
  const myWishes = useAsync(async () => (await wishesApi.list({ mine: true, status: 'FUNDED', limit: 50 })).wishes, [], session.status === 'authenticated');
  const slots = useAsync(async () => s ? (await availabilityApi.forProvider(s.provider_id)).slots : [], [s?.provider_id], !!s);
  const [date, setDate] = useState(''), [slot, setSlot] = useState('10:00'), [wishId, setWishId] = useState('');
  // One Idempotency-Key per attempt: a retry of the same form resends the same key, a new booking gets a new one.
  const [key, setKey] = useState(uuid);
  const action = useAction(async () => {
    if (!s) return;
    const startAt = toStartAt(date, slot);
    if (!startAt) throw new Error('Choose a date and a time.');
    const { booking } = await bookingsApi.create(key, { serviceId: s.id, providerId: s.provider_id, startAt, ...(wishId ? { wishId } : {}) });
    setKey(uuid());
    toast(`Booking requested. ${hours(booking.costMinutes)} is now held in escrow.`);
    navigate('booking', booking.id);
  });
  const mine = !!s && s.provider_id === session.user?.id;
  const balance = wallet.data?.balance ?? null;
  const short = s && balance !== null && !wishId && compareMinutes(balance, s.cost_minutes) < 0;
  if (svc.error) return <><button className="back" onClick={() => navigate('explore')}><ArrowLeft size={17} /> Explore services</button><ErrorNote onRetry={svc.reload}>{svc.error}</ErrorNote></>;
  if (!s) return <Loading />;
  const p = provider?.profile;
  return <>
    <button className="back" onClick={() => navigate('explore')}><ArrowLeft size={17} /> Explore services</button>
    <div className="detail-layout">
      <div className="panel"><Art index={artFor(s.category_name)} className="detail-art" /><div className="detail-content">
        <span className="category">{s.category_name}</span><h1>{s.title}</h1>
        <div className="inline"><Avatar initials={initialsOf(p)} /><b>{personName(p, 'Provider')}</b>
          {provider?.summary && provider.summary.reviewCount > 0 ? <><Star size={16} className="gold" />{provider.summary.averageRating?.toFixed(1)} <span className="muted">({provider.summary.reviewCount})</span></> : <span className="muted">No reviews yet</span>}
        </div>
        {p?.location && <p className="muted">{p.location}{p.timezone ? ` · ${p.timezone}` : ''}</p>}
        <h2>About this skill</h2><p className="prewrap">{s.description}</p>
        <p className="inline"><Clock3 size={18} /> {hours(s.duration_minutes)} session · costs {hours(s.cost_minutes)}</p>
        <h2>When {p?.first_name ?? 'the provider'} is available</h2>
        {slots.data && slots.data.length > 0 ? <ul className="slot-list">{slots.data.map(sl => <li key={sl.id}><CalendarDays size={15} /> {formatDate(sl.startAt)} → {formatDate(sl.endAt)}</li>)}</ul>
          : slots.data ? <p className="muted">No availability published yet, so bookings will be refused until the provider adds some.</p> : null}
        {p?.bio && <><h2>About {p.first_name ?? 'the provider'}</h2><p className="prewrap">{p.bio}</p></>}
        {reviewList.data && reviewList.data.reviews.length > 0 && <><h2>Recent reviews</h2><ul className="review-list">{reviewList.data.reviews.map(r => <li key={r.id}><span className="rating"><Star size={13} fill="#d9a74b" /> {r.rating}/5</span>{r.comment && <p>{r.comment}</p>}<small className="muted">{formatDate(r.createdAt)}</small></li>)}</ul></>}
      </div></div>
      {session.status !== 'authenticated' ? <section className="panel form-panel"><h2>Reserve your session</h2><p>Sign in to book this skill with your time credits.</p><button className="primary full" onClick={() => navigate('login')}>Sign in</button></section>
      : mine ? <section className="panel form-panel"><h2>This is your service</h2><p>You can edit or pause it from your services page.</p><button className="outline full" onClick={() => navigate('my-services')}>Manage my services</button></section>
      : <form className="panel form-panel" onSubmit={(e: FormEvent) => { e.preventDefault(); action.run(); }}>
        <h2>Reserve your session</h2><p>Choose a start time. The provider has up to the acceptance deadline to confirm.</p>
        <label>Date<input type="date" required min={new Date().toISOString().slice(0, 10)} value={date} onChange={e => setDate(e.target.value)} /></label>
        <label>Time<select value={slot} onChange={e => setSlot(e.target.value)}>{SLOTS.map(t => <option key={t}>{t}</option>)}</select></label>
        {myWishes.data && myWishes.data.length > 0 && <label>Pay with a funded wish<select value={wishId} onChange={e => setWishId(e.target.value)}><option value="">My wallet</option>{myWishes.data.map((w: Wish) => <option key={w.id} value={w.id}>{w.title} · {hours(w.contributedMinutes)}</option>)}</select></label>}
        <div className="summary-line"><span>Session cost</span><strong>{hours(s.cost_minutes)}</strong></div>
        <div className="summary-line"><span>Available time</span><b>{balance === null ? '…' : hours(balance)}</b></div>
        <div className="soft-note"><ShieldCheck size={24} /><span>Time is held in escrow until the session is confirmed by both of you.</span></div>
        {date && slots.data && !slots.data.some(sl => { const st = toStartAt(date, slot); return !!st && new Date(st) >= new Date(sl.startAt) && new Date(new Date(st).getTime() + s.duration_minutes * 60000) <= new Date(sl.endAt); }) && <p className="error">That time is outside the provider’s published availability.</p>}
        {action.error && <p className="error" role="alert">{action.error}</p>}
        <button className="primary full" disabled={!date || action.pending || !!short}>{action.pending ? 'Requesting…' : 'Request booking'}</button>
        {short && <p className="error">Not enough available time.</p>}
      </form>}
    </div>
  </>;
}

const CATEGORY_FALLBACK = 'Choose a category';

export function Offer({ editId }: { editId?: string }) {
  const session = useSession();
  const toast = useToast();
  const cats = useCategories();
  const existing = useAsync(async () => editId ? (await servicesApi.get(editId)).data : null, [editId], !!editId);
  const [title, setTitle] = useState(''), [categoryId, setCategoryId] = useState(''), [description, setDescription] = useState(''), [duration, setDuration] = useState(60), [cost, setCost] = useState('60');
  const [newCategory, setNewCategory] = useState('');
  const addCategory = useAction(async () => {
    const name = newCategory.trim(); if (!name) return;
    const { data } = await categoriesApi.create(name);
    cats.setData(prev => (prev ?? []).some(c => c.id === data.id) ? prev : [...(prev ?? []), data]);
    setCategoryId(data.id); setNewCategory(''); toast(`Category “${data.name}” is ready.`);
  });
  useEffect(() => { const e = existing.data; if (e) { setTitle(e.title); setCategoryId(e.category_id); setDescription(e.description); setDuration(e.duration_minutes); setCost(e.cost_minutes); } }, [existing.data]);
  const action = useAction(async () => {
    const costMinutes = Number(cost);
    if (!categoryId) throw new Error(CATEGORY_FALLBACK + '.');
    if (!Number.isInteger(costMinutes) || costMinutes <= 0) throw new Error('The cost must be a positive whole number of minutes.');
    const input = { categoryId, title: title.trim(), description: description.trim(), durationMinutes: duration, costMinutes };
    if (editId) { await servicesApi.update(editId, input); toast('Service updated.'); }
    else { await servicesApi.create(input); toast('Your service is live.'); }
    navigate('my-services');
  });
  if (session.status !== 'authenticated') return <Empty>Sign in to offer a skill.</Empty>;
  return <>
    <PageHead title={editId ? 'Edit your service' : 'Share your skills'} subtitle="Something you know can change someone else’s day." />
    <div className="detail-layout">
      <form className="panel form-panel" onSubmit={e => { e.preventDefault(); action.run(); }}>
        <h2>{editId ? 'Update the details' : 'Create a service'}</h2>
        <label>Service title<input required value={title} onChange={e => setTitle(e.target.value)} maxLength={150} /></label>
        <label>Category<select required value={categoryId} onChange={e => setCategoryId(e.target.value)}><option value="">{CATEGORY_FALLBACK}</option>{(cats.data ?? []).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
        <div className="add-category"><input placeholder={cats.data && !cats.data.length ? 'No categories yet. Add the first one…' : 'Or add a new category…'} maxLength={100} value={newCategory} onChange={e => setNewCategory(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addCategory.run(); } }} /><button type="button" className="outline" disabled={!newCategory.trim() || addCategory.pending} onClick={() => addCategory.run()}><Plus size={15} /> Add</button></div>
        {addCategory.error && <p className="error" role="alert">{addCategory.error}</p>}
        <label>Description<textarea required value={description} onChange={e => setDescription(e.target.value)} /></label>
        <label>Session duration<select value={duration} onChange={e => setDuration(Number(e.target.value))}>{[30, 60, 90, 120, 150, 180, 240].map(m => <option key={m} value={m}>{hour(m)}</option>)}</select></label>
        <label>Cost in minutes<input type="number" min={1} step={1} required value={cost} onChange={e => setCost(e.target.value)} /><small className="muted">Usually the same as the duration: {duration} minutes.</small></label>
        {action.error && <p className="error" role="alert">{action.error}</p>}
        <button className="primary" disabled={action.pending}>{action.pending ? 'Saving…' : editId ? 'Save changes' : 'Publish service'}</button>
      </form>
      <section className="panel offer-story"><Art index={1} /><h2>Your knowledge is valuable.</h2><p>Make your skills available to the community, and earn time by helping others.</p></section>
    </div>
  </>;
}

export function MyServices() {
  const session = useSession();
  const toast = useToast();
  const list = useAsync(async () => (await servicesApi.list({ providerId: session.user!.id, limit: 100 })).data, [session.user?.id], !!session.user);
  // The public list omits paused services, so their status comes from each update response.
  const [paused, setPaused] = useState<Record<string, boolean>>({});
  const toggle = useAction(async (s: ServiceSummary) => {
    const next = !paused[s.id];
    const { data } = await servicesApi.setStatus(s.id, !next);
    setPaused(p => ({ ...p, [s.id]: !data.is_active }));
    toast(data.is_active ? 'Service is live again.' : 'Service paused.');
  });
  const rows = list.data ?? [];
  return <>
    <PageHead title="My services" subtitle="What you offer the community." action={<button className="primary" onClick={() => navigate('offer')}><Plus size={17} /> New service</button>} />
    {list.error && <ErrorNote onRetry={list.reload}>{list.error}</ErrorNote>}
    {list.loading && <Loading />}
    <div className="booking-list">{rows.map(s => <article className="panel booking-row" key={s.id}>
      <Art index={artFor(s.category_name)} />
      <div className="booking-description"><span className="status">{paused[s.id] ? 'PAUSED' : 'ACTIVE'}</span><h2>{s.title}</h2><p>{s.category_name} · {hours(s.duration_minutes)} · costs {hours(s.cost_minutes)}</p></div>
      <div className="booking-actions">
        <button className="outline" onClick={() => navigate('offer', s.id)}><Pencil size={16} /> Edit</button>
        <button className="quiet" disabled={toggle.pending} onClick={() => toggle.run(s)}><Power size={16} /> {paused[s.id] ? 'Resume' : 'Pause'}</button>
      </div>
    </article>)}</div>
    {toggle.error && <p className="error">{toggle.error}</p>}
    {list.data && !rows.length && <Empty>You have not published a service yet.</Empty>}
    <p className="muted small">Paused services disappear from this list on reload because the public listing only returns active ones.</p>
    <Availability />
  </>;
}

/** The provider's bookable windows. tv.book refuses any session that is not inside one of them. */
export function Availability() {
  const toast = useToast();
  const slots = useAsync(async () => (await availabilityApi.mine()).slots, []);
  const today = new Date().toISOString().slice(0, 10);
  const [from, setFrom] = useState(today), [fromTime, setFromTime] = useState('09:00'), [to, setTo] = useState(''), [toTime, setToTime] = useState('18:00');
  const add = useAction(async () => {
    const startAt = toStartAt(from, fromTime), endAt = toStartAt(to || from, toTime);
    if (!startAt || !endAt) throw new Error('Choose a start and an end.');
    await availabilityApi.add(startAt, endAt); slots.reload(); toast('Availability published.');
  });
  const remove = useAction(async (id: string) => { await availabilityApi.remove(id); slots.reload(); });
  return <section className="panel form-panel availability" aria-labelledby="avh">
    <h2 id="avh"><CalendarDays size={21} /> My availability</h2>
    <p className="muted">Members can only book sessions that fit inside one of these windows. Publish a whole week or a single afternoon.</p>
    {slots.error && <ErrorNote onRetry={slots.reload}>{slots.error}</ErrorNote>}
    <ul className="slot-list">{(slots.data ?? []).map(sl => <li key={sl.id}><CalendarDays size={15} /> {formatDate(sl.startAt)} → {formatDate(sl.endAt)}<button className="icon-btn" aria-label="Withdraw this window" disabled={remove.pending} onClick={() => remove.run(sl.id)}><X size={15} /></button></li>)}</ul>
    {slots.data && !slots.data.length && <p className="muted">Nothing published yet. Until you add a window, nobody can book you.</p>}
    {remove.error && <p className="error">{remove.error}</p>}
    <form onSubmit={e => { e.preventDefault(); add.run(); }} className="slot-form">
      <div className="two"><label>From<input type="date" required min={today} value={from} onChange={e => setFrom(e.target.value)} /></label><label>At<input type="time" required value={fromTime} onChange={e => setFromTime(e.target.value)} /></label></div>
      <div className="two"><label>Until<input type="date" min={from} value={to} onChange={e => setTo(e.target.value)} placeholder={from} /></label><label>At<input type="time" required value={toTime} onChange={e => setToTime(e.target.value)} /></label></div>
      <small className="muted">Leave “Until” empty for a single day. Times are in your browser’s time zone ({Intl.DateTimeFormat().resolvedOptions().timeZone}).</small>
      {add.error && <p className="error" role="alert">{add.error}</p>}
      <button className="primary" disabled={add.pending}><Plus size={16} /> {add.pending ? 'Publishing…' : 'Publish window'}</button>
    </form>
  </section>;
}

