const $ = id => document.getElementById(id);
const policyNames = {rr:'Round Robin', least:'Least Connections', weighted:'Weighted Least Load', adaptive:'Adaptive'};
const priorityNames = ['Low', 'Medium', 'High'];
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
let snapshot, selectedServer, selectedJob, activeJob, comparison, sweep;
let events = [], latest = [], playing = false, busy = false, timer, animation, ready = false;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

async function command(value) {
  const response = await fetch('/api/command', {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({command:value}),
  });
  const result = await response.json();
  if (!response.ok || !result.ok) throw new Error(result.error || 'The C engine rejected the command.');
  return result;
}

function status(text) { $('status').textContent = text; }
function pause() {
  playing = false;
  clearTimeout(timer);
  lockControls();
}

function lockControls() {
  const locked = busy || !ready;
  for (const id of ['step','scenario','job-id','work','priority','compare-run','benchmark','export','reset'])
    $(id).disabled = locked || (playing && id === 'scenario');
  $('policy').disabled = locked || playing || Boolean(snapshot?.tick);
  $('scaling').disabled = $('policy').disabled;
  $('play').disabled = locked && !playing;
  $('play').textContent = playing ? 'Pause' : 'Play';
  $('fail').disabled = $('recover').disabled = locked || !selectedServer;
  $('find').querySelector('button').disabled = locked;
  $('add').querySelector('button').disabled = locked;
}

async function task(action, message) {
  if (busy) return;
  busy = true;
  lockControls();
  if (message) status(message);
  try { await action(); }
  catch (error) { pause(); status(error.message); }
  finally { busy = false; lockControls(); }
}

async function loadScenario() {
  pause();
  await task(async () => {
    const scenario = $('scenario').value;
    await command(`load scenarios/${scenario}.ls`);
    await command(`policy ${$('policy').value}`);
    $('scaling').checked = scenario === 'registration';
    await resetView();
  }, 'Loading scenario…');
}

async function resetView() {
  snapshot = await command('status');
  ready = true;
  events = []; latest = []; activeJob = null; selectedJob = null; selectedServer = null;
  comparison = null; sweep = null;
  $('job-id').value = '';
  $('job-detail').textContent = 'Select a request in the flow or timeline.';
  $('comparison-table').replaceChildren();
  $('turnaround').replaceChildren();
  $('response').replaceChildren();
  $('capacity-table').replaceChildren();
  $('capacity-result').textContent = 'Sustainable arrival rate';
  $('rate-detail').textContent = 'Run a sweep for the current server setup.';
  render();
  drawSweep();
  status('Ready to route requests.');
}

async function advance() {
  await task(async () => {
    latest = (await command('step 1')).events;
    events.push(...latest);
    snapshot = await command('status');
    if (selectedJob) activeJob = await command(`job ${selectedJob}`);
    render();
    animateRoutes();
    if (snapshot.requests && snapshot.completed === snapshot.requests) {
      pause();
      status('All requests complete.');
    } else if (playing) {
      timer = setTimeout(() => { if (playing) void advance(); }, Number($('speed').value));
    } else status('Paused.');
  });
}

function chip(id, running = false) {
  const button = element('button', `#${id}`, running ? 'chip running' : 'chip');
  button.title = `Inspect request ${id}`;
  button.addEventListener('click', () => inspect(id));
  return button;
}

