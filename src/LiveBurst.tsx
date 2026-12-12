import { useEffect, useState } from 'react';
import {
  Activity,
  ArrowUpRight,
  Layers,
  Play,
  Server,
  SlidersHorizontal,
} from 'lucide-react';
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
} from 'recharts';
import RoutingMap, { type Dispatch } from './RoutingMap';

const policies = {
  round_robin: 'Round Robin',
  least_connections: 'Least Connections',
  weighted_least_load: 'Weighted Least Load',
  adaptive_priority: 'Adaptive Priority',
};
type Policy = keyof typeof policies;
const policyDescriptions: Record<Policy, string> = {
  round_robin:
    'Healthy servers take turns. Each gets one request per rotation, even if it is still processing an earlier request.',
  least_connections:
    'Each request goes to the healthy server with the fewest requests in progress. Ties rotate. Faster servers can receive more requests because they finish sooner.',
  weighted_least_load:
    'Each healthy server gets a score based on its estimated processing time multiplied by one plus its number of active requests. The lowest score wins, so a busy fast server can be chosen over an idle slow one.',
  adaptive_priority:
    'The highest-priority waiting request goes to the fastest estimated idle server. Older requests go first within a priority level. Each second of waiting raises priority one level, up to High.',
};
type Node = {
  id: string;
  port: number;
  healthy: boolean;
  active: number;
  completed: number;
  errors: number;
  avgMs: number;
};
type Status = {
  meanMs: number;
  algorithm: Policy;
  total: number;
  servers: Node[];
  history: number[];
  dispatches: Dispatch[];
};
type Entry = { id: number; server: string; status: number; durationMs: number };
const colors = ['#3b3b5e', '#638971', '#b77377'];
async function api<T>(path: string, options?: RequestInit): Promise<T> {
  const r = await fetch(path, { ...options, cache: 'no-store' });
  if (!r.ok) throw Error('HTTP ' + r.status);
  return r.json();
}
export default function LiveBurst() {
  const [data, setData] = useState<Status>(),
    [logs, setLogs] = useState<Entry[]>([]),
    [online, setOnline] = useState(false);
  const [travel, setTravel] = useState(850);
  const [priority, setPriority] = useState('mixed');
  const [busy, setBusy] = useState(false),
    [changing, setChanging] = useState(false),
    [count, setCount] = useState(24),
    [notice, setNotice] = useState('');
  useEffect(() => {
    let stopped = false,
      timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const [status, entries] = await Promise.all([
          api<Status>('/api/status'),
          api<Entry[]>('/api/requests?limit=25'),
        ]);
        if (!stopped) {
          setData(status);
          setLogs(entries);
          setOnline(true);
        }
      } catch {
        if (!stopped) setOnline(false);
      }
      if (!stopped) timer = setTimeout(poll, 1000);
    }
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, []);
  async function policy(value: Policy) {
    setChanging(true);
    try {
      await api('/api/algorithm', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ algorithm: value }),
      });
      setData(await api<Status>('/api/status'));
      setNotice('Routing policy updated.');
    } catch {
      setNotice('Policy update failed. Check the backend connection.');
    } finally {
      setChanging(false);
    }
  }
  async function burst() {
    setBusy(true);
    setNotice('Sending ' + count + ' requests…');
    let sent = 0,
      failed = 0;
    async function lane() {
      while (sent < count) {
        const level =
          priority === 'mixed' ? ['low', 'normal', 'high'][sent % 3] : priority;
        sent++;
        try {
          await api(
            data?.algorithm === 'adaptive_priority'
              ? '/proxy/work?priority=' + level
              : '/proxy/work',
          );
        } catch {
          failed++;
        }
      }
    }
    await Promise.all(Array.from({ length: 6 }, lane));
    setNotice(count - failed + ' of ' + count + ' requests succeeded.');
    setBusy(false);
  }
  const nodes = data?.servers ?? [],
    completed = nodes.reduce((s, n) => s + n.completed, 0);
  const history = (data?.history ?? []).map((rate, i) => ({
    time: i - 59,
    rate,
  }));
  const stats = [
    ['Total requests', data?.total, 'Requests received'],
    ['Throughput', data?.history.at(-1), 'req/s · last full second'],
    ['Mean latency', data?.meanMs, 'ms · upstream requests'],
    [
      'Healthy servers',
      data && nodes.filter((n) => n.healthy).length + ' / ' + nodes.length,
      'Available for routing',
    ],
  ];
  return (
    <div className="dashboard-layout">
      <aside className="settings-panel" aria-label="Live burst controls">
        <h3>Live controls</h3>
        <div>
          <label>
            <span className="label">
              <SlidersHorizontal size={16} /> Routing policy
            </span>
            <select
              aria-label="Routing policy"
              aria-describedby="policy-description"
              value={data?.algorithm ?? 'round_robin'}
              disabled={!online || changing || busy}
              onChange={(e) => void policy(e.target.value as Policy)}
            >
              {Object.entries(policies).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <p id="policy-description">
            {policyDescriptions[data?.algorithm ?? 'round_robin']}
          </p>
        </div>
        {data?.algorithm === 'adaptive_priority' && (
          <label>
            Priority
            <select
              disabled={busy}
              value={priority}
              onChange={(e) => setPriority(e.target.value)}
            >
              {['mixed', 'low', 'normal', 'high'].map((p) => (
                <option key={p}>{p}</option>
              ))}
            </select>
          </label>
        )}
        <label>
          Burst size
          <select
            aria-label="Burst size"
            value={count}
            disabled={busy}
            onChange={(e) => setCount(+e.target.value)}
          >
            {[6, 24, 60, 120].map((n) => (
              <option key={n} value={n}>
                {n} requests
              </option>
            ))}
          </select>
        </label>
        <label>
          Animation speed{' '}
          <select value={travel} onChange={(e) => setTravel(+e.target.value)}>
            <option value="850">Normal</option>
            <option value="2400">Slow</option>
            <option value="5000">Very slow</option>
          </select>
        </label>
        <button disabled={!online || busy || changing} onClick={burst}>
          <Play size={15} />
          {busy ? 'Sending…' : 'Send burst'}
        </button>
      </aside>
      <div className="dashboard-content">
        <span className={'pill ' + (online ? 'ok' : 'off')}>
          <i />
          {online
            ? 'Live telemetry'
            : data
              ? 'Telemetry stale'
              : 'Connecting to backend'}
        </span>
        {notice && (
          <div role="status" className="notice">
            {notice}
          </div>
        )}
        <RoutingMap
          travel={travel}
          nodes={nodes}
          events={data?.dispatches}
          online={online}
        />
        <div className="stats">
          {stats.map(([label, value, caption], i) => {
            const Icon = [Layers, Activity, ArrowUpRight, Server][i];
            return (
              <article key={label}>
                <span className="metric">
                  <Icon size={16} />
                  {label}
                </span>
                <strong>{value ?? '—'}</strong>
                <span className="muted">{caption}</span>
              </article>
            );
          })}
        </div>
        <div className="charts">
          <section>
            <h2>Request throughput</h2>
            <p>Completed requests per second · last 60 seconds</p>
            <div className="chart">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart
                  data={history}
                  margin={{ top: 8, right: 12, left: -24, bottom: 0 }}
                >
                  <defs>
                    <linearGradient id="fade" x1="0" y1="0" x2="0" y2="1">
                      <stop
                        offset="0%"
                        stopColor="#866070"
                        stopOpacity={0.45}
                      />
                      <stop
                        offset="100%"
                        stopColor="#866070"
                        stopOpacity={0.02}
                      />
                    </linearGradient>
                  </defs>
                  <CartesianGrid vertical={false} strokeDasharray="3 4" />
                  <XAxis
                    dataKey="time"
                    ticks={[-59, -45, -30, -15, 0]}
                    tickFormatter={(v) => (v === 0 ? 'Now' : v + 's')}
                  />
                  <YAxis allowDecimals={false} domain={[0, 'auto']} />
                  <Tooltip />
                  <Area
                    type="linear"
                    dataKey="rate"
                    name="Requests/s"
                    stroke="#3b3b5e"
                    strokeWidth={2}
                    fill="url(#fade)"
                    isAnimationActive={false}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </section>
          <section>
            <h2>Traffic distribution</h2>
            <p>Completed requests by backend</p>
            <div className="distribution">
              <div className="donut">
                <PieChart width={132} height={132}>
                  <Pie
                    data={completed ? nodes : [{ completed: 1 }]}
                    dataKey="completed"
                    innerRadius={44}
                    outerRadius={58}
                    isAnimationActive={false}
                  >
                    {(completed ? nodes : [null]).map((_, i) => (
                      <Cell key={i} fill={completed ? colors[i] : '#e5deda'} />
                    ))}
                  </Pie>
                </PieChart>
                <b>{completed}</b>
              </div>
              <div className="legend">
                {nodes.map((n, i) => (
                  <div key={n.id}>
                    <i style={{ background: colors[i] }} />
                    Node {n.id}
                    <b>
                      {completed
                        ? Math.round((n.completed / completed) * 100)
                        : 0}
                      %
                    </b>
                  </div>
                ))}
              </div>
            </div>
          </section>
        </div>
        <section>
          <h2>Backend pool</h2>
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  {[
                    'Server',
                    'Endpoint',
                    'Health',
                    'Active',
                    'Completed',
                    'Errors',
                    'Avg. latency',
                  ].map((t) => (
                    <th key={t}>{t}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {nodes.map((n, i) => (
                  <tr key={n.id}>
                    <td>
                      <i className="dot" style={{ background: colors[i] }} />
                      Node {n.id}
                    </td>
                    <td>
                      <code>127.0.0.1:{n.port}</code>
                    </td>
                    <td>
                      <span className={'pill ' + (n.healthy ? 'ok' : 'off')}>
                        {n.healthy ? 'Healthy' : 'Unavailable'}
                      </span>
                    </td>
                    <td>{n.active}</td>
                    <td>{n.completed}</td>
                    <td>{n.errors}</td>
                    <td>{n.avgMs} ms</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
        <section>
          <h2>Recent requests</h2>
          <p>Latest 25 proxy responses</p>
          {logs.length ? (
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    {['Request ID', 'Backend', 'HTTP status', 'Duration'].map(
                      (t) => (
                        <th key={t}>{t}</th>
                      ),
                    )}
                  </tr>
                </thead>
                <tbody>
                  {logs.map((e) => (
                    <tr key={e.id}>
                      <td>#{e.id}</td>
                      <td>
                        {e.server === '-' ? 'Unassigned' : 'Node ' + e.server}
                      </td>
                      <td>{e.status}</td>
                      <td>{e.durationMs} ms</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="empty">
              Send a burst to see the first routing decisions.
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
