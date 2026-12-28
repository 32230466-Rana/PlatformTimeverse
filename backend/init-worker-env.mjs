// Adds WORKER_DATABASE_URL (the restricted worker login, TV-67) to .env if it is not there yet.
// It never changes or removes an existing line, and the password is a new random secret.
import { appendFileSync, readFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
const file = new URL('../.env', import.meta.url)
const text = readFileSync(file, 'utf8')
if (/^WORKER_DATABASE_URL=/m.test(text)) {
  console.log('WORKER_DATABASE_URL already set')
} else {
  const base = /^DATABASE_URL=postgresql:\/\/tv_runtime:[^@]+@(127\.0\.0\.1:\d+\/timeverse)\s*$/m.exec(text)
  if (!base) throw new Error('DATABASE_URL not in the expected form; set WORKER_DATABASE_URL by hand')
  const line = 'WORKER_DATABASE_URL=postgresql://tv_worker:' + randomBytes(32).toString('hex') + '@' + base[1]
  appendFileSync(file, (text.endsWith('\n') ? '' : '\n') + line + '\n')
  console.log('WORKER_DATABASE_URL added to .env')
}
