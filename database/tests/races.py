import threading
def race(queries,expected):
 barrier=threading.Barrier(2,timeout=8)
 def execute(q):
  cur=connect()
  try:
   barrier.wait()
   cur.execute(q)
   return 'ok'
  except pg.Error as e:return e.diag.message_primary
  finally:cur.connection.close()
 with ThreadPoolExecutor(2) as ex:result=list(ex.map(execute,queries))
 if sorted(result)!=sorted(expected):raise RuntimeError(result)
 print(result)
race(['select reserve(8,1,60,301)','select reserve(8,1,62,302)'],['ok','insufficient'])
race(['select reserve(9,1,68,303)','select reserve(1,2,68,304)'],['ok','overlap'])
c.execute('select past(305,3)')
race(["select act(fixture(4),fixture(305),'report','issue')","select act(null,fixture(305),'tick')"],['ok','ok'])
c.execute("select require((select status='FROZEN' from credit_reservations where booking_id=fixture(305)),'freeze');select reconcile()")
c.execute("select past(306,25); update bookings set provider_completed_at=end_at+interval '1 minute' where id=fixture(306)")
race(["select act(fixture(4),fixture(306),'report','late')","select act(null,fixture(306),'tick')"],['window','ok'])
c.execute("select require((select status='RELEASED' from credit_reservations where booking_id=fixture(306)),'release');select reconcile()")
c.execute("select wish(fixture(3),fixture(20),'race','pool',100)")
wid=c.fetchone()[0]
c.execute("select donate(fixture(1),%s,100,fixture(307))",(wid,))
race([f"select reserve(3,1,{h},{h+300},'{wid}')" for h in [77,78]],['ok','wish unavailable'])
c.execute('select reconcile()')
import runpy
purge=runpy.run_path(str(p/'retention.py'))['purge']
conn=connect().connection
conn.autocommit=False
deleted=[]
def remove(key):
 deleted.append(key)
 return True
if purge(conn,remove)!=0:raise RuntimeError('early cleanup')
c.execute("update report_attachments set delete_after=now()-interval '1 hour' where storage_key='test-key'")
try:purge(conn,lambda key:False)
except RuntimeError:pass
else:raise RuntimeError('failure swallowed')
if purge(conn,remove)!=1 or purge(conn,remove)!=0 or deleted!=['test-key']:raise RuntimeError('cleanup retry')
conn.close()
print('mock retention passed')
