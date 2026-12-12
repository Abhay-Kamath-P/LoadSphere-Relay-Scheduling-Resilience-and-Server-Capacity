import { createRoot } from 'react-dom/client';
import { useState, useEffect, useRef } from 'react';
import {
  Layers,
  Network as Graph,
  GitCompareArrows,
  SlidersHorizontal,
  ShieldAlert,
  Gauge,
  ChartNoAxesCombined,
  Radio,
  Play,
  Pause,
  SkipBack,
  SkipForward,
  RotateCcw,
  Maximize,
  MonitorPlay,
  ChevronRight,
  Activity,
  CheckCircle2,
  Clock3,
  Server,
  ScanLine,
  X,
  PanelLeft,
} from 'lucide-react';
import '@fontsource-variable/geist';
import '@fontsource/ibm-plex-mono/400.css';
import './style.css';
import LiveBurst from './LiveBurst';
import {
  presets,
  policies,
  explanations,
  keys,
  files,
  simulate,
  initial,
  failure,
  type Config,
  type Preset,
  type Run,
} from './Scenarios';
import { describeTick, describeRate } from './scenarioNarration';
import { Network } from './Network';
import {
  Analytics,
  Arena,
  Board,
  Capacity,
  Field,
  Select,
  type Saved,
} from './Reports';