function render() {
  if (!snapshot) return;
  $('tick').textContent = `Tick ${String(snapshot.tick).padStart(2,'0')}`;
  for (const id of ['inflight','waiting']) $(id).textContent = snapshot[id];
  $('completed').textContent = `${snapshot.completed} / ${snapshot.requests}`;
  $('utilization').textContent = percent(snapshot.capacity_utilization);
  $('routes-meta').textContent = `${snapshot.servers.filter(s=>s.state===0).length} active servers`;
  $('pending').textContent = `${snapshot.pending.length} pending`;
  const incoming = new Set([...snapshot.pending, ...latest.filter(e=>e.kind==='arrival').map(e=>e.job)]);
  $('ingress-jobs').className = 'jobs';
  $('ingress-jobs').replaceChildren(...[...incoming].slice(0,8).map(id=>chip(id)));
  if (incoming.size > 8) $('ingress-jobs').append(element('span', `+${incoming.size-8}`));
  $('servers').replaceChildren(...snapshot.servers.map(server => {
    const lane = element('article', undefined, 'server' + (server.id === selectedServer ? ' selected' : ''));
    lane.id = `lane-${server.id}`;
    lane.dataset.state = String(server.state);
    const head = element('div', undefined, 'server-top');
    const pick = element('button', `Server ${String(server.id).padStart(2,'0')}`, 'server-pick');
    pick.setAttribute('aria-pressed', String(server.id === selectedServer));
    pick.onclick = () => selectServer(server.id, true);
    const state = ['Active','Standby','Failed'][server.state];
    head.append(pick, element('span',state,'state '+state.toLowerCase()));
    const meta = element('div', undefined, 'server-meta');
    meta.append(element('span', `${server.capacity} work/tick`),
      element('span', `${server.backlog_work} work left`),
      element('strong', server.capacity_utilization == null ? 'No samples' : `${percent(server.capacity_utilization)} used`));
    lane.append(head, meta);
    const meter = element('div', undefined, 'meter');
    const fill = element('i');
    fill.style.width = percent(server.capacity_utilization ?? 0);
    meter.append(fill);
    const jobs = element('div', undefined, 'jobs');
    if (server.running) jobs.append(chip(server.running,true));
    for (const id of server.queue.slice(0,8)) jobs.append(chip(id));
    if (server.queue.length > 8) jobs.append(element('span',`+${server.queue.length-8} waiting`));
    if (!server.running && !server.queue.length) jobs.append(element('span','Queue empty'));
    lane.append(meter,jobs);
    return lane;
  }));
  renderTimeline();
  renderInspector();
  drawRoutes();
}

function selectServer(id, refocus = false) {
  selectedServer = id;
  render();
  if (refocus) $(`lane-${id}`).querySelector('button').focus();
  lockControls();
}

function renderTimeline() {
  const list = $('timeline');
  const visible = events.filter(e => !selectedServer || e.server === selectedServer).slice(-120);
  if (!visible.length) {
    list.replaceChildren(element('p', selectedServer ? 'No events for this server yet.' : 'Step the simulation to record events.'));
    return;
  }
  list.replaceChildren(table(['Tick','Event','Request','Server','Dispatch detail'],
    visible.map(e => [e.tick, e.kind.replaceAll('_',' '), e.job ? chip(e.job) : '—',
      e.server || '—', e.reason ?? (e.kind === 'redistribute' ? `${e.remaining} work units remaining` : '—')])));
  list.scrollTop = list.scrollHeight;
}

function table(headers, rows) {
  const grid = element('table');
  const header = grid.createTHead().insertRow();
  for (const label of headers) header.append(element('th',label));
  const body = grid.createTBody();
  for (const values of rows) {
    const row = body.insertRow();
    for (const value of values) {
      const cell = row.insertCell();
      if (value instanceof Node) cell.append(value);
      else cell.textContent = value ?? '—';
    }
  }
  return grid;
}

async function inspect(id) {
  pause();
  await task(async () => {
    activeJob = await command(`job ${id}`);
    selectedJob = id;
    $('job-id').value = id;
    renderInspector();
  });
}

function renderInspector() {
  $('server-selection').textContent = selectedServer ? `Manage server ${selectedServer}` : 'Select a server to manage it';
  if (!activeJob) return;
  const job = activeJob;
  const box = $('job-detail');
  const heading = element('h3', `Request #${job.id} · ${['Scheduled','Pending','Queued','Running','Complete'][job.state]}`);
  const dl = element('dl');
  for (const [key,value] of Object.entries({
    'Server':job.server || '—', 'Priority':`${priorityNames[job.priority]} → ${priorityNames[job.effective]}`,
    'Remaining work':`${job.remaining} / ${job.work}`, 'Arrival tick':job.arrival,
    'First service':job.first < 0 ? '—' : job.first, 'Waiting ticks':job.wait,
    'Completion':job.finish < 0 ? '—' : job.finish,
  })) dl.append(element('dt',key),element('dd',value));
  box.replaceChildren(heading,dl);
  const history = events.filter(e => e.job === job.id && ['assign','redistribute'].includes(e.kind));
  if (history.length) {
    const list = element('ul');
    for (const e of history)
      list.append(element('li',e.kind==='assign' ? `t${e.tick} · Server ${e.server} · ${e.reason}` :
        `t${e.tick} · Released from server ${e.server} with ${e.remaining} work units`));
    box.append(element('h3','Assignment history'),list);
  }
}

