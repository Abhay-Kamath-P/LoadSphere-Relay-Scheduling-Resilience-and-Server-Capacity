import { useEffect, useRef, useState, type CSSProperties } from 'react';

export type Dispatch = {seq:number; id:number; server:string};
type Node = {id:string; healthy:boolean; active:number};
type Packet = Dispatch & {expires:number; delay:number; travel:number};
const inks = ['#a69aff','#4dd8bd','#ffc57c'];
const rows = [42,110,178];

export default function RoutingMap({nodes, events, online}: {nodes:Node[]; events?:Dispatch[]; online:boolean}) {
  const [travel,setTravel]=useState(850);
  const [packets,setPackets]=useState<Packet[]>([]);
  const cursor=useRef<number | null>(null);
  useEffect(()=>{
    if(!events || !online){cursor.current=null;setPackets([]);return;}
    const latest=events.at(-1)?.seq??0;
    const previous=cursor.current;
    cursor.current=latest;
    if(previous===null || latest<previous){setPackets([]);return;}
    const fresh=events.filter(e=>e.seq>previous);
    const now=Date.now();
    setPackets(old=>[...old.filter(p=>p.expires>now), ...fresh.map((e,i)=>{
      const delay=i*340/Math.max(1,fresh.length);
      return {...e,delay,travel,expires:now+delay+travel+100};
    })]);
  },[events,online,travel]);
  return <section className="routing-map"><div className="playbar"><h2>Live request flow</h2><label>Animation speed <select value={travel} onChange={e=>setTravel(+e.target.value)}><option value="850">Normal</option><option value="2400">Slow</option><option value="5000">Very slow</option></select></label></div><p>Each moving dot follows a request assigned by the balancer.</p>
    <svg viewBox="0 0 660 220" role="img" aria-label="Request paths from the client through LoadSphere to the backend servers">
      <path d="M92 110 H266" className="route-line"/>
      {nodes.map((n,i)=><g key={n.id}>
        <path d={`M266 110 L516 ${rows[i]}`} className="route-line" style={{stroke:n.healthy?inks[i]:'#70728b',strokeDasharray:n.healthy?undefined:'5 5'}}/>
        <rect x="506" y={rows[i]-26} width="146" height="52" rx="10" fill="#302f4f"/>
        <circle cx="522" cy={rows[i]-4} r="4" fill={n.healthy?inks[i]:'#9695aa'}/>
        <text x="535" y={rows[i]} className="map-name">Node {n.id}</text>
        <text x="535" y={rows[i]+16} className="map-detail">{online?(n.healthy?'Healthy':'Unavailable'):'Last seen'} · {n.active} active</text>
      </g>)}
      <circle cx="92" cy="110" r="9" fill="#c7c0ff"/><text x="92" y="143" textAnchor="middle" className="map-name">Client</text>
      <circle cx="266" cy="110" r="16" fill="#6556bf" stroke="#c9c0ff" strokeWidth="2"/><text x="266" y="151" textAnchor="middle" className="map-name">LoadSphere</text>
      {online && packets.map(p=>{
        const i=nodes.findIndex(n=>n.id===p.server);
        if(i<0)return null;
        return <circle key={p.seq} cx="92" cy="110" r="4.5" fill={inks[i]} className="packet" style={{'--dy':(rows[i]-110)+'px',animationDelay:p.delay+'ms',animationDuration:p.travel+'ms'} as CSSProperties}><title>Request #{p.id} to node {p.server}</title></circle>;
      })}
    </svg></section>;
}
