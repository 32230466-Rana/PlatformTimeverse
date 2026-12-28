import { useEffect, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import { Hourglass, Mail, UserRound, Home, ShieldCheck, Sparkles, LockKeyhole, KeyRound, Globe, Copy, Check } from 'lucide-react';
import { Brand } from './ui';
import { auth } from './api/endpoints';
import { errorMessage, isApiError } from './api/client';
import { useSession } from './session';
import { navigate, type Page } from './router';
import { browserTimezone, timezones } from './lib';
import './auth.css';

const skillImages = [{ asset: 1 }, { asset: 2 }, { asset: 3 }];

export type AuthMode = 'login' | 'register' | 'verify-email' | 'reset-password' | 'forgot-password';
type Step =
  | { kind: 'credentials' }
  | { kind: 'code'; challengeToken: string }                      // existing authenticator
  | { kind: 'enroll'; challengeToken: string; qrCode: string; secret: string }
  | { kind: 'recovery'; challengeToken: string }
  | { kind: 'recovery-codes'; codes: string[] }
  | { kind: 'registered'; email: string };

function Field({ id, label, icon, children }: { id: string; label: string; icon: ReactNode; children: ReactNode }) {
  return <label htmlFor={id}>{label}<div className="auth-input">{icon}{children}</div></label>;
}
function Note({ children, tone = 'info' }: { children: ReactNode; tone?: 'info' | 'error' | 'ok' }) {
  return <div className={'auth-demo-note auth-note-' + tone} role={tone === 'error' ? 'alert' : 'status'}><ShieldCheck size={18} /><span>{children}</span></div>;
}

/** A wrong 2FA code comes back as 401 with a fresh challengeToken; keep the user on the same step. */
function retryToken(e: unknown): string | null {
  if (!isApiError(e) || e.status !== 401) return null;
  const b = e.body as { challengeToken?: unknown } | null;
  return b && typeof b.challengeToken === 'string' ? b.challengeToken : null;
}

export default function AuthPage({ mode, token }: { mode: AuthMode; token?: string }) {
  const session = useSession();
  const [step, setStep] = useState<Step>({ kind: 'credentials' });
  const [email, setEmail] = useState(''), [password, setPassword] = useState(''), [first, setFirst] = useState(''), [last, setLast] = useState('');
  const [timezone, setTimezone] = useState(browserTimezone());
  const [code, setCode] = useState(''), [recovery, setRecovery] = useState(''), [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [info, setInfo] = useState(''), [copied, setCopied] = useState(false);
  const [pendingSession, setPendingSession] = useState<{ user: { id: string; role: 'USER' | 'ADMIN' }; accessToken: string } | null>(null);

  const go = (p: Page) => navigate(p);
  const register = mode === 'register';
  useEffect(() => { setStep({ kind: 'credentials' }); setError(''); setInfo(''); setCode(''); }, [mode]);

  // Email links: /verify-email?token=… is verified as soon as the page opens.
  useEffect(() => {
    if (mode !== 'verify-email') return;
    if (!token) { setError('This verification link is missing its token.'); return; }
    setBusy(true);
    auth.verifyEmail(token).then(r => setInfo(r.message)).catch(e => setError(errorMessage(e))).finally(() => setBusy(false));
  }, [mode, token]);

  async function guard(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true); setError('');
    try { await fn(); } catch (e) { setError(e instanceof Error && !isApiError(e) ? e.message : errorMessage(e)); } finally { setBusy(false); }
  }

  const finish = async (r: { user: { id: string; role: 'USER' | 'ADMIN' }; accessToken: string; recoveryCodes?: string[] }) => {
    if (r.recoveryCodes?.length) { setPendingSession(r); setStep({ kind: 'recovery-codes', codes: r.recoveryCodes }); return; }
    await session.signIn(r.user, r.accessToken);
    go('home');
  };

  const submitCredentials = (e: FormEvent) => { e.preventDefault(); guard(async () => {
    if (register) {
      if (password !== confirm) throw new Error('The two passwords do not match.');
      await auth.register({ email: email.trim(), password, firstName: first.trim(), lastName: last.trim(), timezone });
      setStep({ kind: 'registered', email: email.trim() });
      setPassword(''); setConfirm('');
      return;
    }
    const r = await auth.login(email.trim(), password);
    if (r.stage === '2fa-enrollment-required') {
      const enrol = await auth.enroll(r.challengeToken);
      setStep({ kind: 'enroll', challengeToken: enrol.challengeToken, qrCode: enrol.qrCode, secret: enrol.secret });
    } else {
      setStep({ kind: 'code', challengeToken: r.challengeToken });
    }
    setPassword('');
  }); };

  const submitCode = (e: FormEvent) => { e.preventDefault(); guard(async () => {
    if (step.kind !== 'code' && step.kind !== 'enroll') return;
    try {
      const r = step.kind === 'enroll' ? await auth.confirm2fa(step.challengeToken, code) : await auth.verify2fa(step.challengeToken, code);
      await finish(r);
    } catch (err) {
      const next = retryToken(err);
      if (next) { setStep({ ...step, challengeToken: next }); setCode(''); }
      throw err;
    }
  }); };

  const submitRecovery = (e: FormEvent) => { e.preventDefault(); guard(async () => {
    if (step.kind !== 'recovery') return;
    try { await finish(await auth.recovery(step.challengeToken, recovery.trim().toUpperCase())); }
    catch (err) { const next = retryToken(err); if (next) setStep({ ...step, challengeToken: next }); throw err; }
  }); };

  const submitForgot = (e: FormEvent) => { e.preventDefault(); guard(async () => { setInfo((await auth.forgotPassword(email.trim())).message); }); };
  const submitReset = (e: FormEvent) => { e.preventDefault(); guard(async () => {
    if (!token) throw new Error('This reset link is missing its token.');
    if (password !== confirm) throw new Error('The two passwords do not match.');
    setInfo((await auth.resetPassword(token, password)).message);
  }); };
  const resend = () => guard(async () => { const target = step.kind === 'registered' ? step.email : email.trim(); setInfo((await auth.resendVerification(target)).message); });

  const title = mode === 'verify-email' ? 'Verifying your email.' : mode === 'reset-password' ? 'Choose a new password.' : mode === 'forgot-password' ? 'Forgot your password?'
    : step.kind === 'enroll' ? 'Protect your account.' : step.kind === 'code' || step.kind === 'recovery' ? 'One more step.' : step.kind === 'recovery-codes' ? 'Keep these safe.'
    : step.kind === 'registered' ? 'Check your inbox.' : register ? 'Your time starts here.' : 'Welcome back.';
  const intro = mode === 'verify-email' ? 'One moment while we confirm the link from your email.' : mode === 'reset-password' ? 'Pick something only you would know.'
    : mode === 'forgot-password' ? 'We will email you a link to reset it.' : step.kind === 'enroll' ? 'Scan the code with an authenticator app, then enter the 6-digit code it shows.'
    : step.kind === 'code' ? 'Enter the 6-digit code from your authenticator app.' : step.kind === 'recovery' ? 'Enter one of your recovery codes instead.'
    : step.kind === 'recovery-codes' ? 'Each code signs you in once if you lose your authenticator. Store them somewhere safe.'
    : step.kind === 'registered' ? 'We sent a verification link. It expires in 15 minutes.' : register ? 'Create your account and start exploring.' : 'Step back into a world where time is everything.';

  return <main className="auth-experience">
    <header className="auth-top">
      <button className="brand-button" onClick={() => go('home')} aria-label="TimeVerse home"><Brand /></button>
      <button className="auth-back" onClick={() => go('home')}><Home size={17} /> Explore TimeVerse</button>
    </header>
    <div className="auth-living-background" aria-hidden="true">
      <div className="auth-back-art" />
      <div className="auth-aurora aurora-one" /><div className="auth-aurora aurora-two" /><div className="auth-aurora aurora-three" />
      <div className="auth-light-loop loop-one"><i /><i /><i /></div>
      <div className="auth-light-loop loop-two"><i /><i /></div>
      <div className="auth-light-loop loop-three"><i /><i /></div>
      <div className="auth-light-loop loop-four"><i /><i /></div>
      {Array.from({ length: 38 }, (_, i) => <span className="auth-background-spark" key={i} style={{ '--mx': ((i * 47 + 9) % 92 + 4) + '%', '--my': ((i * 31 + 7) % 92 + 4) + '%', '--md': -(i * .41) + 's', '--ms': (3 + i % 5) + 'px', '--mt': (4 + i % 5) + 's', '--drift': ((i % 2 ? 1 : -1) * (15 + (i % 4) * 10)) + 'px' } as CSSProperties} />)}
    </div>
    <div className="auth-grid">
      <section className="auth-world" aria-label="TimeVerse: time brings us together">
        <div className="auth-world-glow" aria-hidden="true" />
        <div className="auth-constellation" aria-hidden="true">
          <div className="auth-orbit auth-orbit-outer"><i /><i /><i /></div>
          <div className="auth-orbit auth-orbit-middle"><i /><i /></div>
          <div className="auth-orbit auth-orbit-inner"><i /><i /></div>
          <div className="auth-image-orb"><div className="auth-image-background" /><div className="auth-sand-light" /><div className="auth-image-reflection" /></div>
          {skillImages.map(({ asset }, i) => <div className={'auth-skill auth-skill-' + i} key={asset}><img src={'/assets/art-' + asset + '.webp'} alt="" /></div>)}
          {Array.from({ length: 22 }, (_, i) => <span className="auth-mote" key={i} style={{ '--mx': ((i * 43 + 13) % 96) + '%', '--my': ((i * 29 + 5) % 90) + '%', '--md': -(i * .58) + 's', '--ms': (3 + i % 4) + 'px', '--mt': (6 + i % 6) + 's' } as CSSProperties} />)}
        </div>
        <div className="auth-story">
          <span className="auth-story-mark"><Sparkles size={15} /> ONE HOUR. ENDLESS POSSIBILITIES.</span>
          <h1>Time brings<br />us <em>together.</em></h1>
          <p>Share what you know. Discover what you love.<br className="auth-desktop-break" /> Make every hour count.</p>
        </div>
      </section>
      <section className="auth-form-region" aria-label={title}>
        <div className="auth-form-glow" aria-hidden="true" />
        <div className="auth-form-shell">
          <div className="auth-form">
            <div className="auth-seal" aria-hidden="true"><span /><Hourglass size={31} strokeWidth={1.45} /><i /></div>
            <h2>{title}</h2>
            <p className="auth-intro">{intro}</p>

            {(mode === 'login' || mode === 'register') && step.kind === 'credentials' && <>
              <div className="auth-switch" aria-label="Account mode">
                <button type="button" className={!register ? 'selected' : ''} aria-current={!register ? 'page' : undefined} onClick={() => go('login')}>Sign in</button>
                <button type="button" className={register ? 'selected' : ''} aria-current={register ? 'page' : undefined} onClick={() => go('register')}>Create account</button>
              </div>
              <form onSubmit={submitCredentials} noValidate>
                {register && <div className="auth-two">
                  <Field id="auth-first" label="First name" icon={<UserRound size={19} />}><input id="auth-first" required maxLength={50} autoComplete="given-name" value={first} onChange={e => setFirst(e.target.value)} /></Field>
                  <Field id="auth-last" label="Last name" icon={<UserRound size={19} />}><input id="auth-last" required maxLength={50} autoComplete="family-name" value={last} onChange={e => setLast(e.target.value)} /></Field>
                </div>}
                <Field id="auth-email" label="Email" icon={<Mail size={19} />}><input id="auth-email" required type="email" autoComplete="email" placeholder="you@example.com" value={email} onChange={e => setEmail(e.target.value)} /></Field>
                <Field id="auth-password" label="Password" icon={<LockKeyhole size={19} />}><input id="auth-password" required type="password" minLength={8} maxLength={128} autoComplete={register ? 'new-password' : 'current-password'} value={password} onChange={e => setPassword(e.target.value)} /></Field>
                {register && <>
                  <Field id="auth-confirm" label="Confirm password" icon={<LockKeyhole size={19} />}><input id="auth-confirm" required type="password" minLength={8} maxLength={128} autoComplete="new-password" value={confirm} onChange={e => setConfirm(e.target.value)} /></Field>
                  <Field id="auth-tz" label="Time zone" icon={<Globe size={19} />}><select id="auth-tz" value={timezone} onChange={e => setTimezone(e.target.value)}>{timezones.map(z => <option key={z}>{z}</option>)}</select></Field>
                  <p className="auth-hint">Passwords are 8 to 128 characters.</p>
                </>}
                {error && <Note tone="error">{error}</Note>}
                <button className="auth-submit" type="submit" disabled={busy}><span>{busy ? 'One moment…' : register ? 'Create account' : 'Continue'}</span><Hourglass size={18} /></button>
                {!register && <div className="auth-links">
                  <button type="button" className="auth-link" onClick={() => go('forgot-password')}>Forgot your password?</button>
                  <button type="button" className="auth-link" onClick={resend} disabled={busy || !email.trim()}>Resend the verification email</button>
                </div>}
                {info && <Note tone="ok">{info}</Note>}
              </form>
            </>}

            {step.kind === 'registered' && <>
              <Note tone="ok">Account created for <b>{step.email}</b>. Open the link in the email to verify it, then sign in.</Note>
              {info && <Note tone="ok">{info}</Note>}
              {error && <Note tone="error">{error}</Note>}
              <button className="auth-submit" type="button" onClick={() => { setStep({ kind: 'credentials' }); go('login'); }}><span>Go to sign in</span><Hourglass size={18} /></button>
              <div className="auth-links"><button type="button" className="auth-link" onClick={resend} disabled={busy}>Send the email again</button></div>
            </>}

            {(step.kind === 'code' || step.kind === 'enroll') && <form onSubmit={submitCode} noValidate>
              {step.kind === 'enroll' && <div className="auth-qr">
                <img src={step.qrCode} alt="QR code for your authenticator app" width={176} height={176} />
                <p className="auth-hint">Can’t scan? Enter this key manually:<br /><code>{step.secret}</code></p>
              </div>}
              <Field id="auth-code" label="6-digit code" icon={<KeyRound size={19} />}><input id="auth-code" required inputMode="numeric" pattern="\d{6}" maxLength={6} autoComplete="one-time-code" placeholder="123456" value={code} onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} /></Field>
              {error && <Note tone="error">{error}</Note>}
              <button className="auth-submit" type="submit" disabled={busy || code.length !== 6}><span>{busy ? 'Checking…' : step.kind === 'enroll' ? 'Turn on two-factor' : 'Sign in'}</span><Hourglass size={18} /></button>
              <div className="auth-links">
                {step.kind === 'code' && <button type="button" className="auth-link" onClick={() => { setStep({ kind: 'recovery', challengeToken: step.challengeToken }); setError(''); }}>Use a recovery code instead</button>}
                <button type="button" className="auth-link" onClick={() => { setStep({ kind: 'credentials' }); setError(''); }}>Start over</button>
              </div>
            </form>}

            {step.kind === 'recovery' && <form onSubmit={submitRecovery} noValidate>
              <Field id="auth-recovery" label="Recovery code" icon={<KeyRound size={19} />}><input id="auth-recovery" required maxLength={10} autoComplete="off" placeholder="ABCDEF1234" value={recovery} onChange={e => setRecovery(e.target.value.toUpperCase())} /></Field>
              {error && <Note tone="error">{error}</Note>}
              <button className="auth-submit" type="submit" disabled={busy || recovery.trim().length !== 10}><span>Sign in</span><Hourglass size={18} /></button>
              <div className="auth-links"><button type="button" className="auth-link" onClick={() => { setStep({ kind: 'code', challengeToken: step.challengeToken }); setError(''); }}>Back to the authenticator code</button></div>
            </form>}

            {step.kind === 'recovery-codes' && <>
              <ul className="auth-codes">{step.codes.map(c => <li key={c}><code>{c}</code></li>)}</ul>
              <div className="auth-links"><button type="button" className="auth-link" onClick={() => { navigator.clipboard?.writeText(step.codes.join('\n')).then(() => setCopied(true)).catch(() => undefined); }}>{copied ? <><Check size={15} /> Copied</> : <><Copy size={15} /> Copy all codes</>}</button></div>
              {error && <Note tone="error">{error}</Note>}
              <button className="auth-submit" type="button" disabled={busy} onClick={() => guard(async () => { if (pendingSession) { await session.signIn(pendingSession.user, pendingSession.accessToken); go('home'); } })}><span>I saved them, continue</span><Hourglass size={18} /></button>
            </>}

            {mode === 'forgot-password' && <form onSubmit={submitForgot} noValidate>
              <Field id="auth-email" label="Email" icon={<Mail size={19} />}><input id="auth-email" required type="email" autoComplete="email" value={email} onChange={e => setEmail(e.target.value)} /></Field>
              {error && <Note tone="error">{error}</Note>}{info && <Note tone="ok">{info}</Note>}
              <button className="auth-submit" type="submit" disabled={busy}><span>Send reset link</span><Hourglass size={18} /></button>
              <div className="auth-links"><button type="button" className="auth-link" onClick={() => go('login')}>Back to sign in</button></div>
            </form>}

            {mode === 'reset-password' && <form onSubmit={submitReset} noValidate>
              <Field id="auth-password" label="New password" icon={<LockKeyhole size={19} />}><input id="auth-password" required type="password" minLength={8} maxLength={128} autoComplete="new-password" value={password} onChange={e => setPassword(e.target.value)} /></Field>
              <Field id="auth-confirm" label="Confirm password" icon={<LockKeyhole size={19} />}><input id="auth-confirm" required type="password" minLength={8} maxLength={128} autoComplete="new-password" value={confirm} onChange={e => setConfirm(e.target.value)} /></Field>
              {error && <Note tone="error">{error}</Note>}{info && <Note tone="ok">{info}</Note>}
              <button className="auth-submit" type="submit" disabled={busy || !!info}><span>Save new password</span><Hourglass size={18} /></button>
              <div className="auth-links"><button type="button" className="auth-link" onClick={() => go('login')}>Back to sign in</button></div>
            </form>}

            {mode === 'verify-email' && <>
              {busy && <Note>Verifying…</Note>}
              {info && <Note tone="ok">{info}</Note>}
              {error && <Note tone="error">{error}</Note>}
              <button className="auth-submit" type="button" onClick={() => go('login')}><span>Go to sign in</span><Hourglass size={18} /></button>
            </>}
          </div>
        </div>
        <div className="auth-form-footer">TimeVerse · A community built on time.</div>
      </section>
    </div>
  </main>;
}
