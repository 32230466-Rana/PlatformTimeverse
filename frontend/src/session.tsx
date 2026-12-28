import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { auth as authApi } from './api/endpoints';
import { onSessionChange, refreshSession, setAccessToken, getAccessToken } from './api/client';
import type { AuthProfile, SessionUser } from './api/types';

export type SessionStatus = 'loading' | 'anonymous' | 'authenticated';

export interface Session {
  status: SessionStatus;
  user: SessionUser | null;
  profile: AuthProfile | null;
  /** Display name derived from the auth profile; falls back to the email's local part. */
  name: string;
  initials: string;
  isAdmin: boolean;
  /** Called by the auth page once the backend returned an access token. */
  signIn: (user: SessionUser, accessToken: string) => Promise<void>;
  signOut: () => Promise<void>;
  reloadProfile: () => Promise<void>;
}

const SessionContext = createContext<Session | null>(null);

function nameOf(p: AuthProfile | null) {
  if (!p) return '';
  const full = [p.first_name, p.last_name].filter(Boolean).join(' ').trim();
  return full || p.email.split('@')[0] || 'You';
}
function initialsOf(name: string) {
  return name.split(/\s+/).filter(Boolean).map(s => s[0]!.toUpperCase()).join('').slice(0, 2) || 'TV';
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<SessionStatus>('loading');
  const [user, setUser] = useState<SessionUser | null>(null);
  const [profile, setProfile] = useState<AuthProfile | null>(null);

  const loadProfile = useCallback(async () => {
    const { user: me } = await authApi.me();
    setProfile(me);
    setUser({ id: me.id, role: me.role });
    setStatus('authenticated');
  }, []);

  // On first load, the refresh cookie (if any) turns into an access token.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const ok = await refreshSession();
      if (cancelled) return;
      if (!ok) { setStatus('anonymous'); return; }
      try { await loadProfile(); } catch { setAccessToken(null); if (!cancelled) setStatus('anonymous'); }
    })();
    return () => { cancelled = true; };
  }, [loadProfile]);

  // If a refresh fails later (expired cookie), the client clears the token: drop to anonymous.
  useEffect(() => onSessionChange(() => {
    if (!getAccessToken()) { setUser(null); setProfile(null); setStatus(s => (s === 'loading' ? s : 'anonymous')); }
  }), []);

  const signIn = useCallback(async (u: SessionUser, token: string) => {
    setAccessToken(token);
    setUser(u);
    try { await loadProfile(); } catch { setStatus('authenticated'); }
  }, [loadProfile]);

  const signOut = useCallback(async () => {
    try { await authApi.logout(); } catch { /* the cookie may already be gone */ }
    setAccessToken(null);
    setUser(null); setProfile(null); setStatus('anonymous');
  }, []);

  const value = useMemo<Session>(() => {
    const name = nameOf(profile);
    return { status, user, profile, name, initials: initialsOf(name), isAdmin: user?.role === 'ADMIN', signIn, signOut, reloadProfile: loadProfile };
  }, [status, user, profile, signIn, signOut, loadProfile]);

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): Session {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error('useSession must be used inside SessionProvider');
  return ctx;
}
