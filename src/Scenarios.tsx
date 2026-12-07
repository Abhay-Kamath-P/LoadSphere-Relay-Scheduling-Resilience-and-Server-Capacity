import LiveBurst from './LiveBurst';
import { describeTick, describeRate } from './scenarioNarration';
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { Pause, Play, RotateCcw, SkipForward } from 'lucide-react';

const presets = {
  registration: ['Registration outage','Server 1 fails at tick 3 and recovers at tick 9. Inspect a transfer at displayed tick 04.'],
  steady: ['Steady traffic','Six identical requests arrive one tick apart at two equally fast servers.'],
  mixed: ['Mixed workload','Compare the queues on the slow and fast servers under Least Connections and Weighted Least Load.'],
  capacity: ['Capacity sweep','One server can process 8 work units per tick. Open Capacity sweep to inspect the benchmark.'],
  timing: ['Two-job timing','Two jobs arrive at tick 0 with 3 and 1 work units. The server processes up to 2 units per tick.'],
  recovery: ['Recovery edge case','Follow request #1 through the outage. It waits with 3 units left until server 1 recovers.']
};
export type Preset = keyof typeof presets;
const policies = {rr:'Round Robin',least:'Least Connections',weighted:'Weighted Least Load',adaptive:'Adaptive Priority'};
export type Policy = keyof typeof policies;
type Job = {id:number;state:number;work:number;remaining:number;priority:number;finish:number};
type Event = {kind:string;job:number;server:number;remaining?:number;reason?:string};
type Node = {id:number;capacity:number;state:number;running:number;queue:number[];backlog_work:number};
export type Frame = {tick:number;waiting:number;done:number;nodes:Node[];jobs:Job[];events:Event[]};
export type Sweep = {highest_passing_rate:number;rates:{arrival_rate:number;cohort:number;p95:number|null;deadline_misses:number;preceding_inflight:number;final_inflight:number;passed:boolean}[]};
type Runs = Record<string,{frames:Frame[];sweep?:Sweep}>;
const files = import.meta.glob<Runs>('./scenarios/*.json',{import:'default'});
const states=['Scheduled','Pending','Queued','Running','Complete'];
const eventNames:Record<string,string>={arrival:'Arrived',assign:'Assigned',redistribute:'Transferred out',complete:'Completed',start:'Started',fail:'Failed',recover:'Recovered',scale_up:'Activated',scale_down:'Standby'};

