// Drives the real API like a client would: register -> verify (token from the backend log) -> login -> 2FA enroll/confirm.
import { readFileSync, writeFileSync } from 'node:fs';
import { generate } from '../../backend/node_modules/otplib/dist/index.js';
const code = async (secret) => generate({ secret, algorithm: 'sha1', digits: 6, period: 30 });
const BASE = process.env.BASE || 'http://127.0.0.1:3100';
const LOG = process.env.LOG || '../../backend.log';
const j = async (path, { method = 'GET', body, token, headers = {}, cookie } = {}) => {
  const res = await fetch(BASE + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}), ...(cookie ? { cookie } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, setCookie: res.headers.get('set-cookie') };
};
export async function createUser(email, first, last, password = 'password123') {
  const reg = await j('/api/auth/register', { method: 'POST', body: { email, password, firstName: first, lastName: last, timezone: 'Asia/Beirut' } });
  if (reg.status !== 201) throw new Error('register ' + JSON.stringify(reg.data));
  const log = readFileSync(LOG, 'utf8'); const idx = log.lastIndexOf('[AUTH EMAIL] To: ' + email);
  const m = /verify-email\?token=([^\s]+)/.exec(log.slice(idx)); if (!m) throw new Error('no verify link');
  const v = await j('/api/auth/verify-email', { method: 'POST', body: { token: decodeURIComponent(m[1]) } });
  if (v.status !== 200) throw new Error('verify ' + JSON.stringify(v.data));
  const login = await j('/api/auth/login', { method: 'POST', body: { email, password } });
  if (login.data.stage !== '2fa-enrollment-required') throw new Error('stage ' + JSON.stringify(login.data));
  const en = await j('/api/auth/2fa/enroll', { method: 'POST', body: { challengeToken: login.data.challengeToken } });
  const otp = await code(en.data.secret);
  const c = await j('/api/auth/2fa/confirm', { method: 'POST', body: { challengeToken: en.data.challengeToken, code: otp } });
  if (c.status !== 200) throw new Error('confirm ' + JSON.stringify(c.data));
  return { id: reg.data.userId, email, password, secret: en.data.secret, token: c.data.accessToken, recovery: c.data.recoveryCodes, cookie: c.setCookie };
}
// A TOTP code works once per 30-second step, so a second sign-in in the same step waits for the next one.
export async function signIn(u) {
  const login = await j('/api/auth/login', { method: 'POST', body: { email: u.email, password: u.password } });
  let challenge = login.data.challengeToken;
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await j('/api/auth/2fa/verify', { method: 'POST', body: { challengeToken: challenge, code: await code(u.secret) } });
    if (r.status === 200) return r.data.accessToken;
    if (!r.data.challengeToken) throw new Error('verify2fa ' + JSON.stringify(r.data));
    challenge = r.data.challengeToken;
    await new Promise(res => setTimeout(res, (31 - (Math.floor(Date.now() / 1000) % 30)) * 1000));
  }
  throw new Error('verify2fa failed');
}
export const api = j;
export const totp = code;
if (import.meta.url === 'file://' + process.argv[1]) {
  const users = {};
  for (const [k, e, f, l] of [['maya', 'maya2@example.com', 'Maya', 'Khoury'], ['hassan', 'hassan@example.com', 'Hassan', 'Kanaan'], ['jineen', 'jineen@example.com', 'Jineen', 'Aoun'], ['admin', 'admin@example.com', 'Rana', 'Admin']]) {
    users[k] = await createUser(e, f, l); console.log('user', k, users[k].id);
  }
  writeFileSync('./users.json', JSON.stringify(users, null, 2));
}
