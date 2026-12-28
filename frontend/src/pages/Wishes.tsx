import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { HeartHandshake, Leaf, Plus, Hourglass, Check, ArrowLeft, Ban } from 'lucide-react';
import { Progress, Loading, ErrorNote, Empty } from '../ui';
import { wishes as wishesApi, categories as categoriesApi, uuid } from '../api/endpoints';
import type { Wish, WishStatus } from '../api/types';
import { useAsync, useAction, useToast } from '../hooks';
import { useSession } from '../session';
import { navigate } from '../router';
import { hours, hour, ratio, compareMinutes, formatDay, label } from '../lib';
import { growthScale, growthStage, treeStages } from '../treeGrowth';
import { useWalletSummary } from './Wallet';
import { useCategories } from './Marketplace';

/** A single, cumulative community tree. Its size comes only from minutes the server confirmed. */
export function CommunityTree({ fundedMinutes, celebration }: { fundedMinutes: number; celebration: number }) {
  const growth = growthScale(fundedMinutes);
  const stage = growthStage(fundedMinutes);
  const breeze = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!celebration || !breeze.current || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const animation = breeze.current.animate([{ transform: 'rotate(0deg) scale(1)' }, { transform: 'rotate(2deg) scale(1.09)', offset: .30 }, { transform: 'rotate(-1.4deg) scale(1.03)', offset: .62 }, { transform: 'rotate(0deg) scale(1)' }], { duration: 1650, easing: 'cubic-bezier(.2,.6,.25,1)' });
    return () => animation.cancel();
  }, [celebration]);
  const petalCount = stage === 0 ? 7 : stage === 1 ? 14 : stage === 2 ? 22 : 31;
  return <div className="living-garden" data-testid="community-tree" data-stage={treeStages[stage]!.name}>
    <div className="garden-halo" />
    <div className="garden-ring garden-ring-a" /><div className="garden-ring garden-ring-b" />
    <div className="garden-floating-light" aria-hidden="true" />
    <div className="garden-stage-label"><Leaf size={15} /><span>{treeStages[stage]!.name}</span></div>
    <div className="tree-stage">
      <div className="tree-shadow" style={{ transform: 'translateX(-50%) scale(' + growth + ')' }} />
      <div className="tree-growth" style={{ '--tree-growth': growth } as CSSProperties}>
        <div className="tree-breathe" ref={breeze} role="img" aria-label={'Our community wish tree, ' + treeStages[stage]!.name}>
          {treeStages.map((item, i) => <img key={item.name} className={'sakura-tree tree-stage-image ' + (i === stage ? 'is-grown' : '')} src={item.src} alt="" aria-hidden="true" loading="eager" />)}
        </div>
      </div>
      <div className="petal-field" aria-hidden="true">{Array.from({ length: petalCount }, (_, i) => <span className={'falling-petal ' + (stage === 0 || i % 7 === 0 ? 'falling-leaf' : '')} key={i} style={{ '--petal-left': (50 + ((i * 17.27) % 82 - 41) * growth) + '%', '--petal-top': (87 - growth * 70 + (i % 3) * growth * 12) + '%', '--petal-delay': -(i * 1.67) + 's', '--petal-duration': (7 + (i % 6) * 1.8) + 's', '--petal-drift': ((i % 2 ? 1 : -1) * (25 + (i * 13) % 105)) + 'px', '--petal-size': (5 + (i % 4) * 2) + 'px' } as CSSProperties} />)}</div>
      <div className="butterflies" aria-hidden="true">{Array.from({ length: stage + 1 }, (_, i) => <div className={'butterfly-flight butterfly-' + i} key={i}><div className="butterfly"><i className="wing wing-l" /><i className="wing wing-r" /><b /></div></div>)}</div>
      {celebration > 0 && <div className="gift-visual" key={celebration} aria-hidden="true">
        <div className="growth-ripple" /><div className="growth-comet" /><div className="growth-comet second" />
        <div className="wish-celebration">{Array.from({ length: 28 }, (_, i) => <i key={i} style={{ '--fly-x': Math.cos(i * 2.4) * (60 + (i % 5) * 36) + 'px', '--fly-y': Math.sin(i * 2.4) * (45 + (i % 6) * 15) + 'px', '--fly-delay': (i % 7) * .04 + 's', '--gift-mote-size': (3 + i % 5) + 'px' } as CSSProperties} />)}</div>
        <div className="gift-petal-shower">{Array.from({ length: 14 }, (_, i) => <i key={i} style={{ '--shower-x': Math.sin(i * 2.8) * (42 + (i % 5) * 24) + 'px', '--shower-delay': i * .06 + 's', '--shower-twist': (i % 2 ? -1 : 1) * (140 + i * 21) + 'deg' } as CSSProperties} />)}</div>
      </div>}
    </div>
    <div className="garden-stat"><div className="garden-stat-label"><Leaf size={17} /> Community time gifted</div><strong aria-live="polite">{hour(fundedMinutes)}</strong><p>Every contribution grows this same tree.</p></div>
  </div>;
}

