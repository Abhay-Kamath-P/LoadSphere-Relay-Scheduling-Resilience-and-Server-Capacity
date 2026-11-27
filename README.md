# LoadSphere

From PowerShell in this directory, run `npm start` and open the dashboard URL printed in the terminal (normally http://127.0.0.1:8080). If the default ports are occupied, the launcher tries the next local port group. Running npm start again prints the active dashboard address. The demo starts three local Windows backend processes. Press Ctrl+C to stop. Nodes A, B, and C take 80, 500, and 100 ms respectively. To change B's delay, run `.\start.ps1 -DelayB 900`.

## Development

Use Node.js 24 and MinGW GCC on Windows. Install dependencies with `npm install`, compile the backend with `npm run build:engine`, and bundle the React + TypeScript dashboard with `npm run build`. With the engine running, `npm run dev` starts Vite with API and proxy forwarding.

Choose a routing policy and send a burst. Each burst uses up to six concurrent requests. The throughput chart covers the last 60 complete seconds. Distribution shows cumulative completed requests across policies. Counters reset on restart.

## API

| Method and path | Behavior |
|---|---|
| GET /api/status | Health, policy, server counters, latency, and throughput history |
| PUT /api/algorithm | JSON body with an algorithm of round_robin, least_connections, weighted_least_load, or adaptive_priority |
| GET /api/requests?limit=25 | Latest completed proxy requests, newest first. Limit 1–100 |
| GET /proxy/work | Forward to a healthy local demo server |
| GET /dashboard | Open the compiled dashboard |

## Verification

With the demo stopped, run `python tests/smoke.py`. It starts its own processes, verifies routing against real HTTP responses, stops all three backends, checks HTTP 503, and restarts one backend to test recovery. Ports 8080 and 9001–9003 must be free.

## Routing policies and animation

Weighted Least Load scores each healthy node by its estimated service time multiplied by one plus its active requests. The estimate starts at 100 ms and incorporates each successful response with a 30% weight.

Adaptive Priority queues requests until a healthy node is idle, then chooses the idle node with the shortest estimated service time. High priority goes first, with arrival order breaking ties. Each second of waiting promotes a request one level, up to high. Use the priority selector or request `/proxy/work?priority=high`. Requests without a priority use normal.

The live flow map replays new dispatches since the previous status poll. Travel time is illustrative. The status endpoint retains the latest 100 dispatches, so very high traffic can exceed one polling window.

