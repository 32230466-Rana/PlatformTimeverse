import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Send, Bell, CheckCircle2, Settings, LogOut, Plus, X, LockKeyhole, Sparkles } from 'lucide-react';
import { Avatar, Empty, PageHead, Loading, ErrorNote } from '../ui';
import { chat as chatApi, bookings as bookingsApi, services as servicesApi, notifications as notesApi, profiles as profilesApi, skills as skillsApi, auth as authApi } from '../api/endpoints';
import type { Conversation, Message, Notification, Skill } from '../api/types';
import { useAsync, useAction, usePeople, useToast, shortName, personName, initialsOf, useInterval, useDebounced } from '../hooks';
import { useSession } from '../session';
import { navigate } from '../router';
import { formatDate, relative, timezones, label } from '../lib';

// ---------------- Messages ----------------
interface Thread { conversation: Conversation; otherId: string; title: string }

export function Messages({ selectedId }: { selectedId?: string }) {
  const session = useSession();
  const me = session.user!.id;
  const list = useAsync(async () => {
    const { conversations } = await chatApi.conversations(50);
    // The conversation row carries only the booking id; the counterpart and the title come from the booking.
    const threads = await Promise.all(conversations.map(async c => {
      try {
        const { booking } = await bookingsApi.get(c.bookingId);
        const otherId = booking.providerId === me ? booking.consumerId : booking.providerId;
        const title = await servicesApi.get(booking.serviceId).then(r => r.data.title).catch(() => 'Session');
        return { conversation: c, otherId, title } as Thread;
      } catch { return { conversation: c, otherId: '', title: 'Session' } as Thread; }
    }));
    return threads;
  }, []);
  const threads = list.data ?? [];
  const people = usePeople(threads.map(t => t.otherId).filter(Boolean));
  const current = threads.find(t => t.conversation.id === selectedId) ?? threads[0] ?? null;
  useEffect(() => { if (!selectedId && current) navigate('messages', current.conversation.id); }, [selectedId, current]);
  return <>
    <PageHead title="Messages" subtitle="Good conversations make great exchanges." />
    {list.error && <ErrorNote onRetry={list.reload}>{list.error}</ErrorNote>}
    {list.loading && <Loading />}
    {list.data && !threads.length && <Empty>No conversations yet. They open when a booking is confirmed.</Empty>}
    {threads.length > 0 && <div className="panel chat">
      <section className="chat-list"><h3>Conversations</h3>{threads.map(t => { const p = people[t.otherId]?.profile; return <button key={t.conversation.id} className={current?.conversation.id === t.conversation.id ? 'selected' : ''} onClick={() => navigate('messages', t.conversation.id)}>
        <Avatar initials={initialsOf(p)} /><div><b>{shortName(p, '…')}</b><small>{t.title}{t.conversation.closedAt ? ' · closed' : ''}</small></div>{t.conversation.unreadCount > 0 && <span className="unread-badge">{t.conversation.unreadCount}</span>}
      </button>; })}</section>
      {current && <ThreadView key={current.conversation.id} thread={current} me={me} otherName={personName(people[current.otherId]?.profile, '…')} otherInitials={initialsOf(people[current.otherId]?.profile)} onRead={list.reload} />}
    </div>}
  </>;
}