const tabs = [
  'Simulation Lab',
  'Algorithm Arena',
  'Workload Builder',
  'Failure Lab',
  'Capacity Lab',
  'Analytics',
  'Live Playground',
];
const icons = [
  Graph,
  GitCompareArrows,
  SlidersHorizontal,
  ShieldAlert,
  Gauge,
  ChartNoAxesCombined,
  Radio,
];
const chapters = [
  [
    'How routing works',
    'Step through the first burst. Watch the balancer give each active server a turn.',
  ],
  [
    'Unequal servers',
    'Server 2 processes four units per tick. Follow the long request on Server 1.',
  ],
  [
    'Compare algorithms',
    'Play both policies on identical work. Compare finish times and queue depth.',
  ],
  [
    'Survive an outage',
    'At tick 3, Server 1 goes offline. Follow the peach transfers until recovery.',
  ],
  [
    'Scale under pressure',
    'Compare both runs below. Watch a spare server join when the backlog grows.',
  ],
];
const presetNames = Object.keys(presets) as Preset[];
const labels = Object.values(policies);
function historyData(): Saved[] {
  try {
    const list = JSON.parse(localStorage.getItem('loadsphere.v1') || '[]');
    return Array.isArray(list)
      ? list.filter((s) => s?.config?.speed && s.metrics && keys[s.mode])
      : [];
  } catch {
    return [];
  }
}
function App() {
  const [tab, setTab] = useState(location.hash === '#live' ? 6 : 0),
    [scenario, setScenario] = useState(0),
    [mode, setMode] = useState(0),
    [scale, setScale] = useState(true);
  const [custom, setCustom] = useState(initial),
    [fault, setFault] = useState(failure),
    [current, setCurrent] = useState(initial);
  const [tick, seek] = useState(0),
    [phase, setPhase] = useState(1),
    [playing, play] = useState(false),
    [ms, speed] = useState(1800);
  const [loaded, setLoaded] = useState<{ key: string; runs: Run[] }>(),
    [error, setError] = useState(''),
    [id, setRequestId] = useState(1),
    [chapter, setChapter] = useState(-1),
    [hidden, setHidden] = useState(false);
  const [history, setHistory] = useState(historyData),
    [note, setNote] = useState(''),
    [retry, setRetry] = useState(0);
  const preset = presetNames[scenario];
  const recorded = tab === 0 && !!preset;
  const config = tab === 3 ? fault : tab === 2 ? custom : current;
  const loadKey = JSON.stringify([tab, scenario, mode, scale, config, retry]);
  const runs = loaded?.key === loadKey ? loaded.runs : [];
  const run = runs[tab === 1 ? mode : 0];
  const last = Math.max(0, ...runs.map((r) => r.frames.length - 1));
  const frame = run?.frames[Math.min(tick, run.frames.length - 1)];
  const job = frame?.jobs.find((j) => j.id === id);
  const token = useRef(0);
  function jump(value: number, animate = false) {
    seek(value);
    setPhase(animate ? 0 : 1);
  }
  function reset() {
    step(false);
    play(false);
    jump(0);
    setRequestId(1);
    setNote('');
  }
  function go(next: number) {
    if (tab === 2) setCurrent(custom);
    else if (tab === 3) setCurrent(fault);
    if (next === 2 && tab === 1) setCustom(current);
    reset();
    setChapter(-1);
    setTab(next);
    setHidden(false);
  }
  function change(next: Config) {
    reset();
    if (tab === 3) setFault(next);
    else setCustom(next);
    setCurrent(next);
  }
  function save() {
    if (!run?.metrics) return;
    const next = [
      {
        config,
        mode,
        title:
          labels[mode] +
          ' · ' +
          config.count +
          ' jobs · ' +
          new Date().toLocaleTimeString(),
        metrics: run.metrics,
      },
      ...history,
    ].slice(0, 12);
    try {
      localStorage.setItem('loadsphere.v1', JSON.stringify(next));
      setHistory(next);
      setNote('Saved to Analytics');
    } catch {
      setNote('Browser storage unavailable');
    }
  }
  useEffect(() => {
    const ctrl = new AbortController();
    const seq = ++token.current;
    setError('');
    if (tab === 4 || tab === 6) return;
    async function load() {
      if (recorded) {
        const data = await files['./scenarios/' + preset + '.json']();
        return [
          data[keys[mode] + (preset === 'registration' && scale ? '1' : '0')],
        ];
      }
      if (tab === 1)
        return Promise.all(
          keys.map((_, i) => simulate(config, i, ctrl.signal)),
        );
      const result = await simulate(config, mode, ctrl.signal);
      if (tab === 3)
        return [
          result,
          await simulate(
            { ...config, scaling: !config.scaling },
            mode,
            ctrl.signal,
          ),
        ];
      return [result];
    }
    load()
      .then((data) => {
        if (seq === token.current && !ctrl.signal.aborted) {
          setLoaded({ key: loadKey, runs: data });
          seek((t) =>
            Math.min(t, Math.max(...data.map((r) => r.frames.length - 1))),
          );
        }
      })
      .catch(() => {
        if (!ctrl.signal.aborted)
          setError(
            'Could not load the experiment. Check that the latest C engine is running.',
          );
      });
    return () => ctrl.abort();
  }, [tab, scenario, mode, scale, config, retry]);
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const [stepping, step] = useState(false);
  useEffect(() => {
    if (!frame || (!playing && !stepping)) return;
    let raf = 0,
      begin = performance.now() - phaseRef.current * ms;
    function update(now: number) {
      const p = Math.min(1, (now - begin) / ms);
      setPhase(p);
      if (p < 1) raf = requestAnimationFrame(update);
      else if (stepping) {
        step(false);
      } else if (tick < last) jump(tick + 1, true);
      else play(false);
    }
    raf = requestAnimationFrame(update);
    return () => cancelAnimationFrame(raf);
  }, [playing, stepping, tick, ms, frame, last]);
  function toggle() {
    step(false);
    if (!playing && tick === last && phase === 1) jump(0);
    play(!playing);
  }
  function forward() {
    play(false);
    if (tick < last) {
      jump(tick + 1, true);
      step(true);
    }
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        (e.target as HTMLElement).closest('button,input,select') ||
        !frame ||
        tab === 5
      )
        return;
      if (e.code === 'Space') {
        e.preventDefault();
        toggle();
      }
      if (e.key === 'ArrowRight') forward();
      if (e.key === 'ArrowLeft') {
        play(false);
        step(false);
        jump(Math.max(0, tick - 1));
      }
    }
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });
  function guide(i: number) {
    if (i >= 5) {
      setChapter(-1);
      return;
    }
    go([0, 0, 1, 3, 3][i]);
    setChapter(i);
    setScenario(i === 1 ? 2 : 0);
    setMode(0);
    setScale(true);
    setCurrent(initial);
    setFault({ ...failure, scaling: i === 4 });
  }
  function outage(server: number) {
    if (!frame) return;
    const changes = config.changes.filter(
      ([t, s]) => t < tick || s !== server - 1,
    );
    if (changes.length >= 64) {
      setNote('Reset outages to start another sequence.');
      return;
    }
    changes.push([
      tick,
      server - 1,
      frame.nodes[server - 1].state === 2 ? 0 : 1,
    ]);
    play(false);
    step(true);
    jump(tick + 1, true);
    const next = { ...config, changes };
    setFault(next);
    setCurrent(next);
  }
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const progress = reduced ? 1 : phase;
  const toolbar = (
    <div className="transport">
      <button className="primary" disabled={!last} onClick={toggle}>
        {playing ? <Pause /> : <Play fill="currentColor" />}
        {playing ? 'Pause' : tick === last && phase === 1 ? 'Replay' : 'Play'}
      </button>
      <button
        title="Previous tick"
        disabled={!tick}
        onClick={() => {
          play(false);
          step(false);
          jump(tick - 1);
        }}
      >
        <SkipBack />
      </button>
      <button title="Next tick" disabled={tick >= last} onClick={forward}>
        <SkipForward />
      </button>
      <button title="Reset playback" onClick={reset}>
        <RotateCcw />
      </button>
      <input
        aria-label="Timeline"
        type="range"
        min={0}
        max={last}
        value={tick}
        onChange={(e) => {
          play(false);
          step(false);
          jump(+e.target.value);
        }}
      />
      <code>
        Tick {tick} / {last}
      </code>
      <select
        aria-label="Playback speed"
        value={ms}
        onChange={(e) => speed(+e.target.value)}
      >
        {[3600, 1800, 900, 450].map((v, i) => (
          <option key={v} value={v}>
            {[0.5, 1, 2, 4][i]}×
          </option>
        ))}
      </select>
    </div>
  );
  const selectedPolicy = (
    <Select
      label="Routing policy"
      options={labels}
      value={mode}
      set={(v) => {
        reset();
        setMode(v);
      }}
    />
  );
  const sidebar = (
    <aside>
      <h3>
        <SlidersHorizontal />
        Configuration
      </h3>
      {tab === 0 && (
        <Select
          label="Scenario"
          options={[...Object.values(presets), 'Custom workload']}
          value={scenario}
          set={(v) => {
            reset();
            setScenario(v);
          }}
        />
      )}
      {selectedPolicy}
      <p>{explanations[mode]}</p>
      {recorded && preset === 'registration' && (
        <label className="toggle">
          Auto-scaling
          <input
            type="checkbox"
            checked={scale}
            onChange={() => {
              reset();
              setScale(!scale);
            }}
          />
        </label>
      )}
      {tab === 2 && (
        <>
          <Select
            label="Load saved experiment"
            value={0}
            options={['Select a saved run', ...history.map((h) => h.title)]}
            set={(i) => {
              if (i) {
                change(history[i - 1].config);
                setMode(history[i - 1].mode);
              }
            }}
          />
          <Field
            label="Servers"
            max={8}
            value={config.nodes}
            set={(nodes) =>
              change({ ...config, nodes, standby: 0, changes: [] })
            }
          />
          <Field
            label="Requests"
            max={100}
            value={config.count}
            set={(count) => change({ ...config, count })}
          />
          <Select
            label="Arrival pattern"
            value={config.pattern}
            options={['Burst', 'Steady', 'Random', 'Periodic spikes']}
            set={(pattern) => change({ ...config, pattern })}
          />
          <Select
            label="Work per request"
            value={config.work}
            options={[
              'Mixed',
              ...Array.from({ length: 12 }, (_, i) => String(i + 1)),
            ]}
            set={(work) => change({ ...config, work })}
          />
          <Select
            label="Priority"
            value={config.priority}
            options={['Low', 'Normal', 'High', 'Mixed']}
            set={(priority) => change({ ...config, priority })}
          />
          <Field
            label="Seed"
            max={999}
            value={config.seed}
            set={(seed) => change({ ...config, seed })}
          />
          {config.speed.slice(0, config.nodes).map((v, i) => (
            <Field
              key={i}
              label={'S' + (i + 1) + ' units / tick'}
              max={16}
              value={v}
              set={(value) =>
                change({
                  ...config,
                  speed: config.speed.map((a, k) => (i === k ? value : a)),
                })
              }
            />
          ))}
          <button onClick={() => change(initial)}>Restore defaults</button>
        </>
      )}
      {tab === 3 && (
        <>
          <button
            onClick={() =>
              change({
                ...custom,
                changes: [],
                standby: custom.nodes > 1 ? 1 : 0,
              })
            }
          >
            Use builder workload
          </button>
          <label className="toggle">
            Auto-scaling
            <input
              type="checkbox"
              checked={config.scaling}
              onChange={() => change({ ...config, scaling: !config.scaling })}
            />
          </label>
          {config.nodes > 1 && (
            <Field
              label="Standby servers"
              min={0}
              max={config.nodes - 1}
              value={config.standby}
              set={(standby) => change({ ...config, standby })}
            />
          )}
          <Field
            label="Queue threshold"
            max={20}
            value={config.threshold}
            set={(threshold) => change({ ...config, threshold })}
          />
          <p>
            Click a server to fail or restore it. The change takes effect on the
            next step.
          </p>
          {config.changes.map(([t, s, d], i) => (
            <small key={i}>
              Tick {t} · S{s + 1} {d ? 'fails' : 'recovers'}
            </small>
          ))}
          <button onClick={() => change({ ...config, changes: [] })}>
            Clear outages
          </button>
          <button onClick={() => change(failure)}>Replay preset</button>
        </>
      )}
      {frame && frame.jobs.length > 0 && (
        <Select
          label="Inspect request"
          value={id - 1}
          options={frame.jobs.map((j) => 'Request #' + j.id)}
          set={(i) => setRequestId(i + 1)}
        />
      )}
      {!recorded && (
        <>
          <button disabled={!run} onClick={save}>
            Save experiment
          </button>
          <button
            onClick={() => {
              setCurrent(config);
              go(1);
            }}
          >
            Compare policies
            <ChevronRight />
          </button>
        </>
      )}
      {recorded && run && (
        <div className="hint">
          <b>{presets[preset]}</b>
          <p>{describeTick(preset, keys[mode], scale, run.frames[0])[0]}</p>
        </div>
      )}
    </aside>
  );
  return (
    <>
      <header>
        <div className="brand">
          <Layers />
          LoadSphere
        </div>
        <nav>
          {tabs.map((t, i) => {
            const Icon = icons[i];
            return (
              <button
                key={t}
                aria-label={t}
                aria-current={tab === i ? 'page' : undefined}
                onClick={() => go(i)}
              >
                <Icon />
                {
                  [
                    'Simulation',
                    'Arena',
                    'Builder',
                    'Failures',
                    'Capacity',
                    'Analytics',
                    'Live',
                  ][i]
                }
              </button>
            );
          })}
        </nav>
        <button
          title="Full screen"
          onClick={() =>
            document.fullscreenElement
              ? document.exitFullscreen()
              : document.documentElement.requestFullscreen()
          }
        >
          <Maximize /><span>Full screen</span>
        </button>
      </header>
      <main>
        <div className="heading">
          <h1>{tabs[tab]}</h1>
          <span className="badge">
            <i />
            {tab === 6
              ? 'Live C backend'
              : recorded
                ? 'Recorded simulation'
                : 'C simulation'}
          </span>
          <button className="guide" onClick={() => guide(0)}>
            <MonitorPlay />
            Guided demo
          </button>
        </div>
        {chapter >= 0 && (
          <section className="bar">
            <b>
              {chapter + 1}/5 · {chapters[chapter][0]}
            </b>
            <span>{chapters[chapter][1]}</span>
            <button onClick={() => guide(chapter + 1)}>
              {chapter === 4 ? 'Finish' : 'Next'}
              <ChevronRight />
            </button>
            <button onClick={() => setChapter(-1)}>
              <X />
            </button>
          </section>
        )}
        {note && (
          <button onClick={() => setNote('')}>
            {note}
            <X />
          </button>
        )}
        {tab === 6 ? (
          <LiveBurst />
        ) : tab === 4 ? (
          <Capacity />
        ) : error ? (
          <section>
            {error} <button onClick={() => setRetry(retry + 1)}>Retry</button>
          </section>
        ) : tab === 5 && run ? (
          <Analytics
            config={config}
            run={run}
            mode={mode}
            history={history}
            save={save}
            restore={(s) => {
              go(2);
              setCustom(s.config);
              setCurrent(s.config);
              setMode(s.mode);
            }}
          />
        ) : tab === 1 && frame ? (
          <>
            <div className="bar">
              <b>
                {config.count} requests · {config.nodes} servers · Seed{' '}
                {config.seed}
              </b>
              <button onClick={() => go(2)}>Edit workload</button>
            </div>
            {toolbar}
            <Arena runs={runs} tick={tick} progress={progress} inspect={setRequestId} />
          </>
        ) : (
          <div className={'layout ' + (hidden ? 'collapsed' : '')}>
            {!hidden && sidebar}
            <div>
              {frame ? (
                <>
                  <section className="stage">
                    <div className="bar">
                      <button
                        title="Toggle controls"
                        onClick={() => setHidden(!hidden)}
                      >
                        <PanelLeft />
                      </button>
                      <h3>Network topology</h3>
                      <span className="legend">
                        <i />
                        Active <i />
                        Standby <i />
                        Failed
                      </span>
                    </div>
                    <Network
                      key={tick}
                      frame={frame}
                      progress={progress}
                      inspect={setRequestId}
                      change={tab === 3 ? outage : undefined}
                    />
                    {toolbar}
                  </section>
                  <div className="stats">
                    {([
                      ['Total requests', frame.jobs.length, Layers],
                      ['Waiting', frame.waiting, Clock3],
                      ['Completed', frame.done, CheckCircle2],
                      [
                        'Active servers',
                        frame.nodes.filter((n) => !n.state).length +
                          ' / ' +
                          frame.nodes.length,
                        Server,
                      ],
                    ] as const).map(([label, value, Icon]) => (
                      <article key={label}>
                        <Icon />
                        <div>
                          {label}
                          <strong key={value}>{value}</strong>
                        </div>
                      </article>
                    ))}
                  </div>
                  {run.metrics &&
                    run.metrics.done < config.count &&
                    tick === run.frames.length - 1 && (
                      <section>
                        Processing stopped. Restore a server to resume waiting
                        requests.
                      </section>
                    )}
                  {tab === 3 && runs.length === 2 && run.metrics && (
                    <>
                      <section>
                        Outage duration {run.metrics.outage} ticks ·{' '}
                        {run.metrics.moves} transfers · {run.metrics.done}{' '}
                        completed ·{' '}
                        {run.frames
                          .flatMap((f) =>
                            f.events
                              .filter((e) => e.kind === 'recover')
                              .map(
                                (e) =>
                                  'S' +
                                  e.server +
                                  ' recovered at tick ' +
                                  (f.tick - 1),
                              ),
                          )
                          .join(' · ')}
                      </section>
                      <Board
                        runs={runs}
                        names={
                          config.scaling
                            ? ['Scaling on', 'Scaling off']
                            : ['Scaling off', 'Scaling on']
                        }
                      />
                    </>
                  )}
                  {run.sweep && (
                    <section>
                      <h3>
                        Highest passing rate · {run.sweep.highest_passing_rate}{' '}
                        requests / tick
                      </h3>
                      {run.sweep.rates.map((r) => (
                        <p key={r.arrival_rate}>
                          {r.arrival_rate}/tick · P95 {r.p95 ?? '—'} ·{' '}
                          {describeRate(r)}
                        </p>
                      ))}
                    </section>
                  )}
                  <div className="pair">
                    <section>
                      <h3>
                        <Activity />
                        Tick events
                      </h3>
                      {!recorded && (
                        <p>
                          {frame.events.length
                            ? 'Requests are assigned before servers process one job each.'
                            : 'Play or step forward to see routing decisions.'}
                        </p>
                      )}
                      {recorded &&
                        describeTick(
                          preset,
                          keys[mode],
                          scale,
                          frame,
                          run.frames[tick - 1],
                        ).map((line, i) => <p key={i}>{line}</p>)}
                      {frame.events.some((e) => e.kind === 'redistribute') && (
                        <button
                          onClick={() => {
                            play(false);
                            setPhase(0);
                            step(true);
                          }}
                        >
                          Replay transfer
                        </button>
                      )}
                      {frame.events
                        .filter((e) => e.kind !== 'process')
                        .map((e, i) => (
                          <div className="event" key={i}>
                            {e.kind}
                            {e.job > 0 && (
                              <button onClick={() => setRequestId(e.job)}>#{e.job}</button>
                            )}
                            {e.server > 0 && ' S' + e.server} {e.reason}
                          </div>
                        ))}
                    </section>
                    <section>
                      <h3>
                        <ScanLine />
                        Request inspector
                      </h3>
                      {job ? (
                        <>
                          <p>
                            #{id} ·{' '}
                            {
                              [
                                'Scheduled',
                                'Pending',
                                'Queued',
                                'Running',
                                'Complete',
                              ][job.state]
                            }{' '}
                            · {['Low', 'Normal', 'High'][job.priority]} priority
                            · {job.remaining} / {job.work} units left
                          </p>
                          {run.frames.slice(0, tick + 1).flatMap((f) =>
                            f.events
                              .filter((e) => e.job === id)
                              .map((e, i) => (
                                <div className="event" key={f.tick + '-' + i}>
                                  T{f.tick - 1} · {e.kind}{' '}
                                  {e.server ? 'S' + e.server : ''}{' '}
                                  {e.kind === 'process'
                                    ? e.remaining + ' left'
                                    : e.reason}
                                </div>
                              )),
                          )}
                        </>
                      ) : (
                        <p>No requests in this sample.</p>
                      )}
                    </section>
                  </div>
                </>
              ) : (
                <section>Loading experiment…</section>
              )}
            </div>
          </div>
        )}
      </main>
    </>
  );
}
createRoot(document.getElementById('root')!).render(<App />);
