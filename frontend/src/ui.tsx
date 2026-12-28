import type { ReactNode } from 'react';
import { ArrowUpRight, Clock3, Star, Hourglass, ChevronRight, ShieldCheck, Sparkles, AlertTriangle, RefreshCw } from 'lucide-react';
import { hours } from './lib';

export function Brand() { return <div className="brand"><div className="brand-mark"><Hourglass size={27} /></div><div><b>TimeVerse</b><small>Exchange skills. Grow together.</small></div></div>; }
export function Avatar({ initials, size = 36 }: { initials: string; size?: number }) { return <span className="avatar" style={{ width: size, height: size }}>{initials}</span>; }
export function Art({ index, className = '' }: { index: number; className?: string }) { return <div aria-hidden="true" className={'art art-' + index + ' ' + className} />; }
export function Progress({ value }: { value: number }) { return <div className="progress" role="progressbar" aria-valuenow={Math.round(value * 100)} aria-valuemin={0} aria-valuemax={100}><i style={{ width: Math.min(100, Math.max(0, value * 100)) + '%' }} /></div>; }
export function PageHead({ title, subtitle, action }: { title: string; subtitle: string; action?: ReactNode }) { return <div className="page-head"><div><h1>{title}</h1><p>{subtitle}</p></div>{action}</div>; }
export function Empty({ children }: { children: ReactNode }) { return <div className="empty"><Sparkles size={30} /><p>{children}</p></div>; }
export function Loading({ label = 'Loading…' }: { label?: string }) { return <div className="loading" role="status" aria-live="polite"><span className="loading-orb" /><span>{label}</span></div>; }
export function ErrorNote({ children, onRetry }: { children: ReactNode; onRetry?: () => void }) {
  return <div className="soft-note error-note" role="alert"><AlertTriangle size={21} /><span>{children}</span>{onRetry && <button className="quiet" onClick={onRetry}><RefreshCw size={15} /> Retry</button>}</div>;
}
export function ServiceCard({ title, category, art, minutes, name, initials, rating, count, onClick }: { title: string; category: string; art: number; minutes: string | number; name: string; initials: string; rating: number | null; count?: number; onClick: () => void }) {
  return <button className="service-card" onClick={onClick}><Art index={art} /><div className="service-info"><span className="category">{category}</span><h3>{title}</h3>
    <div className="service-person"><Avatar initials={initials} size={21} /><span>{name}</span><span className="push"><Clock3 size={13} /> {hours(minutes)}</span></div>
    <div className="rating"><Star size={13} fill="#d9a74b" /> {rating === null ? 'New' : rating.toFixed(1)}{count ? <span className="muted"> ({count})</span> : null}<ChevronRight size={15} className="right" /></div></div></button>;
}
export function Steps({ active = 0, labels = ['Booked', 'In progress', 'Completed'] }: { active?: number; labels?: [string, string, string] }) {
  return <div className="steps">{labels.map((s, i) => <div className={i <= active ? 'done' : ''} key={s}><span>{i === 2 ? <ShieldCheck size={16} /> : i === 1 ? <Hourglass size={16} /> : <Clock3 size={16} />}</span><small>{s}</small></div>)}</div>;
}
export function FeatureLink({ children, onClick }: { children: ReactNode; onClick: () => void }) { return <button className="text-link" onClick={onClick}>{children}<ArrowUpRight size={15} /></button>; }
export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return <div className="modal-backdrop" onClick={onClose}><section className="panel modal" role="dialog" aria-modal="true" aria-label={title} onClick={e => e.stopPropagation()}><h2>{title}</h2>{children}</section></div>;
}
