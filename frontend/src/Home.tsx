import { Search, CalendarDays, HeartHandshake, Sparkles, Hourglass, LockKeyhole, Leaf } from 'lucide-react';
import { Art, Steps } from './ui';
import { navigate } from './router';
import { useSession } from './session';
import { useWalletSummary } from './pages/Wallet';
import { useAsync, usePerson, shortName } from './hooks';
import { bookings as bookingsApi, services as servicesApi } from './api/endpoints';
import { hour, hours, formatDate, activeBooking, bookingStep, label } from './lib';

/** The signed-in welcome: real balance, the next booking and the escrow state, in the design's rail cards. */
function HomeRail() {
  const session = useSession();
  const wallet = useWalletSummary();
  const next = useAsync(async () => {
    const { bookings } = await bookingsApi.list({ limit: 50 });
    const open = bookings.filter(b => activeBooking(b.status)).sort((a, b) => a.startAt.localeCompare(b.startAt));
    const b = open[0] ?? null;
    const service = b ? await servicesApi.get(b.serviceId).then(r => r.data).catch(() => null) : null;
    return { booking: b, service };
  }, []);
  const b = next.data?.booking;
  const other = usePerson(b ? (b.yourRole === 'consumer' ? b.providerId : b.consumerId) : null);
  return <aside className="home-rail">
    <section className="rail-card wallet-mini"><span className="eyebrow"><Hourglass size={14} /> MY TIME WALLET</span>
      <strong>{wallet.data ? hour(wallet.data.balance).replace('h', '') : '…'} <small>hours</small></strong>
      <div className="wallet-metrics"><span><b>{wallet.data ? hours(wallet.data.balance) : '…'}</b><small>Available</small></span><span><LockKeyhole size={13} /><b>{wallet.data ? hours(wallet.data.reserved) : '…'}</b><small>Reserved</small></span></div>
      <button className="text-link" onClick={() => navigate('wallet')}>Open wallet</button></section>
    <section className="rail-card booking-mini"><span className="eyebrow"><CalendarDays size={14} /> {b ? label(b.status).toUpperCase() : 'NEXT BOOKING'}</span>
      {b ? <><b>{next.data?.service?.title ?? 'Session'}</b><small>{b.yourRole === 'consumer' ? 'With' : 'For'} {shortName(other?.profile, '…')} · {formatDate(b.startAt, session.profile?.timezone)}</small><Steps active={bookingStep(b.status)} /><button className="text-link" onClick={() => navigate('booking', b.id)}>See details</button></>
        : <><b>No upcoming session</b><small>Find a skill and reserve your first hour.</small><button className="text-link" onClick={() => navigate('explore')}>Explore services</button></>}
    </section>
    <section className="rail-card wish-mini"><span className="eyebrow"><Leaf size={14} /> WISH TREE</span><b>Help turn community wishes into real time.</b><button className="text-link" onClick={() => navigate('wishes')}>Contribute time</button></section>
  </aside>;
}

export default function Home() {
  const session = useSession();
  const signedIn = session.status === 'authenticated';
  return <main className={'welcome-home ' + (signedIn ? 'has-rail' : '')}>
    <div className="welcome-main">
      <section className="welcome-hero"><div className="welcome-copy"><span className="eyebrow"><Sparkles size={16} /> WELCOME TO TIMEVERSE{signedIn ? `, ${session.name.split(' ')[0]}` : ''}</span><h1>Turn your skills<br />into <em>Time.</em></h1><p>Share what you know, discover what you love, and make every hour count. Exchange your skills, not your money.</p><div className="hero-actions"><button className="primary" onClick={() => navigate('explore')}>Explore Services</button><button className="outline" onClick={() => navigate(signedIn ? 'offer' : 'register')}>{signedIn ? 'Share a Skill' : 'Join TimeVerse'}</button></div></div>
        <div className="hero-orbit welcome-orbit"><div className="orbit-thread thread-a"><i /><i /></div><div className="orbit-thread thread-b"><i /></div><div className="orbit-thread thread-c"><i /></div><Art index={0} className="hero-art" /><span className="orbit-star s1">✦</span><span className="orbit-star s2">✦</span><span className="orbit-star s3">✧</span><div className="sand-stream" /><span className="orbit-label label-one"><img className="orbit-portrait" src="/assets/portrait-1.webp" alt="" /><span>Design<small>2h</small></span></span><span className="orbit-label label-two"><img className="orbit-portrait" src="/assets/portrait-2.webp" alt="" /><span>English<small>1.5h</small></span></span><span className="orbit-label label-three"><img className="orbit-portrait" src="/assets/portrait-3.webp" alt="" /><span>Coding<small>2h</small></span></span><span className="orbit-label label-four"><img className="orbit-portrait" src="/assets/portrait-4.webp" alt="" /><span>Cooking<small>1h</small></span></span></div></section>
      <section className="welcome-how"><h2>Time is our currency.</h2><div className="welcome-steps">{[[Search, 'Discover a skill', 'Find something you want to learn.'], [CalendarDays, 'Exchange time', 'Book a session using your time credits.'], [HeartHandshake, 'Grow together', 'Share your skills with the community.']].map(([Icon, title, desc]) => { const I = Icon as typeof Search; return <div className="welcome-step" key={String(title)}><span><I size={25} /></span><div><h3>{String(title)}</h3><p>{String(desc)}</p></div></div>; })}</div></section>
    </div>
    {signedIn && <HomeRail />}
  </main>;
}
