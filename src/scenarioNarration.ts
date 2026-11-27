import type { Frame, Policy, Preset, Sweep } from './Scenarios';

const openings: Record<Preset, string> = {
  registration: 'Servers 1 and 2 accept registrations. Server 3 starts on standby.',
  steady: 'Two servers each process 2 units per tick. One 3-unit request will arrive each tick for six ticks.',
  mixed: 'Server 1 processes 1 unit per tick and Server 2 processes 4. The first burst includes a 20-unit request and two shorter jobs.',
  capacity: 'One server has 8 units of capacity per tick and auto-scaling is off. Open Capacity sweep to see how the queue responds as arrivals increase.',
  timing: 'Both requests arrive at tick 0. Each tick the server works on one request, up to 2 units. Spare capacity does not carry over to the next request.',
  recovery: 'Request #1 needs 5 units. Server 1 can process 2 each tick, and there is no backup server.'
};
const rules: Record<Policy,string> = {
  rr:'it was next in the active-server rotation',
  least:'it had the fewest unfinished requests when this assignment was made',
  weighted:'the scheduler projected the earliest finish there from remaining work and server speed',
  adaptive:'the scheduler projected the earliest finish there after accounting for priority in the queue'
};
const ids=(values:number[])=>values.map(id=>'#'+id).join(', ');

export function describeTick(name:Preset, policy:Policy, scaling:boolean, frame:Frame, previous?:Frame):string[] {
  if(!previous) return [openings[name]+(name==='registration'?(scaling?' Auto-scaling can activate Server 3 when work builds up.':' Auto-scaling is off, so Server 3 stays on standby.'):'')];
  const lines:string[]=[];
  const events=(kind:string)=>frame.events.filter(e=>e.kind===kind);
  const moves=events('redistribute'), assigned=events('assign');
  for(const e of events('fail')) lines.push('Server '+e.server+' failed during tick '+previous.tick+'.');
  for(const e of events('recover')) lines.push('Server '+e.server+' recovered and can accept work again.');
  for(const e of events('scale_up')) lines.push('Auto-scaling activated standby Server '+e.server+' to handle the backlog.');
  for(const e of events('scale_down')) lines.push('Auto-scaling returned idle Server '+e.server+' to standby.');
  for(const e of moves){
    const next=assigned.find(a=>a.job===e.job);
    lines.push('Request #'+e.job+' left Server '+e.server+' with '+e.remaining+' units remaining. '+(next?'Server '+next.server+' took over that remaining work.':'It entered the waiting queue until a server becomes available.'));
  }
  const arrivals=events('arrival');
  if(arrivals.length) lines.push((arrivals.length===1?'Request ':'Requests ')+ids(arrivals.map(e=>e.job))+' arrived.');
  const example=assigned.find(e=>!moves.some(m=>m.job===e.job));
  if(example)lines.push('Request #'+example.job+' went to Server '+example.server+' because '+rules[policy]+'.');
  const completions=events('complete');
  if(completions.length)lines.push((completions.length===1?'Request ':'Requests ')+ids(completions.map(e=>e.job))+' finished at tick '+frame.tick+'.');
  const running=frame.jobs.find(j=>j.state===3 && previous.jobs.find(old=>old.id===j.id)!.remaining>j.remaining);
  if(running){
    const before=previous.jobs.find(j=>j.id===running.id)!;
    lines.push('Server '+frame.nodes.find(n=>n.running===running.id)?.id+' processed '+(before.remaining-running.remaining)+' units of request #'+running.id+', leaving '+running.remaining+'.');
  }else if(!lines.length){
    const pending=frame.jobs.find(j=>j.state===1);
    if(pending)lines.push('Request #'+pending.id+' is still waiting with '+pending.remaining+' units left. All servers are unavailable.');
    else lines.push('The servers are idle while waiting for the next arrival.');
  }
  return lines;
}

export function describeRate(rate:Sweep['rates'][number]):string {
  if(rate.passed)return 'Pass. Latency, deadline misses and backlog growth stayed within the limits.';
  const reasons:string[]=[];
  if(rate.p95===null)reasons.push('no completed requests supplied a latency sample');
  else if(rate.p95>10)reasons.push('P95 latency exceeded 10 ticks');
  if(rate.deadline_misses*100>rate.cohort)reasons.push('more than 1% of measured arrivals missed their deadline');
  if(rate.final_inflight>rate.preceding_inflight+1)reasons.push('mean unfinished requests grew by more than one');
  return 'Fail. '+reasons.join('; ')+'.';
}
