import { useId } from 'react';
import type { Frame } from './Scenarios';

function Rack({ color }: { color: string }) {
  return (
    <g style={{ color }}>
      {[22, 7, -8].map((y) => (
        <g key={y} transform={'translate(0 ' + y + ')'}>
          <path
            d="M-38 0 L-2 -17 38 0 38 12 2 30 -38 12Z"
            fill="#24284e"
            stroke="currentColor"
            strokeOpacity=".72"
          />
          <path
            d="M-38 0 L-2 -17 38 0 2 18Z"
            fill="currentColor"
            fillOpacity=".21"
            stroke="currentColor"
          />
          <path
            d="M-32 8L-14 16 M9 21L31 10"
            stroke="currentColor"
            strokeWidth="2"
            className="glow"
          />
          <circle cx="-5" cy="20" r="1.8" fill="currentColor" />
        </g>
      ))}
    </g>
  );
}
export function Network({
  frame,
  progress,
  inspect,
  change,
}: {
  frame: Frame;
  progress: number;
  inspect: (id: number) => void;
  change?: (id: number) => void;
}) {
  const uid = useId().replace(/:/g, '');
  const count = frame.nodes.length,
    h = Math.max(370, count * 108);
  const y = (id: number) => (id ? ((id - 0.5) * h) / count : h / 2);
  const route = (s: number) =>
    'M400 ' + h / 2 + ' C 529 ' + h / 2 + ' 514 ' + y(s) + ' 650 ' + y(s);
  const moves = frame.events.filter((e) => e.kind === 'redistribute');
  const flights = frame.events
    .filter(
      (e) =>
        e.kind === 'assign' ||
        (e.kind === 'redistribute' &&
          !frame.events.some((a) => a.kind === 'assign' && a.job === e.job)),
    )
    .map((e, i, all) => {
      const from = moves.find((m) => m.job === e.job)?.server || 0;
      const to = e.kind === 'assign' ? e.server : 0;
      const start = all.length === 1 ? 0 : (i / (all.length - 1)) * 0.29;
      const t = Math.min(1, (progress - start) / 0.66);
      const path = from
        ? 'M650 ' +
          y(from) +
          ' C510 ' +
          y(from) +
          ' 529 ' +
          h / 2 +
          ' 400 ' +
          h / 2
        : 'M125 ' + h / 2 + ' H400';
      return {
        id: e.job,
        from,
        to,
        t,
        path: path + (to ? route(to).slice(('M400 ' + h / 2).length) : ''),
      };
    });
  const arrived = (id: number) => !flights.some((f) => f.id === id && f.t < 1);
  return (
    <div className="canvas">
      <svg
        viewBox={'0 0 960 ' + h}
        aria-label="Request routing diagram"
        role="group"
      >
        <defs>
          <radialGradient id={uid + 'orb'} cx=".35" cy=".2">
            <stop stopColor="#716780" />
            <stop offset="1" stopColor="#272950" />
          </radialGradient>
          <linearGradient id={uid + 'plate'} x2="1" y2=".8">
            <stop stopColor="#f2ded5" />
            <stop offset=".55" stopColor="#d5b0b0" />
            <stop offset="1" stopColor="#957786" />
          </linearGradient>
        </defs>
        <g transform={'translate(88 ' + h / 2 + ')'}>
          <circle
            r="54"
            fill="none"
            stroke="#d5b0b0"
            strokeOpacity=".3"
            strokeDasharray="3 7"
            className="orbit"
          />
          <circle
            r="40"
            fill={'url(#' + uid + 'orb)'}
            stroke="#f4f0eb"
            strokeWidth="1.6"
          />
          <g stroke="#e9d7cf" fill="none" opacity=".8" transform="rotate(-17)">
            {[14, 28, 39].map((rx) => (
              <ellipse key={rx} rx={rx} ry="40" />
            ))}
            {[-22, 0, 22].map((cy) => (
              <ellipse key={cy} cy={cy} rx={cy ? 33 : 40} ry="8" />
            ))}
          </g>
          <text y="82" textAnchor="middle">
            Clients
          </text>
          <text y="102" textAnchor="middle" className="sub">
            {frame.jobs.filter((j) => j.state === 1).length} pending
          </text>
        </g>
        <path d={'M130 ' + h / 2 + ' H355'} className="wire" />
        {frame.nodes.map((n) => {
          const queue = n.queue.filter(arrived),
            running = arrived(n.running) ? n.running : 0;
          const color =
            n.state === 2 ? '#f29478' : n.state === 1 ? '#b3b1c6' : '#b3d2b9';
          const targeted = flights.some((f) => f.to === n.id && f.t < 1);
          const complete = frame.events.some(
            (e) => e.server === n.id && e.kind === 'complete' && arrived(e.job),
          );
          return (
            <g key={n.id}>
              <path
                d={route(n.id)}
                className={
                  'wire ' + (n.state ? 'dormant' : targeted ? 'target' : '')
                }
              />
              {targeted && <path d={route(n.id)} className="stream" />}
              <g
                transform={'translate(685 ' + (y(n.id) - 12) + ')'}
                onClick={() => change?.(n.id)}
                role={change ? 'button' : undefined}
                tabIndex={change ? 0 : undefined}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') change?.(n.id);
                }}
                style={{ cursor: change ? 'pointer' : 'default' }}
              >
                <title>
                  {change ? 'Toggle outage on ' : ''}Server {n.id}
                </title>
                {complete && (
                  <circle
                    r="48"
                    className="pulse"
                    fill="none"
                    stroke="#b3d2b9"
                  />
                )}
                <Rack color={color} />
                {running > 0 && (
                  <path d="M-36 -4L2 13 37 -4" className="scan" />
                )}
                <text x="60" y="-11">
                  Server {n.id}
                </text>
                <text x="148" y="-11" style={{ fill: color }} className="sub">
                  {['● Active', '◌ Standby', '× Failed'][n.state]}
                </text>
                <text x="60" y="10" className="sub">
                  {n.capacity} units/tick · {n.backlog_work} left
                </text>
                <text x="60" y="30" className="sub">
                  Run {running ? '#' + running : '—'} · Q{' '}
                  {queue
                    .slice(0, 2)
                    .map((i) => '#' + i)
                    .join(' ') || '—'}
                  {queue.length > 2 ? ' +' + (queue.length - 2) : ''}
                </text>
                <rect
                  x="60"
                  y="40"
                  width="155"
                  height="4"
                  rx="2"
                  fill="#484b70"
                />
                {running > 0 && (
                  <rect
                    x="60"
                    y="40"
                    width={
                      155 *
                      (1 -
                        frame.jobs[running - 1].remaining /
                          frame.jobs[running - 1].work)
                    }
                    height="4"
                    rx="2"
                    fill={color}
                  />
                )}
                {queue.slice(0, 8).map((id, i) => (
                  <rect
                    key={id}
                    x={-55 - i * 12}
                    y="9"
                    height="8"
                    width="8"
                    rx="2"
                    fill="#e5c2ad"
                    onClick={(e) => {
                      e.stopPropagation();
                      inspect(id);
                    }}
                  >
                    <title>Request #{id}</title>
                  </rect>
                ))}
              </g>
            </g>
          );
        })}
        {flights
          .filter((f) => f.t >= 0 && f.t < 1)
          .slice(0, 16)
          .map((f) => (
            <path
              key={'trail' + f.id}
              d={f.path}
              pathLength="100"
              fill="none"
              stroke={f.from ? '#ffb391' : '#eac8c8'}
              opacity=".68"
              strokeWidth="4"
              strokeLinecap="round"
              strokeDasharray="9 110"
              strokeDashoffset={9 - f.t * 100}
              className="trail"
            />
          ))}
        <g transform={'translate(390 ' + h / 2 + ')'}>
          {flights.length > 0 && (
            <ellipse
              rx="98"
              ry="49"
              cy="23"
              fill="none"
              stroke="#e0baba"
              className="pulse"
            />
          )}
          <ellipse
            rx="98"
            ry="49"
            cy="23"
            stroke="#d5b0b0"
            strokeOpacity=".5"
            strokeDasharray="5 6"
            fill="#d5b0b012"
          />
          {[20, 0, -20].map((i) => (
            <g key={i} transform={'translate(0 ' + i + ')'}>
              <path
                d="M-65 0 L0 -32 65 0 V10 L0 43 -65 10Z"
                fill="#51455f"
                stroke="#d5b0b0"
              />
              <path
                d="M-65 0 L0 -32 65 0 0 33Z"
                fill={'url(#' + uid + 'plate)'}
                stroke="#f4f0eb"
                strokeWidth="1.6"
              />
              <path
                d="M-52 12L0 38 52 12"
                fill="none"
                stroke="#e5bfbf"
                strokeWidth="2"
                className="glow"
              />
            </g>
          ))}
          <path
            d="M-24 -20H-5L13 -31M-5 -20L13 -9M-5 -20H22"
            fill="none"
            stroke="white"
            strokeWidth="3"
          />
          {[
            [13, -31],
            [13, -9],
            [22, -20],
            [-24, -20],
          ].map(([x, y]) => (
            <circle key={y + x} cx={x} cy={y} r="4" fill="white" />
          ))}
          <text textAnchor="middle" y="96">
            Load balancer
          </text>
        </g>
        {flights
          .filter((f) => f.t >= 0 && f.t < 1)
          .filter((_, i, a) => i % Math.ceil(a.length / 12) === 0)
          .map((f) => (
            <g
              key={f.id}
              style={{
                offsetPath: "path('" + f.path + "')",
                offsetDistance: f.t * 100 + '%',
                offsetRotate: '0deg',
                cursor: 'pointer',
                color: f.from ? '#ffb391' : '#d5b0b0',
              }}
              onClick={() => inspect(f.id)}
            >
              <rect
                x="-19"
                y="-11"
                width="38"
                height="22"
                rx="11"
                fill="currentColor"
                className="glow"
              />
              <text
                textAnchor="middle"
                y="5"
                style={{ fill: '#1a1d46', fontSize: 13 }}
              >
                #{f.id}
              </text>
            </g>
          ))}
      </svg>
    </div>
  );
}
