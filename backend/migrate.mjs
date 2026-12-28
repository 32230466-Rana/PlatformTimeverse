import pg from 'pg'
import {readFileSync,readdirSync} from 'node:fs'
import {createHash,randomBytes} from 'node:crypto'
const fail = message => { throw new Error(message) }
const port = process.env.TV_ISOLATED_PORT || '5433'
const url = new URL(process.env.DATABASE_URL)
if(url.hostname!=='127.0.0.1'||url.port!==port||url.pathname!=='/timeverse'||url.username!=='tv_runtime'||!url.password||url.search||!process.env.POSTGRES_PASSWORD) fail('Unexpected development configuration')
const config={host:'127.0.0.1',port:Number(port),user:'tv_owner',password:process.env.POSTGRES_PASSWORD,connectionTimeoutMillis:4000}
const dir=new URL('../database/migrations/',import.meta.url)
const files=readdirSync(dir).filter(n=>n.endsWith('.sql')).sort()
if(files.length<10||files.some((n,i)=>!n.startsWith(String(i+1).padStart(3,'0')+'_'))) {
 fail('Unexpected migration set');
}
const plans=files.map(name=>{
 const sql=readFileSync(new URL(name,dir),'utf8')
 // Line endings differ between checkouts (LF in git, CRLF with autocrlf), so a history row is accepted when it
 // matches the file's raw bytes (how older runners stored it), its LF form or its CRLF form. Any other change
 // to the SQL changes all three. New rows store the LF form, which is the same on every machine.
 const lf=sql.replace(/\r\n/g,'\n')
 const sha=text=>createHash('sha256').update(text).digest('hex')
 return {name,sql,hash:sha(lf),accepted:new Set([sha(sql),sha(lf),sha(lf.replace(/\n/g,'\r\n'))])}
})
const expected = plans.flatMap(x =>
  [...x.sql.matchAll(/CREATE TABLE (?:tv\.)?(\w+) /g)]
    .map(m => m[1])
).sort()
const db=new pg.Client({...config,database:'timeverse'})
const rows=async(sql,params=[])=>(await db.query(sql,params)).rows
async function run(){
 const admin=new pg.Client({...config,database:'postgres'})
 try{
  await admin.connect()
  const names=(await admin.query('SELECT datname FROM pg_database WHERE NOT datistemplate')).rows.map(x=>x.datname)
  console.log('Databases on selected instance:',names)
  if(!names.includes('timeverse')) await admin.query('CREATE DATABASE timeverse')
 }finally{await admin.end()}
 await db.connect()
 await db.query("BEGIN; SET LOCAL lock_timeout='10s'; SELECT pg_advisory_xact_lock(261740)")
 const schemas=(await rows("select nspname from pg_namespace where nspname not like 'pg_%' and nspname not in ('public','information_schema')")).map(x=>x.nspname)
 const installed=schemas.includes('tv_meta')
  if(!installed){
  if(schemas.length||(await rows("SELECT FROM pg_class WHERE relnamespace='public'::regnamespace UNION ALL SELECT FROM pg_proc WHERE pronamespace='public'::regnamespace UNION ALL SELECT FROM pg_type WHERE typnamespace='public'::regnamespace")).length) fail('Nonempty database without migration history')

  if((await rows("select from pg_roles where rolname='tv_runtime'")).length) fail('Role already exists, inspect ownership')

  // Generate a SCRAM verifier locally.
  const {pbkdf2Sync,createHmac}=await import('node:crypto')
  const salt=randomBytes(16), key=pbkdf2Sync(url.password,salt,4096,32,'sha256')
  const h=s=>createHmac('sha256',key).update(s).digest()
  const verifier='SCRAM-SHA-256$4096:'+salt.toString('base64')+'$'+createHash('sha256').update(h('Client Key')).digest('base64')+':'+h('Server Key').toString('base64')

  // Create runtime role before applying migrations.
  await db.query("CREATE ROLE tv_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD '"+verifier+"'")

  await db.query("CREATE SCHEMA tv_meta; CREATE TABLE tv_meta.migrations(name text primary key, sha256 text not null, applied_at timestamptz not null default clock_timestamp())")

  for(const x of plans){
    await db.query(x.sql)
    await db.query('insert into tv_meta.migrations(name,sha256) values($1,$2)',[x.name,x.hash])
    console.log('Staged',x.name)
  }

  await db.query("GRANT USAGE ON SCHEMA tv TO tv_runtime; ALTER ROLE tv_runtime IN DATABASE timeverse SET search_path=pg_catalog,tv")
 }else{
  const history=await rows('select * from tv_meta.migrations order by name')

  if(
    history.length>plans.length ||
    history.some((h,i)=>h.name!==plans[i].name||!plans[i].accepted.has(h.sha256))
  ) {
    fail('Migration drift or incomplete history')
  }

  for(const x of plans.slice(history.length)){
    await db.query(x.sql)
    await db.query(
      'insert into tv_meta.migrations(name,sha256) values($1,$2)',
      [x.name,x.hash]
    )
    console.log('Staged',x.name)
  }
}
 if(process.env.WORKER_DATABASE_URL){
  const w=new URL(process.env.WORKER_DATABASE_URL)
  if(w.hostname!=='127.0.0.1'||w.port!==port||w.pathname!=='/timeverse'||w.username!=='tv_worker'||!w.password||w.search) fail('Unexpected worker configuration')
  const {pbkdf2Sync,createHmac,createHash}=await import('node:crypto')
  const salt=randomBytes(16), key=pbkdf2Sync(w.password,salt,4096,32,'sha256')
  const h=s=>createHmac('sha256',key).update(s).digest()
  const verifier='SCRAM-SHA-256$4096:'+salt.toString('base64')+'$'+createHash('sha256').update(h('Client Key')).digest('base64')+':'+h('Server Key').toString('base64')
  await db.query("ALTER ROLE tv_worker LOGIN PASSWORD '"+verifier+"'")
  console.log('Worker login enabled')
 } else console.log('WORKER_DATABASE_URL not set: tv_worker stays NOLOGIN')
 const actual=(await rows("select tablename from pg_tables where schemaname='tv' order by tablename")).map(x=>x.tablename).sort()
 if(actual.length!==29||actual.join()!=expected.join()) fail('Unexpected tables')
 const counts=Object.fromEntries((await rows("select contype::text as kind,count(*)::int as n from pg_constraint where connamespace='tv'::regnamespace and convalidated group by 1 union all select 'indexes',count(*) from pg_indexes where schemaname='tv' union all select 'triggers',count(*) from pg_trigger where not tgisinternal and tgenabled<>'D' and tgrelid in(select oid from pg_class where relnamespace='tv'::regnamespace) union all select 'functions',count(*) from pg_proc where pronamespace='tv'::regnamespace union all select 'columns',count(*) from information_schema.columns where table_schema='tv'")).map(x=>[x.kind,Number(x.n)]))
 for(const [k,n] of Object.entries({p:29,u:16,f:44,c:49,x:1,indexes:84,functions:137,triggers:31,columns:228})) if(counts[k]!==n) fail('Mismatch '+k)
 const tiers=await rows("select min_hours_before h,penalty_percentage p from tv.cancellation_policies c join tv.cancellation_policy_versions v on c.version_id=v.id where v.version=1 and grace_period_minutes=10 and grace_min_hours_before=24 order by h desc")
 if(tiers.map(t=>t.h+'='+t.p).join()!=='48=10,24=25,12=50,7=75,0=100')fail('Seed mismatch')
 await db.query('COMMIT')
 console.log(installed?'Verified migrations':'Committed migrations', {
  migrations: plans.length,
  tables: actual.length,
  counts,
  tiers
})
}
run().catch(e=>{
  console.error('Migration stopped',e.code||e.message.slice(0,65))
  process.exitCode=1
}).finally(()=>db.end())

