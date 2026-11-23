# LoadSphere Relay

LoadSphere is a deterministic C11 simulator for campus registration traffic, server outages, and workload-based scaling.

## Build and run

From the project directory in PowerShell:

```powershell
gcc -std=c11 -Wall -Wextra -Wpedantic -O2 loadsphere.c -o loadsphere.exe
.\test.ps1
.\loadsphere.exe
```

Try these commands at the prompt:

```text
load scenarios/registration.ls
policy adaptive
trace 1
step 4
status
job 1
run
compare 10
export 10 results.csv
save replay.ls
```

Enter `help` for all commands. Servers and jobs receive sequential IDs starting at 1. Server states are 0 active, 1 standby, and 2 failed. Job states are 0 future, 1 pending, 2 queued, 3 running, and 4 complete. Priorities are 0 low, 1 medium, and 2 high. The current tick is the next tick to process. Schedule an incident at that tick to apply it on the next step.

## Subprocess interface

Launch `loadsphere --stdio` and send one UTF-8 line per command. Each command returns one flushed JSON object. Use `status` for server snapshots, `job ID` for request details, and `export WINDOW PATH` for a comparison CSV. Interactive `trace` emits plain text. In subprocess mode, `step 1` includes ordered events and `compare WINDOW` returns four policy rows as JSON. The interactive comparison still prints CSV. A value of -1 means a request has yet to start or finish. An assigned server ID of 0 means the request is unassigned.

## Scheduler and replay

Round Robin rotates through active server IDs. Least Connections uses an indexed binary min-heap that is rebuilt at each tick and updated after each assignment. Weighted Least Load scans servers and sums per-job service durations. The adaptive policy uses a binary priority heap for incoming requests and orders per-server linked queues by effective priority. Each five waiting ticks raises effective priority by one level, up to HIGH. Pending requests use a bounded circular queue. Request IDs are sequential, so a directly indexed table gives constant-time lookup.

Failures release unfinished work and preserve its remaining service time. The default scaling policy starts standby capacity after two overloaded ticks and removes idle capacity after five ticks, keeping one active server when possible. A recovery can resume a blocked workload. The simulator supports up to 64 servers, 10,000 jobs, 20,000 scheduled events, and one million ticks.

Scenario files begin with `LOADSPHERE 1` and store setup, arrivals, and incidents as commands. Saving captures replay inputs, and loading starts at tick zero. A comparison starts each policy from the same scenario. The observation window counts completions in intervals ending at or before the selected tick. Drain metrics use completed requests. Blank CSV cells indicate unavailable averages.

## Capacity lab

To sweep a single server with capacity 8 work units per tick, start a fresh
session and enter:

```text
server 8 0
scale 0 4 2 5
benchmark 4 20 10
```

The arguments are maximum offered requests per tick, an even observation
window of at least 20 ticks, and an end-to-end latency target in ticks. Each
trial offers a repeating mix of work sizes 2, 2, 1, and 8. It uses the selected
policy and initial server setup. Each rate starts fresh and leaves the live
simulation state intact. The first half warms up the pool. The second half
measures throughput and supplies the arrival cohort for deadline checks.

A rate passes when its nearest-rank p95 turnaround meets the target, at least
99% of its measured arrivals meet their deadline, and mean end-of-tick
in-flight count increases by at most one between the last two quarter
segments. Follow-up runs through the last cohort deadline if work remains.
The percentile sample counts completed cohort requests, while deadline misses
include unfinished overdue requests. A null highest passing rate means every
tested rate failed.

To compare outage recovery with and without standby scaling:

```text
load scenarios/registration.ls
export 10 scaling-on.csv
scale 0 4 2 5
export 10 scaling-off.csv
```

Compare emits offered request and work rates, waiting and in-flight samples,
and throughput over the observation window. The appended percentiles and
10-tick deadline results use arrivals in that window, followed through the
drain. CSV capacity utilization covers the observation window and drain.
Benchmark capacity utilization covers the full observation window, including
warm-up. Status capacity utilization covers all ticks processed so far.

Busy utilization measures the fraction of active ticks with service. Capacity
utilization divides actual work processed by active work capacity. A capacity-4
server finishing one 1-unit job every tick is 100 percent busy and uses
25 percent of its work capacity. Metric units are simulated ticks and work
units. Use a real load test to measure HTTP latency, errors, CPU, memory, disk,
or network usage.

## Desktop dashboard

Build the C executable first, then run:

```powershell
python dashboard.py
```

The dashboard uses Python's built-in Tkinter library. It starts on
**Registration outage** with the adaptive policy selected.

1. Play or step to tick 4. A tick label shows the next tick to process, so the
   failure scheduled for tick 3 has just happened. Amber pulses show work
   transferred from a failed server. Green pulses show new assignments.
2. Click a server lane to filter the timeline. Click a request in the flow or
   timeline to inspect its work, timing, and assignment decisions.
3. Open **Compare** and run the four-policy replay at a 10-tick window. To
   compare scaling, reset the simulation, toggle **Auto-scale**, and repeat.
4. Select **Capacity sweep** from the Simulation scenario picker. Open
   **Capacity** and run the preset 4 / 20 / 10 sweep. Select a point or table
   row to inspect the result.

The other presets are **Steady traffic**, **Mixed workload**, **Two-job
timing**, and **Recovery edge case**. All six are runnable through the C
terminal using their scenario files. Run both test suites after rebuilding:

```powershell
.\test.ps1
python -B test_dashboard.py
```

## Local browser dashboard

Build the C executable using the command at the top of this README, then start
the web app from the project directory:

```powershell
node web/server.mjs
```

Open http://127.0.0.1:4173 in your browser. The app uses built-in Node.js modules
and browser JavaScript, so there are no npm packages to install. It runs
offline and serves one simulation session per server process. Use one browser
tab for a demo. Stop the local server with Ctrl+C.

- **Simulation:** Open Registration outage and step to tick 04. Green pulses
  show assignments and amber pulses show failure transfers. Click a request
  or server for its history. The tick shown is the next tick to process.
- **Compare policies:** Run all four policies over the same observation window
  and download the comparison CSV. To test the effect of scaling, reset the
  simulation, toggle Auto-scale, and run the comparison again.
- **Capacity sweep:** Select the Capacity sweep scenario in Simulation, then
  open the Capacity sweep tab and use its default 4 / 20 / 10 settings. Select a
  plotted point or a rate in the table to see why it passed or failed.
- **Test fixtures:** Use Two-job timing and Recovery edge case for known
  completion ticks, or run `test.ps1` to check the C engine and its event responses.