/**
 * Cumulative minutes gifted to all wishes, read from the server. There is no dedicated total
 * endpoint, so this sums `contributedMinutes` across the wish list (all statuses, up to 1,000 wishes).
 */
async function communityTotal(): Promise<number> {
  let total = 0n, offset = 0;
  for (let page = 0; page < 10; page++) {
    const { wishes, pagination } = await wishesApi.list({ limit: 100, offset });
    for (const w of wishes) { try { total += BigInt(w.contributedMinutes); } catch { /* skip malformed */ } }
    if (!pagination.hasMore) break;
    offset += 100;
  }
  return Number(total);
}

const OPEN: WishStatus[] = ['FUNDRAISING', 'FUNDED', 'IN_USE'];

export function WishGarden({ selectedId }: { selectedId?: string }) {
  const session = useSession();
  const toast = useToast();
  const [filter, setFilter] = useState<'open' | 'mine' | 'all'>('open');
  const list = useAsync(async () => (await wishesApi.list({ limit: 100, mine: filter === 'mine' ? true : undefined })).wishes, [filter]);
  const total = useAsync(communityTotal, []);
  const wallet = useWalletSummary();
  const cats = useCategories();
  const all = list.data ?? [];
  const wishes = filter === 'open' ? all.filter(w => OPEN.includes(w.status)) : all;
  const wish = wishes.find(w => w.id === selectedId) ?? wishes[0] ?? null;
  const [minutes, setMinutes] = useState('60'), [celebration, setCelebration] = useState(0), [gift, setGift] = useState('');
  const [showCreate, setShowCreate] = useState(false), [title, setTitle] = useState(''), [goal, setGoal] = useState('10'), [story, setStory] = useState(''), [categoryId, setCategoryId] = useState('');
  const [key, setKey] = useState(uuid), [createKey, setCreateKey] = useState(uuid);
  const [newCategory, setNewCategory] = useState('');
  const addCategory = useAction(async () => {
    const name = newCategory.trim(); if (!name) return;
    const { data } = await categoriesApi.create(name);
    cats.setData(prev => (prev ?? []).some(c => c.id === data.id) ? prev : [...(prev ?? []), data]);
    setCategoryId(data.id); setNewCategory('');
  });
  useEffect(() => { if (cats.data?.length && !categoryId) setCategoryId(cats.data[0]!.id); }, [cats.data, categoryId]);
  const balance = wallet.data?.balance ?? null;
  const amountOk = /^[1-9][0-9]{0,14}$/.test(minutes);
  const localError = !wish ? '' : !amountOk ? 'Choose a positive whole number of minutes.' : balance !== null && compareMinutes(minutes, balance) > 0 ? 'Not enough available time.' : wish.status === 'FUNDRAISING' && compareMinutes(minutes, wish.remainingMinutes) > 0 ? `This wish only needs ${hours(wish.remainingMinutes)} more.` : '';
  const donate = useAction(async () => {
    if (!wish || localError) return;
    const r = await wishesApi.contribute(key, wish.id, minutes);     // the tree moves only after this resolves
    setKey(uuid());
    list.setData(prev => (prev ?? []).map(w => w.id === r.wish.id ? r.wish : w));
    setCelebration(c => c + 1); setGift(r.contribution.amountMinutes);
    total.reload(); wallet.reload();
    toast(`You gifted ${hours(r.contribution.amountMinutes)}. The community tree grew.`);
    if (r.wish.status === 'FUNDED') toast('This wish is fully funded!');
  });
  const create = useAction(async () => {
    const g = Number(goal);
    if (!Number.isInteger(g) || g < 1 || g > 1000) throw new Error('Target hours must be a whole number between 1 and 1000.');
    const { wish: w } = await wishesApi.create(createKey, { categoryId, title: title.trim(), description: story.trim(), targetMinutes: String(g * 60) });
    setCreateKey(uuid()); setShowCreate(false); setTitle(''); setStory(''); setGoal('10');
    list.reload(); toast('Your wish has been planted.'); navigate('wish', w.id);
  });
  const pct = wish ? ratio(wish.contributedMinutes, wish.targetMinutes) : 0;
  return <main className="wish-garden-page">
    <header className="wish-garden-header"><div><span className="eyebrow"><Leaf size={15} /> THE COMMUNITY GARDEN</span><h1>One tree. <em>Many dreams.</em></h1><p>Give a little of your time and watch our wish tree bloom.</p></div><button className="outline-gold" onClick={() => setShowCreate(s => !s)}><Plus size={17} /> Plant a wish</button></header>
    {showCreate && <form className="panel form-panel create-wish" onSubmit={e => { e.preventDefault(); create.run(); }}>
      <h2>Plant a new wish</h2>
      <label>Wish title<input required maxLength={150} value={title} onChange={e => setTitle(e.target.value)} /></label>
      <label>Category<select value={categoryId} onChange={e => setCategoryId(e.target.value)}>{!cats.data?.length && <option value="">No categories yet</option>}{(cats.data ?? []).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
      <div className="add-category"><input placeholder="Or add a new category…" maxLength={100} value={newCategory} onChange={e => setNewCategory(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addCategory.run(); } }} /><button type="button" className="outline" disabled={!newCategory.trim() || addCategory.pending} onClick={() => addCategory.run()}><Plus size={15} /> Add</button></div>
      {addCategory.error && <p className="error" role="alert">{addCategory.error}</p>}
      <label>Target hours<input type="number" min={1} max={1000} step={1} required value={goal} onChange={e => setGoal(e.target.value)} /></label>
      <label>Your story<textarea required maxLength={2000} value={story} onChange={e => setStory(e.target.value)} /></label>
      <p className="muted">Fundraising stays open for 30 days. Reaching half the target earns one 30-day extension; otherwise everyone is refunded.</p>
      {create.error && <p className="error" role="alert">{create.error}</p>}
      <button className="primary" disabled={create.pending || !categoryId}>{create.pending ? 'Planting…' : 'Create wish'}</button>
    </form>}
    <div className="garden-layout">
      <CommunityTree fundedMinutes={total.data ?? 0} celebration={celebration} />
      <section className="garden-contribute panel form-panel">
        <div className="contribute-title"><span className="contribute-icon"><HeartHandshake size={26} /></span><div><h2>Make a wish blossom</h2><p>Your time makes a difference.</p></div></div>
        <div className="chips">{([['open', 'Open'], ['mine', 'Mine'], ['all', 'All']] as const).map(([v, t]) => <button key={v} className={'chip ' + (filter === v ? 'active' : '')} onClick={() => setFilter(v)}>{t}</button>)}</div>
        {list.error && <ErrorNote onRetry={list.reload}>{list.error}</ErrorNote>}
        {list.loading && !list.data && <Loading />}
        {list.data && !wishes.length && <Empty>No wishes here yet.</Empty>}
        {wishes.length > 0 && <label>Choose a wish<select value={wish?.id ?? ''} onChange={e => { navigate('wish', e.target.value); setGift(''); }}>{wishes.map(w => <option key={w.id} value={w.id}>{w.title}{w.status !== 'FUNDRAISING' ? ` — ${label(w.status).toLowerCase()}` : ''}</option>)}</select></label>}
        {wish && <>
          <div className="selected-wish"><h3>{wish.title}</h3><p>{wish.yours ? 'Your wish' : 'A community wish'} · {label(wish.status)}</p><p className="prewrap">{wish.description}</p>
            <div className="summary-line"><b>{hours(wish.contributedMinutes)} gifted</b><span>{hours(wish.targetMinutes)} goal</span></div><Progress value={pct} />
            <small>{wish.contributorCount} contribution{wish.contributorCount === 1 ? '' : 's'} · {wish.status === 'FUNDRAISING' ? `${hours(wish.remainingMinutes)} to go · until ${formatDay(wish.fundraisingDeadline)}` : wish.fundedAt ? `funded ${formatDay(wish.fundedAt)}` : ''}</small>
            {wish.yours && wish.status === 'FUNDRAISING' && <WishCancel wish={wish} onDone={() => { list.reload(); total.reload(); }} />}
          </div>
          <div className="gift-balance"><Hourglass size={18} /><span>Available time</span><strong>{balance === null ? '…' : hours(balance)}</strong></div>
          {wish.status === 'FUNDRAISING' && <>
            <div className="chips donation-chips">{['30', '60', '90', '120'].map(m => <button key={m} className={'chip ' + (m === minutes ? 'active' : '')} onClick={() => setMinutes(m)}>{hour(m)}</button>)}</div>
            <label>Contribution in minutes<input type="number" min={1} step={1} value={minutes} onChange={e => setMinutes(e.target.value)} /></label>
            {(localError || donate.error) && <p className="error" role="alert">{donate.error || localError}</p>}
            <button className="primary full donate-button" disabled={!!localError || donate.pending || session.status !== 'authenticated'} onClick={() => donate.run()}><HeartHandshake size={20} />{donate.pending ? 'Sending…' : 'Donate ' + (amountOk ? hours(minutes) : '')}</button>
          </>}
          {wish.status !== 'FUNDRAISING' && <p className="muted">This wish is no longer collecting time.</p>}
          {gift && <div className="gift-success" role="status"><Check size={17} /> You gifted {hours(gift)}. The community tree grew!</div>}
        </>}
      </section>
    </div>
    <section className="wish-grid-section"><h2 className="section-title">All wishes</h2>
      <div className="wish-grid">{wishes.map(w => <button key={w.id} className={'wish-card ' + (wish?.id === w.id ? 'selected' : '')} onClick={() => navigate('wish', w.id)}>
        <span className="status">{label(w.status)}</span><h3>{w.title}</h3><Progress value={ratio(w.contributedMinutes, w.targetMinutes)} /><small>{hours(w.contributedMinutes)} of {hours(w.targetMinutes)} · {w.contributorCount} gifts</small>
      </button>)}</div></section>
    <p className="muted small"><Leaf size={13} /> The community total is the sum of every wish’s confirmed contributions, read from the server on each visit.</p>
  </main>;
}

function WishCancel({ wish, onDone }: { wish: Wish; onDone: () => void }) {
  const toast = useToast();
  const [ask, setAsk] = useState(false);
  const cancel = useAction(async () => { await wishesApi.cancel(wish.id); setAsk(false); toast('Wish cancelled. Contributors were refunded.'); onDone(); });
  return <div className="wish-cancel">
    {!ask ? <button className="quiet danger" onClick={() => setAsk(true)}><Ban size={15} /> Cancel this wish</button>
      : <div className="inline"><span className="muted">Refund every contributor?</span><button className="outline" onClick={() => setAsk(false)}>Keep</button><button className="primary" disabled={cancel.pending} onClick={() => cancel.run()}>Cancel wish</button></div>}
    {cancel.error && <p className="error">{cancel.error}</p>}
  </div>;
}

export function WishBack() { return <button className="back" onClick={() => navigate('wishes')}><ArrowLeft size={17} /> Wish garden</button>; }