function percent(value) { return value == null ? '—' : `${Math.round(value*100)}%`; }

function canvasContext(canvas) {
  const {width,height} = canvas.getBoundingClientRect();
  const scale = window.devicePixelRatio || 1;
  if (!width || !height) return null;
  if (canvas.width !== Math.round(width*scale)) canvas.width = Math.round(width*scale);
  if (canvas.height !== Math.round(height*scale)) canvas.height = Math.round(height*scale);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(scale,0,0,scale,0,0);
  ctx.clearRect(0,0,width,height);
  return {ctx,width,height};
}

function drawRoutes(progress = -1) {
  const layer = canvasContext($('routes'));
  if (!layer || !snapshot) return;
  const {ctx} = layer;
  const bounds = $('topology').getBoundingClientRect();
  const ingress = $('incoming').getBoundingClientRect();
  const start = {x:ingress.right-bounds.left,y:(ingress.top+ingress.bottom)/2-bounds.top};
  const midpoint = start.x + Math.max(16, ($('servers').getBoundingClientRect().left - ingress.right) * .48);
  const destinations = new Map();
  function line(points,color,width) {
    ctx.strokeStyle=color;ctx.lineWidth=width;ctx.beginPath();
    points.forEach((p,i)=>i?ctx.lineTo(p.x,p.y):ctx.moveTo(p.x,p.y));ctx.stroke();
  }
  for (const server of snapshot.servers) {
    const rect = $(`lane-${server.id}`).getBoundingClientRect();
    const end = {x:rect.left-bounds.left,y:(rect.top+rect.bottom)/2-bounds.top};
    destinations.set(server.id,end);
    line([start,{x:midpoint,y:start.y},{x:midpoint,y:end.y},end],
      server.id===selectedServer?'#b4f2ff':'#91a6f0',2);
  }
  if (progress < 0) return;
  const releases = new Map(latest.filter(e=>e.kind==='redistribute').map(e=>[e.job,e.server]));
  latest.filter(e=>e.kind==='assign').slice(0,12).forEach((event,index)=>{
    const end = destinations.get(event.server);
    const source = destinations.get(releases.get(event.job)) ?? start;
    if (!end) return;
    const points = [source,{x:midpoint,y:source.y},{x:midpoint,y:end.y},end];
    const time = Math.min(.999, Math.max(0, (progress-index*.023)*1.35));
    const edge = time * 3;
    const i = Math.floor(edge);
    const from = points[i], to = points[i+1], offset=edge-i;
    const x = from.x+(to.x-from.x)*offset, y = from.y+(to.y-from.y)*offset;
    const color = releases.has(event.job) ? '#ffd381' : '#b4f2ff';
    line(points,color,1.5);
    ctx.fillStyle=color;ctx.beginPath();ctx.arc(x,y,4,0,Math.PI*2);ctx.fill();
  });
}

function animateRoutes() {
  cancelAnimationFrame(animation);
  if (reduced.matches || !latest.some(e=>e.kind==='assign')) return;
  const start = performance.now();
  const duration = Math.min(520, Number($('speed').value) - 35);
  function frame(now) {
    const progress = (now-start)/duration;
    drawRoutes(progress < 1 ? progress : -1);
    if (progress < 1) animation = requestAnimationFrame(frame);
  }
  animation=requestAnimationFrame(frame);
}

