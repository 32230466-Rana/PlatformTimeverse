import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CheckCircle2, X, AlertTriangle } from 'lucide-react';
import { errorMessage } from './api/client';
import { profiles, reviews } from './api/endpoints';
import type { Profile, ReviewSummary } from './api/types';

// ---------- async data ----------
export interface AsyncState<T> { data: T | null; loading: boolean; error: string; reload: () => void; setData: (d: T | null | ((prev: T | null) => T | null)) => void }

/** Loads once per dependency change; aborts stale requests; never leaves a page stuck. */
export function useAsync<T>(fn: (signal: AbortSignal) => Promise<T>, deps: unknown[], enabled = true): AsyncState<T> {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState('');
  const [tick, setTick] = useState(0);
  const fnRef = useRef(fn); fnRef.current = fn;
  useEffect(() => {
    if (!enabled) { setLoading(false); return; }
    const ctrl = new AbortController();
    setLoading(true); setError('');
    fnRef.current(ctrl.signal).then(d => { if (!ctrl.signal.aborted) { setData(d); setLoading(false); } })
      .catch(e => { if (ctrl.signal.aborted) return; setError(errorMessage(e) || 'Unable to load.'); setLoading(false); });
    return () => ctrl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick, enabled]);
  const reload = useCallback(() => setTick(t => t + 1), []);
  return { data, loading, error, reload, setData };
}

/** Guards a mutation: disables the trigger while pending and surfaces the error text. */
export function useAction<A extends unknown[], R>(fn: (...args: A) => Promise<R>) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const run = useCallback(async (...args: A): Promise<R | undefined> => {
    if (pending) return undefined;
    setPending(true); setError('');
    try { return await fn(...args); }
    catch (e) { setError(errorMessage(e)); return undefined; }
    finally { setPending(false); }
  }, [fn, pending]);
  return { run, pending, error, setError };
}

// ---------- toasts ----------
interface Toast { id: number; text: string; kind: 'ok' | 'warn' }
const ToastContext = createContext<(text: string, kind?: Toast['kind']) => void>(() => undefined);
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((text: string, kind: Toast['kind'] = 'ok') => {
    const id = Date.now() + Math.random();
    setToasts(t => [...t, { id, text, kind }]);
    setTimeout(() => setToasts(t => t.filter(x => x.id !== id)), 4500);
  }, []);
  return <ToastContext.Provider value={push}>{children}
    {toasts.map(t => <div className={'toast ' + (t.kind === 'warn' ? 'toast-warn' : '')} role="status" key={t.id}>
      {t.kind === 'warn' ? <AlertTriangle size={21} /> : <CheckCircle2 size={21} />}{t.text}
      <button className="icon-btn" aria-label="Dismiss message" onClick={() => setToasts(x => x.filter(y => y.id !== t.id))}><X size={17} /></button>
    </div>)}
  </ToastContext.Provider>;
}
export const useToast = () => useContext(ToastContext);

// ---------- people cache ----------
/** Public profiles and review summaries, fetched once per user and shared across pages. */
interface PersonInfo { profile: Profile | null; summary: ReviewSummary | null }
const people = new Map<string, Promise<PersonInfo>>();
export function personName(p: Profile | null | undefined, fallback = 'Member') {
  if (!p) return fallback;
  const full = [p.first_name, p.last_name].filter(Boolean).join(' ').trim();
  return full || fallback;
}
export function shortName(p: Profile | null | undefined, fallback = 'Member') {
  if (!p) return fallback;
  const f = p.first_name?.trim(), l = p.last_name?.trim();
  if (f && l) return `${f} ${l[0]}.`;
  return f || l || fallback;
}
export function initialsOf(p: Profile | null | undefined) {
  const n = personName(p, '');
  return n ? n.split(/\s+/).map(s => s[0]!.toUpperCase()).join('').slice(0, 2) : '··';
}
export function loadPerson(userId: string, withSummary: boolean): Promise<PersonInfo> {
  const key = userId + (withSummary ? ':s' : '');
  let p = people.get(key);
  if (!p) {
    p = (async () => {
      const [profile, summary] = await Promise.all([
        profiles.publicProfile(userId).then(r => r.profile).catch(() => null),
        withSummary ? reviews.summary(userId).catch(() => null) : Promise.resolve(null),
      ]);
      return { profile, summary };
    })();
    people.set(key, p);
  }
  return p;
}
export function usePeople(ids: string[], withSummary = false): Record<string, PersonInfo> {
  const [map, setMap] = useState<Record<string, PersonInfo>>({});
  const key = ids.slice().sort().join(',');
  useEffect(() => {
    let alive = true;
    const unique = Array.from(new Set(ids));
    Promise.all(unique.map(id => loadPerson(id, withSummary).then(info => [id, info] as const))).then(entries => {
      if (alive) setMap(prev => ({ ...prev, ...Object.fromEntries(entries) }));
    });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, withSummary]);
  return map;
}
export function usePerson(id: string | null | undefined, withSummary = false): PersonInfo | null {
  const map = usePeople(id ? [id] : [], withSummary);
  return id ? map[id] ?? null : null;
}
export function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}
export const useMounted = () => { const r = useRef(true); useEffect(() => () => { r.current = false; }, []); return r; };
export function useInterval(fn: () => void, ms: number | null) {
  const ref = useRef(fn); ref.current = fn;
  useEffect(() => { if (ms === null) return; const t = setInterval(() => ref.current(), ms); return () => clearInterval(t); }, [ms]);
}
export const useMemoOnce = <T,>(f: () => T) => useMemo(f, []); // eslint-disable-line react-hooks/exhaustive-deps
