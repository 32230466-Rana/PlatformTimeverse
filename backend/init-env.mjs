import {writeFileSync} from 'node:fs'
import {randomBytes} from 'node:crypto'
const secret=()=>randomBytes(32).toString('hex')
writeFileSync(new URL('../.env',import.meta.url),'POSTGRES_PASSWORD='+secret()+'\nDATABASE_URL=postgresql://tv_runtime:'+secret()+'@127.0.0.1:5433/timeverse\nPORT=3100\n',{flag:'wx',mode:0o600})