function barChart(id, key) {
  const max = Math.max(1,...comparison.rows.map(row=>row[key] ?? 0));
  $(id).replaceChildren(...comparison.rows.map(row=>{
    const item=element('div',undefined,'bar-row');
    const track=element('div',undefined,'bar-track');
    const fill=element('i');
    fill.style.width=percent((row[key] ?? 0)/max);
    track.append(fill);
    item.append(element('span',policyNames[row.policy]),track,
      element('strong',row[key] == null?'—':Number(row[key].toFixed(2))));
    return item;
  }));
}

function validNumber(id) {
  const field = $(id);
  if (!field.reportValidity() || !field.value) throw new Error('Enter a valid whole number.');
  return Number(field.value);
}

async function comparePolicies() {
  pause();
  await task(async ()=>{
    comparison = await command(`compare ${validNumber('window')}`);
    barChart('turnaround','p95');barChart('response','high_response');
    $('comparison-table').replaceChildren(table(
      ['Policy','Outcome','Throughput / tick','Peak waiting','Deadline misses','Active server-ticks'],
      comparison.rows.map(row=>[policyNames[row.policy],row.status,row.throughput.toFixed(2),
        row.peak_waiting,row.deadline_misses,row.window_active_ticks])));
    status(`Compared four policies over ${comparison.window} ticks.`);
  },'Replaying four policies…');
}

async function runSweep() {
  pause();
  await task(async ()=>{
    const rate=validNumber('rate'), window=validNumber('bench-window'), target=validNumber('target');
    if (rate*window>10000) throw new Error('Use at most 10,000 requests per trial.');
    sweep=await command(`benchmark ${rate} ${window} ${target}`);
    $('capacity-result').textContent=sweep.highest_passing_rate ?
      `Highest passing load · ${sweep.highest_passing_rate} requests / tick` : 'No tested rate passed';
    $('capacity-table').replaceChildren(table(['Offered / tick','Throughput / tick','p95 ticks','Misses','In-flight trend','Result'],
      sweep.rates.map(row=>{
        const select=element('button',row.arrival_rate);
        select.onclick=()=>selectRate(row);
        return [select,row.throughput.toFixed(2),row.p95,row.deadline_misses,
          `${row.preceding_inflight.toFixed(1)} → ${row.final_inflight.toFixed(1)}`,element('span',row.passed?'Pass':'Fail',row.passed?'pass':'fail')];
      })));
    selectRate(sweep.rates.find(x=>x.arrival_rate===sweep.highest_passing_rate) ?? sweep.rates[0]);
    status('Capacity sweep complete.');
  },'Measuring sustainable load…');
}

function selectRate(row) {
  sweep.selected=row.arrival_rate;
  const reason=[];
  if (row.p95 == null || row.p95>sweep.target) reason.push('p95 unavailable or above target');
  if (row.deadline_misses*100>row.cohort) reason.push('more than 1% missed their deadline');
  if (row.final_inflight>row.preceding_inflight+1) reason.push('in-flight work grew between quarters');
  $('rate-detail').textContent=`${row.arrival_rate} requests / tick · ${reason.join(' · ') || 'Met the latency, deadline, and backlog targets'}.`;
  drawSweep();
}

