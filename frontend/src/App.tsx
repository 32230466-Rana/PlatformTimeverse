import { useEffect, useState } from 'react';
import { Home as HomeIcon, Compass, CalendarDays, MessageCircle, HeartHandshake, Hourglass, UserRound, Bell, ShieldCheck, Menu, X, ChevronDown, LogIn, LogOut, Briefcase } from 'lucide-react';
import Home from './Home';
import AuthPage from './AuthPage';
import PageAtmosphere from './PageAtmosphere';
import { Brand, Avatar, Loading, Empty } from './ui';
import { Explore, ServiceDetail, Offer, MyServices } from './pages/Marketplace';
import { Bookings, BookingDetail } from './pages/Bookings';
import { WalletPage } from './pages/Wallet';
import { WishGarden } from './pages/Wishes';
import { Messages, Notifications, Profile, useUnreadCount } from './pages/Social';
import { AdminHome, AdminDispute, AdminAudit } from './pages/Admin';
import { useSession } from './session';
import { useRoute, navigate, type Page } from './router';
import './integration.css';

const PUBLIC: Page[] = ['home', 'explore', 'service', 'login', 'register', 'verify-email', 'reset-password', 'forgot-password'];
const sidebar = [{ page: 'home', label: 'Home', icon: HomeIcon }, { page: 'explore', label: 'Services', icon: Compass }, { page: 'wallet', label: 'My Time', icon: Hourglass }, { page: 'bookings', label: 'Bookings', icon: CalendarDays }, { page: 'wishes', label: 'Wish Tree', icon: HeartHandshake }, { page: 'profile', label: 'Profile', icon: UserRound }] as const;
const topbar = [{ page: 'home', label: 'Home', icon: HomeIcon }, { page: 'explore', label: 'Explore', icon: Compass }, { page: 'bookings', label: 'My Bookings', icon: CalendarDays }, { page: 'messages', label: 'Messages', icon: MessageCircle }, { page: 'wishes', label: 'Community', icon: HeartHandshake }] as const;

export default function App() {
  const route = useRoute();
  const session = useSession();
  const [menu, setMenu] = useState(false), [profileMenu, setProfileMenu] = useState(false);
  const signedIn = session.status === 'authenticated';
  const unread = useUnreadCount(signedIn);
  const go = (p: Page, id?: string) => { navigate(p, id); setMenu(false); setProfileMenu(false); };
  useEffect(() => { setMenu(false); setProfileMenu(false); }, [route.page, route.id]);

  const { page, id } = route;
  if (['login', 'register', 'verify-email', 'reset-password', 'forgot-password'].includes(page)) {
    if (signedIn && (page === 'login' || page === 'register')) { navigate('home'); return null; }
    return <AuthPage key={page} mode={page as 'login'} token={route.query.get('token') ?? undefined} />;
  }
  const active = (p: string) => page === p || (p === 'explore' && ['service', 'offer', 'my-services'].includes(page)) || (p === 'wishes' && page === 'wish') || (p === 'bookings' && page === 'booking') || (p === 'profile' && page === 'profile');

  let content;
  if (session.status === 'loading') content = <Loading label="Opening TimeVerse…" />;
  else if (!signedIn && !PUBLIC.includes(page)) content = <Empty>Please <button className="text-link" onClick={() => go('login')}>sign in</button> to see this page.</Empty>;
  else switch (page) {
    case 'home': content = <Home />; break;
    case 'explore': content = <Explore />; break;
    case 'service': content = id ? <ServiceDetail id={id} /> : <Explore />; break;
    case 'offer': content = <Offer editId={id} />; break;
    case 'my-services': content = <MyServices />; break;
    case 'bookings': content = <Bookings />; break;
    case 'booking': content = id ? <BookingDetail id={id} /> : <Bookings />; break;
    case 'wallet': content = <WalletPage />; break;
    case 'wishes': content = <WishGarden />; break;
    case 'wish': content = <WishGarden selectedId={id} />; break;
    case 'messages': content = <Messages selectedId={id} />; break;
    case 'notifications': content = <Notifications onChanged={unread.reload} />; break;
    case 'profile': content = <Profile />; break;
    case 'admin': content = <AdminHome />; break;
    case 'admin-dispute': content = id ? <AdminDispute bookingId={id} /> : <AdminHome />; break;
    case 'admin-audit': content = <AdminAudit />; break;
    default: content = <Home />;
  }
  const garden = page === 'wishes' || page === 'wish';
  return <div className="app">
    <header className="topbar">
      <button className="mobile-menu icon-btn" aria-label="Menu" onClick={() => setMenu(!menu)}>{menu ? <X /> : <Menu />}</button>
      <button className="brand-button" onClick={() => go('home')}><Brand /></button>
      <nav className="top-nav" aria-label="Main navigation">{topbar.map(({ page: p, label, icon: I }) => <button key={p} className={active(p) ? 'active' : ''} onClick={() => go(p)}><I size={16} />{label}</button>)}</nav>
      <div className="header-actions">
        {signedIn ? <>
          <button className="icon-btn bell" aria-label={`Notifications${unread.data ? `, ${unread.data} unread` : ''}`} onClick={() => go('notifications')}><Bell size={21} />{!!unread.data && <i />}</button>
          <div className="profile-wrap"><button className="profile-button" onClick={() => setProfileMenu(!profileMenu)} aria-expanded={profileMenu}><Avatar initials={session.initials} /><b>{session.name}</b><ChevronDown size={15} /></button>
            {profileMenu && <div className="profile-menu">
              <button onClick={() => go('profile')}><UserRound size={17} /> My profile</button>
              <button onClick={() => go('my-services')}><Briefcase size={17} /> My services</button>
              {session.isAdmin && <button onClick={() => go('admin')}><ShieldCheck size={17} /> Admin</button>}
              <button onClick={() => session.signOut().then(() => go('home'))}><LogOut size={17} /> Sign out</button>
            </div>}</div>
        </> : <button className="primary" onClick={() => go('login')}><LogIn size={16} /> Sign in</button>}
      </div>
    </header>
    <div className="shell">
      <aside className={'sidebar ' + (menu ? 'open' : '')}><div className="sidebar-path" />
        <nav aria-label="Module navigation">{sidebar.map(({ page: p, label, icon: I }) => <button key={p} className={'side-link ' + (active(p) ? 'active' : '')} onClick={() => go(p)}><span className="side-icon"><I size={21} /></span><span>{label}</span></button>)}</nav>
        <div className="side-small"><button className="side-link" onClick={() => go('messages')}><span className="side-icon"><MessageCircle size={19} /></span><span>Messages</span></button><button className="side-link" onClick={() => go('notifications')}><span className="side-icon"><Bell size={19} /></span><span>Updates</span></button></div>
        <div className="sidebar-stars">✧<span>✦</span> ✧</div></aside>
      <div className={'page' + (garden ? ' page-with-garden-atmosphere' : '')} key={page + (page === 'service' || page === 'booking' || page === 'admin-dispute' ? id ?? '' : '')}>{garden && <PageAtmosphere />}{content}</div>
    </div>
    <footer><span>TimeVerse · Exchange skills. Grow together.</span><span>{signedIn ? session.profile?.email : 'Your time, your community.'}</span></footer>
  </div>;
}
