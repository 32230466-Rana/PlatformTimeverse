import type {CSSProperties} from 'react';
import './atmosphere.css';

type Kind = 'petal' | 'leaf' | 'mote';

/** A decorative garden-wide particle field, independent of the living tree.
 * Staggered phases give continuous motion without visible resets.
 */
export default function PageAtmosphere(){
  return <div className="garden-atmosphere" aria-hidden="true">
    {Array.from({length:92},(_,i)=>{
      const kind:Kind=i<40?(i%4===0?'leaf':'petal'):'mote';
      const near=i%6===0;
      const far=i%5===0&&!near;
      const edge=kind!=='mote'&&near;
      const x=edge?(Math.floor(i/6)%2===0?4+(i%5)*2:96-(i%5)*2):6+(i*37.73)%88;
      const size=kind==='mote'?(near?5:2+i%3):near?20+i%5:far?7+i%4:11+i%5;
      return <span className={'garden-air-track air-'+kind+(near?' air-near':'')+(far?' air-far':'')} key={i} style={{
        '--air-x':x+'%',
        '--air-size':size+'px',
        '--air-duration':(kind==='mote'?7+i%9*1.3:12+i%8*1.5)+'s',
        '--air-delay':-(i*2.371)+'s',
        '--air-drift':((i%2?1:-1)*(18+i%5*7))+'px',
        '--air-spin':(i%2?1:-1)*(70+i%6*28)+'deg',
        '--air-alpha':kind==='mote'?(near?.9:.72):far?.42:near?.78:.68,
        '--air-flutter-delay':-(i%9*.7)+'s',
      } as CSSProperties}><i className="garden-air-particle"/></span>
    })}
    {Array.from({length:10},(_,i)=><span className="garden-meteor" key={'streak-'+i} style={{
      '--meteor-x':(18+(i*37.91)%80)+'%',
      '--meteor-length':(75+i%5*21)+'px',
      '--meteor-duration':(7.5+i%4*1.4)+'s',
      '--meteor-delay':-(i*1.73)+'s',
      '--meteor-width':(i%3===0?3:2)+'px',
    } as CSSProperties}><i/></span>)}
    {Array.from({length:6},(_,i)=><span className={'garden-roaming-butterfly roaming-'+i} key={'butterfly-'+i} style={{
      '--roam-x':(9+(i*26.7)%70)+'%',
      '--roam-y':(16+(i*17.8)%59)+'%',
      '--roam-dx':(i%2===0?14:-12)+'%',
      '--roam-dy':(i%3===0?20:-15)+'%',
      '--roam-duration':(15+i*1.8)+'s',
      '--roam-delay':-(i*4.5)+'s',
      '--roam-scale':(.75+i%3*.22),
    } as CSSProperties}>
      <span className="roaming-wing-body"><span className="butterfly"><i className="wing wing-l"/><i className="wing wing-r"/><b/></span></span>
    </span>)}
  </div>
}
