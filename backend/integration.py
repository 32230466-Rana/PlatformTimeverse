from pathlib import Path
import os,subprocess as sp,secrets,socket,tempfile,time
binpath=Path(os.environ.get('PGBIN',r'C:\Program Files\PostgreSQL\17\bin'))
with tempfile.TemporaryDirectory(dir='.') as directory:
 d=Path(directory).relative_to(Path.cwd()) if Path(directory).is_absolute() else Path(directory)
 password=secrets.token_hex(32)
 (d/'pw').write_text(password)
 with socket.socket() as s:
  s.bind(('127.0.0.1',0))
  port=str(s.getsockname()[1])
 def run(cmd,**kw):sp.run(cmd,check=True,**kw)
 data=str(d/'data')
 run([binpath/'initdb','-D',data,'--locale=C','-E','UTF8','-N','-U','tv_owner','--auth=scram-sha-256','--pwfile='+str(d/'pw')],stdout=sp.DEVNULL)
 server=sp.Popen([binpath/'postgres','-D',data,'-h','127.0.0.1','-p',port],stderr=(d/'log').open('w'))
 try:
  for i in range(100):
   if server.poll()!=None:raise RuntimeError('test server failed')
   try:
    socket.create_connection(('127.0.0.1',int(port)),timeout=.2).close()
    break
   except OSError:time.sleep(.1)
  else:raise RuntimeError('timeout')
  env=dict(os.environ,TV_ISOLATED_PORT=port,POSTGRES_PASSWORD=password,DATABASE_URL='postgresql://tv_runtime:'+secrets.token_hex(32)+'@127.0.0.1:'+port+'/timeverse')
  for script in [['migrate.mjs'],['migrate.mjs'],['server.ts','--test']]:
   run(['node',*script],env=env,cwd=Path(__file__).resolve().parent)
 finally:
  if server.poll()==None:run([binpath/'pg_ctl','-D',data,'-m','fast','-w','stop'])
  server.wait(timeout=10)
