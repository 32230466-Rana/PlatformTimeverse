/**
 * Hash router: `#page`, `#page/id`, `#page/id/sub`. The backend's email links use real paths
 * (/verify-email?token=…, /reset-password?token=…); those are folded into the hash on first load.
 */
import { useEffect, useState } from 'react';

export type Page =
  | 'home' | 'explore' | 'service' | 'offer' | 'my-services' | 'bookings' | 'booking' | 'wallet' | 'wishes' | 'wish'
  | 'messages' | 'notifications' | 'profile' | 'login' | 'register' | 'verify-email' | 'reset-password' | 'forgot-password'
  | 'admin' | 'admin-dispute' | 'admin-audit';

const pages = new Set<Page>([
  'home', 'explore', 'service', 'offer', 'my-services', 'bookings', 'booking', 'wallet', 'wishes', 'wish', 'messages', 'notifications',
  'profile', 'login', 'register', 'verify-email', 'reset-password', 'forgot-password', 'admin', 'admin-dispute', 'admin-audit',
]);

export interface Route { page: Page; id?: string; query: URLSearchParams }

export function parseRoute(): Route {
  const raw = location.hash.replace(/^#\/?/, '');
  const [pathPart, queryPart = ''] = raw.split('?');
  const [first = 'home', second] = pathPart!.split('/');
  const page = (pages.has(first as Page) ? first : 'home') as Page;
  return { page, id: second || undefined, query: new URLSearchParams(queryPart) };
}

/** Email links land on /verify-email?token=… ; move them into the hash so the SPA handles them. */
export function adoptPathRoute() {
  const path = location.pathname.replace(/^\/+|\/+$/g, '');
  if (path === 'verify-email' || path === 'reset-password') {
    const token = new URLSearchParams(location.search).get('token') ?? '';
    history.replaceState(null, '', `/#${path}?token=${encodeURIComponent(token)}`);
  }
}

export function href(page: Page, id?: string) { return '#' + page + (id ? '/' + id : ''); }
export function navigate(page: Page, id?: string) { location.hash = href(page, id).slice(1); }

export function useRoute(): Route {
  const [route, setRoute] = useState(parseRoute);
  useEffect(() => {
    const change = () => { setRoute(parseRoute()); window.scrollTo({ top: 0, behavior: 'instant' }); };
    window.addEventListener('hashchange', change);
    return () => window.removeEventListener('hashchange', change);
  }, []);
  return route;
}
