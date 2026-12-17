import psycopg2 as pg,subprocess as sp,tempfile,secrets,os,socket,shutil
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
p=Path(__file__).resolve().parents[1]
d=Path(tempfile.mkdtemp(dir=".")).relative_to(Path.cwd()); pwd=secrets.token_hex(24)
(d/'pw').write_text(pwd)
def run(name,*args):
 sp.run([str(Path(os.getenv('PGBIN',r'C:\Program Files\PostgreSQL\17\bin'))/name),'-D',str(d/'data'),*args],check=True,stdout=sp.DEVNULL)
run('initdb','-U','tester','--auth=scram-sha-256','--pwfile='+str(d/'pw'),'--locale=C','-E','UTF8','-N')
with socket.socket() as s:s.bind(('127.0.0.1',0)); port=s.getsockname()[1]
import time
server=sp.Popen([str(Path(os.getenv('PGBIN',r'C:\Program Files\PostgreSQL\17\bin'))/'postgres'),'-D',str(d/'data'),'-h','127.0.0.1','-p',str(port)],stderr=(d/'log').open('w'))
def connect():
 a=pg.connect(host='127.0.0.1',port=port,user='tester',password=pwd,dbname='postgres');a.autocommit=True
 c=a.cursor();c.execute("set search_path=tv,pg_catalog;set statement_timeout='10s'");return c
try:
 for attempt in range(100):
  if server.poll()!=None:raise RuntimeError((d/'log').read_text()[:600])
  try:
   c=connect()
   break
  except pg.OperationalError:time.sleep(.1)
 else:raise RuntimeError('startup timeout')
 c.execute('begin;create schema drawing;set search_path=drawing;'+(p/'erd/01_drawdb_schema.sql').read_text()+'rollback;')
 for f in sorted((p/'migrations').glob('*.sql')):c.execute(f.read_text(encoding='utf-8-sig'))
 c.execute("select contype,count(*) from pg_constraint where connamespace='tv'::regnamespace group by 1 union all select 'i',count(*) from pg_indexes where schemaname='tv' union all select 't',count(*) from pg_trigger where not tgisinternal and tgrelid in(select oid from pg_class where relnamespace='tv'::regnamespace) union all select 'a',count(*) from pg_proc where pronamespace='tv'::regnamespace")
 print(c.fetchall())
 for f in sorted((p/'tests').glob('*tests.sql')):
  print(f.name);c.execute(f.read_text(encoding='utf-8-sig'))
 if (p/'tests/races.py').exists():exec((p/'tests/races.py').read_text())
 c.execute("select book(fixture(5),fixture(31),fixture(1),now()+interval '1 second',fixture(900))")
 c.connection.close()
 run('pg_ctl','-m','fast','-w','stop')
 server.wait(timeout=10)
 time.sleep(1.1)
 server=sp.Popen(server.args,stderr=(d/'restart.log').open('w'))
 for attempt in range(100):
  if server.poll()!=None:raise RuntimeError((d/'log').read_text()[:600])
  try:
   c=connect()
   break
  except pg.OperationalError:time.sleep(.1)
 else:raise RuntimeError('startup timeout')
 for _ in range(2):
  sp.run([str(Path(server.args[0]).parent/'psql'),'-X','-h','127.0.0.1','-p',str(port),'-U','tester','-d','postgres','-v','ON_ERROR_STOP=1','-f',str(p/'worker.sql')],env=dict(os.environ,PGPASSWORD=pwd),check=True,stdout=sp.DEVNULL)
 c.execute("select require((select status='EXPIRED' from bookings where id=fixture(900)) and (select count(*)=1 from wallet_transactions where booking_id=fixture(900) and type='REFUND'),'restart');select reconcile()")
 print('restart and worker replay passed')
finally:
 if server.poll()==None:run('pg_ctl','-m','fast','-w','stop')
 server.wait(timeout=10)
 shutil.rmtree(d)