function ThreadView({ thread, me, otherName, otherInitials, onRead }: { thread: Thread; me: string; otherName: string; otherInitials: string; onRead: () => void }) {
  const id = thread.conversation.id;
  const [messages, setMessages] = useState<Message[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const page = useAsync(() => chatApi.messages(id, 50), [id]);
  const [draft, setDraft] = useState('');
  const bottom = useRef<HTMLDivElement>(null);
  const lastReadRef = useRef<string | null>(null);
  // Pages arrive newest first; the thread shows oldest first.
  useEffect(() => { if (page.data) { setMessages(page.data.messages.slice().reverse()); setCursor(page.data.nextCursor); } }, [page.data]);
  useEffect(() => { bottom.current?.scrollIntoView({ block: 'end' }); }, [messages.length]);
  // Mark incoming messages read up to the newest one; the backend stamps only unread incoming rows.
  useEffect(() => {
    const newestIncoming = [...messages].reverse().find(m => m.senderId !== me && !m.readAt);
    if (!newestIncoming || lastReadRef.current === newestIncoming.id) return;
    lastReadRef.current = newestIncoming.id;
    chatApi.markRead(id, newestIncoming.id).then(() => onRead()).catch(() => undefined);
  }, [messages, me, id, onRead]);
  // No push channel exists, so the open thread polls for new messages.
  useInterval(() => { chatApi.messages(id, 20).then(r => { setMessages(prev => { const known = new Set(prev.map(m => m.id)); const fresh = r.messages.filter(m => !known.has(m.id)).reverse(); return fresh.length ? [...prev, ...fresh] : prev; }); }).catch(() => undefined); }, 8000);
  const older = useAction(async () => { if (!cursor) return; const r = await chatApi.messages(id, 50, cursor); setMessages(prev => [...r.messages.slice().reverse(), ...prev]); setCursor(r.nextCursor); });
  const send = useAction(async () => { const text = draft.trim(); if (!text) return; const m = await chatApi.send(id, text); setMessages(prev => [...prev, m]); setDraft(''); });
  const closed = !!thread.conversation.closedAt;
  return <section className="chat-content">
    <div className="chat-header"><Avatar initials={otherInitials} /><div><b>{otherName}</b><small className="muted">{thread.title} · <button className="text-link inline-link" onClick={() => navigate('booking', thread.conversation.bookingId)}>open booking</button></small></div></div>
    <div className="bubbles">
      {cursor && <button className="text-link" disabled={older.pending} onClick={() => older.run()}>Load earlier messages</button>}
      {page.loading && !messages.length && <Loading />}
      {page.error && <ErrorNote onRetry={page.reload}>{page.error}</ErrorNote>}
      {messages.map(m => <div key={m.id} className={'bubble ' + (m.senderId === me ? 'sent' : '')} title={formatDate(m.createdAt)}>{m.content}<small>{relative(m.createdAt)}{m.senderId === me && m.readAt ? ' · read' : ''}</small></div>)}
      <div ref={bottom} />
    </div>
    <form className="chat-input" onSubmit={(e: FormEvent) => { e.preventDefault(); send.run(); }}>
      <input aria-label="Message" placeholder={closed ? 'This conversation is closed.' : 'Write a message…'} maxLength={4000} value={draft} disabled={closed} onChange={e => setDraft(e.target.value)} />
      <button className="primary" disabled={!draft.trim() || send.pending || closed}><Send size={18} /> Send</button>
    </form>
    {send.error && <p className="error">{send.error}</p>}
  </section>;
}

// ---------------- Notifications ----------------
export function useUnreadCount(enabled: boolean) {
  const q = useAsync(async () => Number((await notesApi.unreadCount()).unreadCount), [], enabled);
  useInterval(() => q.reload(), enabled ? 30000 : null);
  return q;
}

export function Notifications({ onChanged }: { onChanged?: () => void }) {
  const toast = useToast();
  const [rows, setRows] = useState<Notification[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const first = useAsync(() => notesApi.list({ limit: 50, unreadOnly }), [unreadOnly]);
  useEffect(() => { if (first.data) { setRows(first.data.notifications); setCursor(first.data.nextCursor); } }, [first.data]);
  const more = useAction(async () => { if (!cursor) return; const r = await notesApi.list({ limit: 50, cursor, unreadOnly }); setRows(prev => [...prev, ...r.notifications]); setCursor(r.nextCursor); });
  const readOne = useAction(async (n: Notification) => { if (n.readAt) return; const r = await notesApi.markRead(n.id); setRows(prev => prev.map(x => x.id === n.id ? { ...x, readAt: r.readAt } : x)); onChanged?.(); });
  const readAll = useAction(async () => { const r = await notesApi.markAllRead(); const now = new Date().toISOString(); setRows(prev => prev.map(x => x.readAt ? x : { ...x, readAt: now })); onChanged?.(); toast(`${r.updatedCount} marked as read.`); });
  const open = (n: Notification) => { readOne.run(n); if (n.bookingId) navigate('booking', n.bookingId); else if (n.wishId) navigate('wish', n.wishId); };
  return <>
    <PageHead title="Notifications" subtitle="Stay connected with your time community." action={<button className="outline" disabled={readAll.pending} onClick={() => readAll.run()}>Mark all as read</button>} />
    <div className="chips"><button className={'chip ' + (!unreadOnly ? 'active' : '')} onClick={() => setUnreadOnly(false)}>All</button><button className={'chip ' + (unreadOnly ? 'active' : '')} onClick={() => setUnreadOnly(true)}>Unread</button></div>
    {first.error && <ErrorNote onRetry={first.reload}>{first.error}</ErrorNote>}
    <section className="panel ledger">
      {rows.map(n => <button className={'ledger-row notification ' + (n.readAt ? '' : 'is-unread')} key={n.id} onClick={() => open(n)}>
        <span className="notice-icon">{n.readAt ? <CheckCircle2 size={20} /> : <Bell size={20} />}</span>
        <div><b>{n.title}</b><small>{n.message}</small><small className="muted">{label(n.type)} · {relative(n.createdAt)}</small></div>{!n.readAt && <span className="unread" />}
      </button>)}
      {first.loading && <Loading />}
      {!first.loading && !rows.length && <Empty>{unreadOnly ? 'You are all caught up.' : 'Nothing here yet.'}</Empty>}
      {cursor && <button className="outline full" disabled={more.pending} onClick={() => more.run()}><Sparkles size={15} /> Load older</button>}
    </section>
  </>;
}

// ---------------- Profile ----------------
export function Profile() {
  const session = useSession();
  const toast = useToast();
  const prof = useAsync(async () => (await profilesApi.me()).profile, []);
  const mine = useAsync(async () => (await skillsApi.mine()).data, []);
  const [first, setFirst] = useState(''), [last, setLast] = useState(''), [bio, setBio] = useState(''), [location, setLocation] = useState(''), [timezone, setTimezone] = useState('');
  useEffect(() => { const p = prof.data; if (p) { setFirst(p.first_name ?? ''); setLast(p.last_name ?? ''); setBio(p.bio ?? ''); setLocation(p.location ?? ''); setTimezone(p.timezone ?? ''); } }, [prof.data]);
  const save = useAction(async () => {
    await profilesApi.update({ firstName: first.trim(), lastName: last.trim(), bio: bio.trim() || null, location: location.trim() || null, ...(timezone ? { timezone } : {}) });
    await session.reloadProfile(); prof.reload(); toast('Profile updated.');
  });
  const [query, setQuery] = useState(''); const q = useDebounced(query.trim(), 300);
  const found = useAsync(async () => q ? (await skillsApi.list(q, 1, 8)).data : [], [q], q.length > 0);
  const add = useAction(async (s: Skill) => { await skillsApi.add(s.id); mine.reload(); setQuery(''); });
  const createAndAdd = useAction(async () => { const { data } = await skillsApi.create(q); await skillsApi.add(data.id); mine.reload(); setQuery(''); });
  const remove = useAction(async (s: Skill) => { await skillsApi.remove(s.id); mine.reload(); });
  const [cur, setCur] = useState(''), [next, setNext] = useState(''), [confirm, setConfirm] = useState('');
  const changePw = useAction(async () => {
    if (next !== confirm) throw new Error('The two new passwords do not match.');
    await authApi.changePassword(cur, next); setCur(''); setNext(''); setConfirm(''); toast('Password changed. Please sign in again.'); await session.signOut(); navigate('login');
  });
  const mineIds = useMemo(() => new Set((mine.data ?? []).map(s => s.id)), [mine.data]);
  const p = prof.data;
  return <>
    <PageHead title="My profile" subtitle="Let the community get to know you." />
    {prof.error && <ErrorNote onRetry={prof.reload}>{prof.error}</ErrorNote>}
    <div className="detail-layout">
      <section className="panel profile-card"><Avatar initials={session.initials} size={96} /><h1>{session.name}</h1><p>{p?.bio || 'Learning, sharing and growing together.'}</p>
        <p className="muted">{session.profile?.email}{p?.location ? ` · ${p.location}` : ''}{session.isAdmin ? ' · Admin' : ''}</p>
        <button className="outline" onClick={() => navigate('my-services')}>My services</button>
        <button className="quiet" onClick={() => session.signOut().then(() => navigate('home'))}><LogOut size={17} /> Sign out</button>
        <h2 className="skills-title">Skills</h2>
        <div className="chips">{(mine.data ?? []).map(s => <span key={s.id} className="chip active skill-chip">{s.name}<button aria-label={'Remove ' + s.name} disabled={remove.pending} onClick={() => remove.run(s)}><X size={13} /></button></span>)}{mine.data && !mine.data.length && <span className="muted">No skills added yet.</span>}</div>
        <label>Add a skill<input placeholder="Search skills…" maxLength={100} value={query} onChange={e => setQuery(e.target.value)} /></label>
        {q && <div className="chips">{(found.data ?? []).filter(s => !mineIds.has(s.id)).map(s => <button key={s.id} className="chip" disabled={add.pending} onClick={() => add.run(s)}><Plus size={13} />{s.name}</button>)}
          {found.data && !found.data.some(s => s.name.toLowerCase() === q.toLowerCase()) && <button className="chip" disabled={createAndAdd.pending} onClick={() => createAndAdd.run()}><Plus size={13} />Create “{q}”</button>}</div>}
        {(add.error || createAndAdd.error || remove.error) && <p className="error">{add.error || createAndAdd.error || remove.error}</p>}
      </section>
      <div className="stack">
        <form className="panel form-panel" onSubmit={e => { e.preventDefault(); save.run(); }}>
          <h2><Settings size={21} /> Profile settings</h2>
          <div className="two"><label>First name<input required maxLength={50} value={first} onChange={e => setFirst(e.target.value)} /></label><label>Last name<input required maxLength={50} value={last} onChange={e => setLast(e.target.value)} /></label></div>
          <label>Bio<textarea value={bio} onChange={e => setBio(e.target.value)} /></label>
          <label>Location<input maxLength={100} value={location} onChange={e => setLocation(e.target.value)} /></label>
          <label>Timezone<select value={timezone} onChange={e => setTimezone(e.target.value)}><option value="">Keep current</option>{timezones.map(z => <option key={z}>{z}</option>)}</select></label>
          {save.error && <p className="error">{save.error}</p>}
          <button className="primary" disabled={save.pending || !p}>{save.pending ? 'Saving…' : 'Save profile'}</button>
        </form>
        <form className="panel form-panel" onSubmit={e => { e.preventDefault(); changePw.run(); }}>
          <h2><LockKeyhole size={21} /> Change password</h2>
          <label>Current password<input type="password" required autoComplete="current-password" value={cur} onChange={e => setCur(e.target.value)} /></label>
          <label>New password<input type="password" required minLength={8} maxLength={128} autoComplete="new-password" value={next} onChange={e => setNext(e.target.value)} /></label>
          <label>Confirm new password<input type="password" required minLength={8} maxLength={128} autoComplete="new-password" value={confirm} onChange={e => setConfirm(e.target.value)} /></label>
          {changePw.error && <p className="error">{changePw.error}</p>}
          <button className="outline" disabled={changePw.pending}>Change password</button>
          <p className="muted small">Other sessions are signed out after a change.</p>
        </form>
      </div>
    </div>
  </>;
}