function drawSweep() {
  const layer=canvasContext($('capacity-chart'));
  if (!layer || !sweep) return;
  const {ctx,width,height}=layer;
  const stacked=width<600, boxWidth=stacked?width:width/2, boxHeight=stacked?height/2:height;
  const hit=[];
  for (const [i,key,title,color] of [[0,'throughput','Successful throughput / tick','#314baf'],[1,'p95','p95 turnaround (ticks)','#975128']]) {
    const x0=stacked?0:i*boxWidth,y0=stacked?i*boxHeight:0;
    const left=x0+48,right=x0+boxWidth-24,top=y0+34,bottom=y0+boxHeight-32;
    const max=Math.max(1,i?sweep.target:0,...sweep.rates.map(row=>row[key]??0));
    ctx.font='14px Segoe UI';ctx.fillStyle='#172832';ctx.fillText(title,left,y0+20);
    const y=value=>bottom-(bottom-top)*value/max;
    for (let j=0;j<=4;j++) {
      const value=max*j/4;ctx.fillStyle='#4b626e';
      ctx.fillText(Number(value.toFixed(2)),x0+6,y(value)+4);
      ctx.strokeStyle='#d5dfe3';ctx.beginPath();ctx.moveTo(left,y(value));ctx.lineTo(right,y(value));ctx.stroke();
    }
    if(i) {
      ctx.strokeStyle='#a45d24';ctx.setLineDash([5,4]);ctx.beginPath();
      ctx.moveTo(left,y(sweep.target));ctx.lineTo(right,y(sweep.target));ctx.stroke();ctx.setLineDash([]);
    }
    let previous;
    for (const [j,row] of sweep.rates.entries()) {
      const x=left+(right-left)*(j+.5)/sweep.rates.length;
      if(sweep.rates.length<=10 || j===0 || j===sweep.rates.length-1) {
        ctx.fillStyle='#4b626e';ctx.fillText(row.arrival_rate,x-4,bottom+17);
      }
      if(row[key]==null){previous=null;continue;}
      const point={x,y:y(row[key]),row};
      if(previous) {
        ctx.strokeStyle=color;ctx.beginPath();ctx.moveTo(previous.x,previous.y);ctx.lineTo(x,point.y);ctx.stroke();
      }
      ctx.fillStyle=color;ctx.beginPath();ctx.arc(x,point.y,row.arrival_rate===sweep.selected?6:3.5,0,Math.PI*2);ctx.fill();
      previous=point;hit.push(point);
    }
  }
  $('capacity-chart').onclick=event=>{
    const rect=event.currentTarget.getBoundingClientRect();
    const point=hit.find(p=>Math.hypot(p.x-event.clientX+rect.left,p.y-event.clientY+rect.top)<10);
    if(point) selectRate(point.row);
  };
}

function exportCsv() {
  if (!comparison) return status('Run a policy comparison first.');
  const keys=Object.keys(comparison.rows[0]);
  const lines=[keys.join(','),...comparison.rows.map(row=>keys.map(key=>row[key]??'').join(','))];
  const url=URL.createObjectURL(new Blob([lines.join('\n')+'\n'],{type:'text/csv'}));
  const link=element('a');link.href=url;link.download='loadsphere-comparison.csv';link.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}

for (const button of document.querySelectorAll('nav button')) button.onclick=()=>{
  pause();
  for (const other of document.querySelectorAll('nav button')) {
    const active=button===other;
    other.setAttribute('aria-pressed',String(active));$(other.dataset.view).hidden=!active;
  }
  requestAnimationFrame(()=>{drawRoutes();drawSweep();});
};
$('scenario').onchange=loadScenario;
$('policy').onchange=()=>task(async()=>{await command(`policy ${$('policy').value}`);status('Policy selected.');});
$('scaling').onchange=()=>task(async()=>{await command(`scale ${Number($('scaling').checked)} 4 2 5`);status('Scaling updated.');});
$('reset').onclick=()=>{pause();void task(async()=>{await command('reset');await resetView();});};
$('play').onclick=()=>{
  if(playing) return pause();
  if(snapshot.completed===snapshot.requests) return status('Add a request or load a scenario with pending work.');
  playing=true;lockControls();void advance();
};
$('step').onclick=()=>{pause();void advance();};
$('find').onsubmit=event=>{event.preventDefault();void inspect(Number($('job-id').value));};
$('add').onsubmit=event=>{
  event.preventDefault();pause();
  void task(async()=>{
    await command(`add ${snapshot.tick} ${validNumber('work')} ${$('priority').value}`);
    snapshot=await command('status');render();status(`Request scheduled for tick ${snapshot.tick}.`);
  });
};
for(const action of ['fail','recover']) $(action).onclick=()=>{
  pause();
  void task(async()=>{await command(`${action} ${snapshot.tick} ${selectedServer}`);status(`${action==='fail'?'Failure':'Recovery'} scheduled for tick ${snapshot.tick}.`);});
};
$('clear-filter').onclick=()=>selectServer(null);
$('compare-run').onclick=comparePolicies;
$('benchmark').onclick=runSweep;
$('export').onclick=exportCsv;
new ResizeObserver(()=>drawRoutes()).observe($('topology'));
new ResizeObserver(drawSweep).observe($('capacity-chart'));
lockControls();
void loadScenario();
