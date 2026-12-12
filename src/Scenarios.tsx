export const presets = {
  registration: 'Registration outage',
  steady: 'Steady traffic',
  mixed: 'Mixed workload',
  capacity: 'Capacity sweep',
  timing: 'Two-job timing',
  recovery: 'Recovery edge case',
};
export const policies = {
  rr: 'Round Robin',
  least: 'Least Connections',
  weighted: 'Weighted Least Load',
  adaptive: 'Adaptive Priority',
};
export const explanations = [
  'Healthy servers take turns in a fixed rotation. Busy servers still receive requests.',
  'Choose the server with the fewest unfinished requests. Ties rotate.',
  'Estimate finish time from remaining work, new work and server speed. Pick the lowest score.',
  'Prioritize urgent requests and age waiting jobs. Estimate finish time using the work ahead.',
];
export type Policy = keyof typeof policies;
export type Preset = keyof typeof presets;
export const keys = Object.keys(policies) as Policy[];
export type Job = {
  id: number;
  state: number;
  work: number;
  remaining: number;
  priority: number;
  finish: number;
};
export type Event = {
  kind: string;
  job: number;
  server: number;
  remaining?: number;
  reason?: string;
};
export type Node = {
  id: number;
  capacity: number;
  state: number;
  running: number;
  queue: number[];
  backlog_work: number;
  busy?: number;
  completed?: number;
};
export type Frame = {
  tick: number;
  waiting: number;
  done: number;
  nodes: Node[];
  jobs: Job[];
  events: Event[];
  throughput?: number;
};
export type Sweep = {
  highest_passing_rate: number;
  rates: {
    arrival_rate: number;
    cohort: number;
    p95: number | null;
    deadline_misses: number;
    preceding_inflight: number;
    final_inflight: number;
    passed: boolean;
  }[];
};
export type Run = {
  distribution?: (number[] | null)[];
  utilization?: number[];
  frames: Frame[];
  sweep?: Sweep;
  metrics?: Metrics;
  results?: number[][];
  jobs?: number[][];
};
export type Metrics = {
  elapsed: number;
  done: number;
  wait: number;
  turn: number;
  p95: number;
  rate: number;
  peak: number;
  moves: number;
  outage: number;
};
export const files = import.meta.glob<Record<string, Run>>(
  './scenarios/*.json',
  { import: 'default' },
);
export const initial = {
  count: 24,
  nodes: 3,
  pattern: 3,
  work: 0,
  priority: 3,
  seed: 42,
  standby: 0,
  threshold: 3,
  scaling: true,
  speed: [4, 2, 3, 2, 4, 2, 3, 4],
  changes: [] as number[][],
};
export type Config = typeof initial;
export const failure = {
  ...initial,
  standby: 1,
  changes: [
    [3, 0, 1],
    [9, 0, 0],
  ],
};
export async function calculate<T>(
  path: string,
  values: number[],
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch('/api/' + path, {
    method: 'PUT',
    body: JSON.stringify(values),
    signal,
  });
  if (!response.ok)
    throw Error('Experiment failed. Check the configuration and C engine.');
  return response.json();
}
type RawFrame = Omit<Frame, 'jobs' | 'events'> & {
  events: [string, number, number, number][];
};
export async function simulate(
  c: Config,
  mode: number,
  signal?: AbortSignal,
): Promise<Run> {
  const raw = await calculate<{
    jobs: number[][];
    frames: RawFrame[];
    metrics: Metrics;
    results: number[][];
  }>(
    'simulate',
    [
      mode,
      c.count,
      c.nodes,
      c.pattern,
      c.work,
      c.priority,
      c.seed,
      c.standby,
      c.threshold,
      +c.scaling,
      ...c.speed,
      ...c.changes.flat(),
    ],
    signal,
  );
  // Expand the C event stream into the same playback format as recorded scenarios.
  const jobs = raw.jobs.map(([, work, priority], i) => ({
    id: i + 1,
    work,
    remaining: work,
    priority,
    state: 0,
    finish: -1,
  }));
  const frames = raw.frames.map((frame) => {
    const events = frame.events.map(([kind, job, server, value]) => {
      const j = jobs[job - 1];
      const load = kind === 'assign' ? value / 100 : 0;
      if (kind === 'arrival' || kind === 'redistribute') j.state = 1;
      if (kind === 'assign') j.state = 2;
      if (kind === 'start') j.state = 3;
      if (kind === 'process') j.remaining = value;
      if (kind === 'complete') {
        j.finish = frame.tick;
        j.state = 4;
      }
      const reason =
        kind === 'assign'
          ? [
              'Next in rotation',
              value + ' unfinished requests',
              'Projected load ' +
                load +
                ' ticks (remaining + new work) / speed',
              'Priority-adjusted load ' +
                load +
                ' ticks (work ahead + new work) / speed',
            ][mode]
          : undefined;
      return {
        kind,
        job,
        server,
        reason,
        remaining: kind === 'assign' ? undefined : value,
      };
    });
    return { ...frame, events, jobs: jobs.map((j) => ({ ...j })) };
  });
  return { ...raw, frames };
}
