import { useState, useEffect } from 'react';
import {
  AreaChart,
  Area,
  CartesianGrid,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
} from 'recharts';
import { Download, Save } from 'lucide-react';
import {
  calculate,
  keys,
  policies,
  type Run,
  type Config,
  type Metrics,
} from './Scenarios';
import { Network } from './Network';

export function Field({
  label,
  value,
  min = 1,
  max,
  set,
}: {
  label: string;
  value: number;
  min?: number;
  max: number;
  set: (v: number) => void;
}) {
  return (
    <label>
      {label} <output>{value}</output>
      <input
        type="range"
        min={min}
        max={max}
        value={value}
        onChange={(e) => set(+e.target.value)}
      />
    </label>
  );
}
export function Select({
  label,
  value,
  options,
  set,
}: {
  label: string;
  value: number;
  options: string[];
  set: (v: number) => void;
}) {
  return (
    <label>
      {label}
      <select value={value} onChange={(e) => set(+e.target.value)}>
        {options.map((o, i) => (
          <option value={i} key={o}>
            {o}
          </option>
        ))}
      </select>
    </label>
  );
}
function Plot({
  data,
  field,
  title,
  color = '#3b3b5e',
}: {
  data: any[];
  field: string;
  title: string;
  color?: string;
}) {
  return (
    <section>
      <h3>{title}</h3>
      <ResponsiveContainer width="100%" height={175}>
        <AreaChart data={data} margin={{ left: -20, right: 15, top: 14 }}>
          <CartesianGrid vertical={false} stroke="#ded9d6" />
          <XAxis dataKey="x" minTickGap={24} />
          <YAxis />
          <Tooltip
            contentStyle={{
              background: '#fffcf7',
              border: '1px solid #d5b0b0',
            }}
          />
          <Area
            type="stepAfter"
            dataKey={field}
            stroke={color}
            strokeWidth={2}
            fill={color}
            fillOpacity={0.13}
            isAnimationActive={false}
          />
        </AreaChart>
      </ResponsiveContainer>
    </section>
  );
}
export function Capacity() {
  const [speed, setSpeed] = useState(8),
    [work, setWork] = useState(2),
    [limit, setLimit] = useState(12);
  const [rows, set] = useState<
    {
      rate: number;
      p95: number;
      misses: number;
      growth: number;
      pass: boolean;
    }[]
  >([]);
  const [error, setError] = useState(false);
  useEffect(() => {
    const ctrl = new AbortController();
    setError(false);
    set([]);
    calculate<typeof rows>('benchmark', [speed, work, limit], ctrl.signal)
      .then(set)
      .catch(() => {
        if (!ctrl.signal.aborted) setError(true);
      });
    return () => ctrl.abort();
  }, [speed, work, limit]);
  return (
    <div className="layout">
      <aside>
        <h3>Benchmark</h3>
        <Field label="Work units / tick" value={speed} max={16} set={setSpeed} />
        <Field label="Work / request" value={work} max={16} set={setWork} />
        <Field label="Max arrivals / tick" value={limit} max={32} set={setLimit} />
        <p>
          One shared pool processes work in arrival order for 20 ticks, then
          drains. Several requests can finish in a tick.
        </p>
        <p>
          Pass limits are P95 ≤ 10 ticks, deadline misses ≤ 1% and mean backlog
          growth ≤ 1 between halves.
        </p>
      </aside>
      <div>
        {error ? (
          'C benchmark unavailable'
        ) : !rows.length ? (
          'Measuring…'
        ) : (
          <>
            <section>
              <h2>
                {rows.filter((r) => r.pass).at(-1)?.rate ?? 0} requests / tick
              </h2>
              Highest sustainable rate tested
            </section>
            <div className="pair">
              {['p95', 'growth'].map((f, i) => (
                <Plot
                  key={f}
                  data={rows.map((r) => ({ ...r, x: r.rate }))}
                  field={f}
                  title={
                    [
                      'P95 ticks by arrival rate',
                      'Backlog growth by arrival rate',
                    ][i]
                  }
                  color={i ? '#a46168' : undefined}
                />
              ))}
            </div>
            <section>
              <table>
                <thead>
                  <tr>
                    {[
                      'Arrival rate',
                      'P95 ticks',
                      'Missed deadlines',
                      'Backlog growth',
                      'Result',
                    ].map((v) => (
                      <th key={v}>{v}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.rate}>
                      <td>{r.rate}</td>
                      <td>{r.p95}</td>
                      <td>{r.misses}</td>
                      <td>{r.growth}</td>
                      <td className={r.pass ? 'green' : 'red'}>
                        {r.pass ? 'Pass' : 'Overload'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          </>
        )}
      </div>
    </div>
  );
}
const columns: Partial<Record<keyof Metrics, string>> = {
  wait: 'Avg wait',
  turn: 'Avg turnaround',
  p95: 'P95',
  rate: 'Req / tick',
  peak: 'Peak queue',
  elapsed: 'Finish tick',
};
export function Board({ runs, names }: { runs: Run[]; names: string[] }) {
  const complete = runs.filter((r) => r.metrics!.done === r.jobs!.length);
  return (
    <section>
      <h3>Performance comparison</h3>
      <p>
        Times in ticks · best completed results highlighted · lower is better
        except throughput
      </p>
      <div className="scroll">
        <table>
          <thead>
            <tr>
              <th>Experiment</th>
              {Object.values(columns).map((v) => (
                <th key={v}>{v}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {runs.map((r, i) => (
              <tr key={i}>
                <td>{names[i]}</td>
                {(Object.keys(columns) as (keyof Metrics)[]).map((k) => {
                  const best = (k === 'rate' ? Math.max : Math.min)(
                    ...complete.map((run) => run.metrics![k]),
                  );
                  return (
                    <td
                      key={k}
                      className={
                        complete.includes(r) && r.metrics![k] === best
                          ? 'green'
                          : ''
                      }
                    >
                      {complete.includes(r) ? r.metrics![k] : 'Incomplete'}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
export function Arena({
  runs,
  tick,
  progress,
  inspect,
}: {
  runs: Run[];
  tick: number;
  progress: number;
  inspect: (id: number) => void;
}) {
  const [a, setFirst] = useState(0),
    [b, setSecond] = useState(2);
  return (
    <>
      <div className="pair">
        {[a, b].map((id, i) => {
          const r = runs[id],
            f = r.frames[Math.min(tick, r.frames.length - 1)];
          return (
            <section key={i} className="arena">
              <Select
                label={i ? 'Policy B' : 'Policy A'}
                value={id}
                set={i ? setSecond : setFirst}
                options={Object.values(policies)}
              />
              <Network
                frame={f}
                inspect={inspect}
                progress={tick > f.tick ? 1 : progress}
              />
              <b>
                {f.done} completed · {f.waiting} waiting
              </b>
            </section>
          );
        })}
      </div>
      <Board runs={runs} names={Object.values(policies)} />
    </>
  );
}
export type Saved = {
  config: Config;
  mode: number;
  title: string;
  metrics: Metrics;
};
function download(run: Run, config: Config, mode: number, csv: boolean) {
  const body = csv
    ? [
        'id,arrival,work,priority,start,finish,service,server',
        ...run.jobs!.map((j, i) => [i + 1, ...j, ...run.results![i]].join(',')),
      ].join('\n')
    : JSON.stringify({ config, policy: keys[mode], run });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(
    new Blob([body], { type: csv ? 'text/csv' : 'application/json' }),
  );
  link.download = 'loadsphere.' + (csv ? 'csv' : 'json');
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
export function Analytics({
  run,
  config,
  mode,
  history,
  restore,
  save,
}: {
  run: Run;
  config: Config;
  mode: number;
  history: Saved[];
  restore: (s: Saved) => void;
  save: () => void;
}) {
  const data = run.frames.map((f) => ({
    x: f.tick,
    throughput: f.throughput,
    waiting: f.waiting,
  }));
  const distribution = (wait: boolean) => {
    const bins: Record<number, number> = {};
    run.distribution!.forEach((sample) => {
      if (sample) {
        const x = sample[wait ? 0 : 1];
        bins[x] = (bins[x] || 0) + 1;
      }
    });
    return Object.entries(bins).map(([x, requests]) => ({ x, requests }));
  };
  return (
    <>
      <div className="bar">
        <h3>
          {policies[keys[mode]]} · {config.count} requests · Seed {config.seed}
        </h3>
        <button onClick={save}>
          <Save />
          Save run
        </button>
        {['CSV', 'JSON'].map((t) => (
          <button
            key={t}
            onClick={() => download(run, config, mode, t === 'CSV')}
          >
            <Download />
            {t}
          </button>
        ))}
      </div>
      <Board
        runs={[
          run,
          ...history.map((s) => ({
            frames: [],
            metrics: s.metrics,
            jobs: Array(s.config.count),
          })),
        ]}
        names={['Current', ...history.map((s) => s.title)]}
      />
      <div className="pair">
        <Plot data={data} field="throughput" title="Completions per tick" />
        <Plot
          data={data}
          field="waiting"
          title="Queue depth by tick"
          color="#985962"
        />
        <Plot
          data={distribution(true)}
          field="requests"
          title="Waiting time · ticks"
        />
        <Plot
          data={distribution(false)}
          field="requests"
          title="Turnaround · ticks"
          color="#905346"
        />
      </div>
      <section>
        <h3>Server activity by tick</h3>
        <p>Sage marks processing ticks. Terracotta marks outages.</p>
        {run.frames[0].nodes.map((n, i) => (
          <div className="heat" key={i}>
            S{n.id} · {run.utilization![i]}%{' '}
            {run.frames.slice(1).map((f) => (
              <i
                key={f.tick}
                title={'Tick ' + f.tick}
                style={{
                  background: f.nodes[i].busy
                    ? '#67947b'
                    : f.nodes[i].state === 2
                      ? '#c86e53'
                      : '#e6dfdb',
                }}
              />
            ))}
          </div>
        ))}
      </section>
      <section>
        <h3>Request timeline</h3>
        <p>Arrival to completion · hover over a bar for service time</p>
        {run.results!.map(([start, end, service], i) => (
          <div className="heat" key={i}>
            #{i + 1}
            <div className="life">
              <i
                title={
                  'Start ' +
                  start +
                  ' / finish ' +
                  end +
                  ' / service ' +
                  service
                }
                style={{
                  marginLeft: (run.jobs![i][0] / run.frames.length) * 100 + '%',
                  width:
                    (((end < 0 ? run.frames.length : end) - run.jobs![i][0]) /
                      run.frames.length) *
                      100 +
                    '%',
                }}
              />
            </div>
          </div>
        ))}
      </section>
      <section>
        <h3>Saved experiments</h3>
        {history.length ? (
          history.map((s, i) => (
            <button key={i} onClick={() => restore(s)}>
              {s.title}
            </button>
          ))
        ) : (
          <p>Save a run to compare it with your next experiment.</p>
        )}
      </section>
    </>
  );
}