function Flow({frame,previous,ms,inspect,pause}:{pause:()=>void;frame:Frame;previous?:Frame;ms:number;inspect:(id:number)=>void}) {
  const container=useRef<HTMLDivElement>(null);
  const [points,setPoints]=useState<Record<string,{x:number;y:number}>>({});
  const transfers=frame.events.filter(e=>e.kind==='redistribute').map(e=>({
    ...e, destination:frame.events.find(a=>a.kind==='assign' && a.job===e.job)?.server??0
  }));
  for(const e of frame.events){
    if(e.kind==='assign' && previous?.jobs.some(j=>j.id===e.job && j.state===1) && !transfers.some(t=>t.job===e.job)){
      transfers.push({...e,server:0,destination:e.server});
    }
  }
  const [replay,setReplay]=useState(0);
  const [arrived,setArrived]=useState<Set<number>>(()=>new Set());
  const [reducedMotion,setReducedMotion]=useState(()=>window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  useEffect(()=>{
    const query=window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync=()=>setReducedMotion(query.matches);
    query.addEventListener('change',sync);
    sync();
    return ()=>query.removeEventListener('change',sync);
  },[]);
  function arrive(id:number){
    setArrived(ids=>new Set(ids).add(id));
  }
  function slots(node:number){
    const items=transfers.filter(t=>t.server===node || t.destination===node);
    if(!items.length)return null;
    return <div className="handoff-slots">{items.map(t=>{
      const leaving=t.server===node;
      return <span key={t.job} className="handoff-slot" data-anchor={(leaving?'out':'in')+t.job}
        aria-label={(leaving?'Departure':'Arrival')+' slot for request '+t.job}>#{t.job}</span>;
    })}</div>;
  }
  const moved=new Set(transfers.map(t=>t.job));
  const assignments=frame.events.filter(e=>e.kind==='assign' && !moved.has(e.job));
  const inFlight=new Set(frame.events.filter(e=>e.kind==='assign' && !reducedMotion && !arrived.has(e.job)).map(e=>e.job));
  const pending=frame.jobs.filter(j=>j.state===1);
  useLayoutEffect(()=>{
    const root=container.current;
    if(!root)return;
    function measure(){
      if(!root)return;
      const origin=root.getBoundingClientRect();
      const next:typeof points={};
      for(const el of root.querySelectorAll<HTMLElement>('[data-anchor]')){
        const box=el.getBoundingClientRect(),id=el.dataset.anchor!;
        next[id]={x:(id==='0'?box.right:box.left+box.width/2)-origin.left,y:box.top+box.height/2-origin.top};
      }
      setPoints(next);
    }
    measure();
    const observer=new ResizeObserver(measure);
    observer.observe(root);
    root.querySelectorAll('[data-anchor]').forEach(el=>observer.observe(el));
    return ()=>observer.disconnect();
  },[frame]);
  return <><div className="scenario-flow" ref={container}><div data-anchor="0" className="flow-source">LoadSphere
    {slots(0)}{!!pending.length&&<small className="pending-jobs">Waiting: {pending.map(j=>'#'+j.id).join(', ')}</small>}</div>
    <div>{frame.nodes.map(n=>{
      const queue=n.queue.filter(id=>!inFlight.has(id));
      return <div className="scenario-lane" key={n.id}>
      <div className="track">{assignments.filter(e=>e.server===n.id).map((e,i)=><button key={frame.tick+'-'+e.job} className="scenario-packet" onAnimationEnd={()=>arrive(e.job)} onClick={()=>inspect(e.job)} title={'Inspect request #'+e.job}
        style={{'--travel':ms*.68+'ms',animationDelay:Math.min(i*75,ms*.2)+'ms'} as CSSProperties}>#{e.job}</button>)}</div>
      <div data-anchor={n.id} className={'sim-node state-'+n.state}><b>Server {n.id}</b><span>{['Active','Standby','Failed'][n.state]}</span>
      <small>{n.capacity} work/tick · {n.backlog_work} work left</small>
      <small>Running {n.running && !inFlight.has(n.running)?'#'+n.running:'—'} · Queue {queue.length?queue.map(id=>'#'+id).join(', '):'—'}</small>{slots(n.id)}</div>
    </div>;})}</div>
    {transfers.map((t,i)=>{
      const from=points['out'+t.job],to=points['in'+t.job],hub=points[0];
      if(!from || !to || !hub)return null;
      const lane=hub.x+(from.x-hub.x)*(.27+.10*(i%3));
      const path=`M ${from.x} ${from.y} L ${lane} ${from.y} L ${lane} ${to.y} L ${to.x} ${to.y}`;
      return <div className="transfer-overlay" key={frame.tick+'-'+t.job+'-'+replay} aria-hidden="true">
        <svg width="100%" height="100%"><path d={path} fill="none" stroke="#ffbd76" strokeDasharray="4 5" opacity=".45"/></svg>
        <span className="transfer-token" onAnimationEnd={()=>arrive(t.job)} style={{offsetPath:`path('${path}')`,animationDuration:ms*.72+'ms',animationDelay:ms*.22*i/Math.max(1,transfers.length-1)+'ms'}}>#{t.job}</span>
      </div>;
    })}</div>
    {!!transfers.length&&<div className="transfer-summary"><button className="secondary" onClick={()=>{pause();setArrived(ids=>new Set([...ids].filter(id=>!moved.has(id))));setReplay(v=>v+1);}}>Replay transfer</button>{transfers.map(t=><button key={t.job} className="link-btn" onClick={()=>inspect(t.job)}>
      #{t.job} · {t.server?'Server '+t.server:'Waiting queue'} → {t.destination?'Server '+t.destination:'Waiting queue'} · {t.remaining} work left
    </button>)}</div>}</>;
}
export default function Scenarios(){
  const [live,setLive]=useState(window.location.hash==='#live');
  const [name,setName]=useState<Preset>('registration'),[policy,setPolicy]=useState<Policy>('rr'),[scaling,setScaling]=useState(true);
  const [ms,setMs]=useState(2400),[playing,play]=useState(false),[index,seek]=useState(0),[selected,inspect]=useState(1);
  const [tab,setTab]=useState('simulation'),[loaded,load]=useState<{name:Preset;runs:Runs}>(),[error,setError]=useState('');
  useEffect(()=>{
    let alive=true;
    setError('');
    files['./scenarios/'+name+'.json']().then(runs=>{if(alive)load({name,runs});}).catch(()=>{if(alive)setError('Scenario data could not be loaded. Refresh to retry.');});
    return ()=>{alive=false;};
  },[name]);
  const run=loaded?.name===name?loaded.runs[policy+(name==='registration'&&scaling?'1':'0')]:undefined;
  const frame=run?.frames[index],last=(run?.frames.length??1)-1;
  useEffect(()=>{
    if(!playing || !run)return;
    if(index>=last){play(false);return;}
    const timer=setTimeout(()=>seek(index+1),ms);
    return ()=>clearTimeout(timer);
  },[playing,run,index,last,ms]);
  function reset(){play(false);seek(0);inspect(1);}
  const job=frame?.jobs.find(j=>j.id===selected);
  const selector=<label>Scenario<select value={live?'live':name} onChange={e=>{
    const value=e.target.value;
    reset();
    setLive(value==='live');
    if(value!=='live')setName(value as Preset);
    setTab('simulation');
    if(window.location.hash==='#live')window.history.replaceState(null,'',window.location.pathname+window.location.search);
  }}>
    {Object.entries(presets).map(([key,[title]])=><option key={key} value={key}>{title}</option>)}
    <option value="live">Live request burst</option>
  </select></label>;
  return <><div className="heading"><div><small>SIMULATION</small><h1>Scenario lab</h1></div>
    {!live && <b className="tick">Tick {String(frame?.tick??0).padStart(2,'0')}</b>}</div>
    {live?<LiveBurst selector={selector}/>:<div className="dashboard-layout">
    <aside className="settings-panel" aria-label="Scenario controls">
    {selector}
    <label>Routing policy<select value={policy} onChange={e=>{reset();setPolicy(e.target.value as Policy);}}>{Object.entries(policies).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
    <label>Playback speed<select value={ms} onChange={e=>setMs(+e.target.value)}><option value="900">Normal · 0.9 s/tick</option><option value="2400">Slow · 2.4 s/tick</option><option value="5000">Very slow · 5 s/tick</option></select></label>
    {name==='registration'&&<label><span>Auto-scaling</span><input type="checkbox" checked={scaling} onChange={e=>{reset();setScaling(e.target.checked);}}/></label>}
    {job && frame && tab==='simulation' && <label>Inspect request<select aria-label="Inspect request" value={selected} onChange={e=>inspect(+e.target.value)}>{frame.jobs.map(j=><option key={j.id} value={j.id}>Request #{j.id}</option>)}</select></label>}
    <p>{presets[name][1]}</p>
    {name==='capacity'&&<div className="sim-tabs">{['simulation','capacity sweep'].map(t=><button className={t===tab?'':'secondary'} key={t} onClick={()=>setTab(t)}>{t==='simulation'?'Simulation':'Capacity sweep'}</button>)}</div>}
    </aside>
    <div className="dashboard-content">
    {!frame?<p role="status">{error||'Loading scenario…'}</p>:tab==='capacity sweep'&&run?.sweep?<section><h2>Capacity sweep</h2><p>Highest passing rate: <b>{run.sweep.highest_passing_rate} request per tick</b>. Each rate runs for 20 ticks with a 10-tick latency target.</p>
    <div className="scroll"><table><thead><tr>{['Requests/tick','P95 latency','Deadline misses','Mean inflight (previous → final)','Result'].map(t=><th key={t}>{t}</th>)}</tr></thead><tbody>{run.sweep.rates.map(r=><tr key={r.arrival_rate}><td>{r.arrival_rate}</td><td>{r.p95??'—'}</td><td>{r.deadline_misses}</td><td>{r.preceding_inflight} → {r.final_inflight}</td><td className="sweep-explanation">{describeRate(r)}</td></tr>)}</tbody></table></div><p>Passing requires P95 latency ≤ 10 ticks, at most 1% deadline misses, and mean inflight growth of at most one request.</p></section>:<>
    <section><div className="playbar"><button disabled={!last} onClick={()=>{if(index===last)seek(0);play(!playing);}}>{playing?<Pause size={15}/>:<Play size={15}/>} {playing?'Pause':index===last?'Replay':'Play'}</button>
    <button className="secondary" disabled={index>=last} onClick={()=>{play(false);seek(index+1);}}><SkipForward size={15}/> Step</button><button className="secondary" onClick={reset}><RotateCcw size={15}/> Reset</button>
    <span>{frame.waiting} waiting · {frame.done}/{frame.jobs.length} complete</span></div>
    <Flow key={name+policy+scaling+frame.tick} pause={()=>play(false)} previous={run?.frames[index-1]} frame={frame} ms={ms} inspect={inspect}/>
    {last>0&&<label className="scrubber">Tick {index} / {last}<input aria-label="Displayed tick" type="range" min="0" max={last} value={index} onChange={e=>{play(false);seek(+e.target.value);}}/></label>}
    <aside className="tick-narration" aria-live={playing?"off":"polite"}><h3>{index?'What happened during tick '+(index-1):'Before the first tick'}</h3>
    {describeTick(name,policy,scaling,frame,run?.frames[index-1]).map(line=><p key={line}>{line}</p>)}</aside>
    </section>
    <div className="charts"><section><h2>Tick events</h2><p>{index?'Events processed during tick '+(index-1):'Initial state before tick 0'}</p>
    {frame.events.map((e,i)=><div key={i} className="event-row"><b>{eventNames[e.kind]??e.kind}</b>{e.job>0&&<button className="link-btn" onClick={()=>inspect(e.job)}>#{e.job}</button>}<span>{e.server?'Server '+e.server:''} {e.remaining!==undefined?' · '+e.remaining+' units left':''}</span></div>)}
    {!frame.events.length&&<span className="muted">{name==='capacity'?'Open Capacity sweep for the benchmark results.':'No events at this tick.'}</span>}</section>
    <section><h2>Request inspector</h2>{job?<>
    <b>Request #{job.id} · {states[job.state]}</b><p>{job.remaining} of {job.work} work units remaining · {['Low','Normal','High'][job.priority]} priority</p>{job.finish>=0&&<b>Completed at tick {job.finish}</b>}</>:<p>No requests in the base scenario.</p>}</section></div></>}
  </div></div>}</>;
}

