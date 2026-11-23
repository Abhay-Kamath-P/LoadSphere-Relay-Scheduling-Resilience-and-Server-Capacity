$ErrorActionPreference = 'Stop'

function Invoke-Simulation($commands) {
    $responses = @($commands | .\loadsphere.exe --stdio | ForEach-Object { ConvertFrom-Json $_ })
    if ($LASTEXITCODE -ne 0 -or $responses.Count -ne $commands.Count -or $responses.ok -contains $false) {
        throw 'Unexpected protocol response'
    }
    return $responses
}

$timing = Invoke-Simulation @('server 2 0', 'add 0 3 0', 'add 0 1 1', 'run', 'job 1', 'job 2')
if ($timing[4].first -ne 0 -or $timing[4].finish -ne 2 -or
    $timing[5].first -ne 2 -or $timing[5].finish -ne 3) { throw 'FIFO timing mismatch' }

$failure = Invoke-Simulation @('server 2 0', 'add 0 5 0', 'fail 1 1', 'step 2',
    'job 1', 'run', 'recover 3 1', 'run', 'job 1')
if ($failure[4].remaining -ne 3 -or $failure[5].status -ne 'blocked' -or
    $failure[7].status -ne 'complete' -or $failure[8].first -ne 0 -or
    $failure[8].finish -ne 5 -or $failure[8].wait -ne 2) { throw 'Recovery mismatch' }

$aging = Invoke-Simulation @('server 1 0', 'policy adaptive', 'add 0 20 2',
    'add 0 1 0', 'step 10', 'job 2', 'run')
if ($aging[5].effective -ne 2 -or $aging[5].wait -ne 10) { throw 'Aging mismatch' }

$scaling = Invoke-Simulation @('server 1 0', 'server 1 1', 'add 0 10 0',
    'step 2', 'status', 'step 5', 'status')
if ($scaling[4].servers[1].state -ne 0 -or $scaling[6].servers[1].state -ne 1) {
    throw 'Scaling mismatch'
}

foreach ($policy in @('rr', 'least', 'weighted', 'adaptive')) {
    $results = Invoke-Simulation @('load scenarios/registration.ls', "policy $policy",
        'run', 'status', 'reset', 'run', 'status')
    if ($results[2].status -ne 'complete' -or $results[3].completed -ne 10 -or
        (ConvertTo-Json -Depth 6 $results[3] -Compress) -cne
        (ConvertTo-Json -Depth 6 $results[6] -Compress)) { throw "Replay mismatch for $policy" }
}

$capacity = Invoke-Simulation @('server 4 0', 'add 0 1 0', 'add 1 1 0', 'step 2', 'status')
$snapshot = $capacity[-1]
if ($snapshot.servers[0].busy_utilization -ne 1 -or $snapshot.capacity_utilization -ne 0.25 -or
    $snapshot.processed_work -ne 2 -or $snapshot.available_work -ne 8 -or
    $snapshot.throughput -ne 1 -or $snapshot.arrival_rate -ne 1) { throw 'Capacity accounting mismatch' }

$benchmark = Invoke-Simulation @('server 8 0', 'scale 0 4 2 5', 'benchmark 2 20 20', 'status')
if ($benchmark[2].highest_passing_rate -ne 1 -or !$benchmark[2].rates[0].passed -or
    $benchmark[2].rates[1].passed -or $benchmark[3].tick -ne 0 -or $benchmark[3].requests -ne 0) {
    throw 'Capacity benchmark classification or isolation mismatch'
}
$overload = Invoke-Simulation @('server 1 0', 'benchmark 1 20 2')
if ($null -ne $overload[1].highest_passing_rate -or $overload[1].rates[0].deadline_misses -le 0) {
    throw 'Overdue arrivals must count as deadline misses'
}

$csv = @(@('server 1 0', 'add 0 1 0', 'add 0 1 0', 'add 0 1 0', 'add 0 1 0',
    'add 0 1 0', 'compare 5', 'quit') | .\loadsphere.exe |
    ForEach-Object { $_ -replace '^loadsphere> ', '' } |
    Where-Object { $_ -match '^(policy,status|rr,)' } | ConvertFrom-Csv)
if ($csv.Count -ne 1 -or $csv[0].p50 -ne '3' -or $csv[0].p95 -ne '5' -or
    $csv[0].p99 -ne '5' -or $csv[0].latency_samples -ne '5' -or $csv[0].peak_waiting -ne '4') {
    throw 'Comparison percentile or queue metrics mismatch'
}
$events = Invoke-Simulation @('server 1 0', 'add 0 1 0', 'step 1', 'compare 5')
if (($events[2].events.kind -join ',') -ne 'arrival,assign,start,complete' -or
    !$events[2].events[1].reason -or $events[3].rows.Count -ne 4) {
    throw 'Dashboard event or comparison response mismatch'
}
$jsonRow = (Invoke-Simulation @('load scenarios/timing.ls', 'compare 5'))[-1].rows[0]
if ($jsonRow.window_completed -ne 2 -or $jsonRow.p95 -ne 3) {
    throw 'Timing scenario machine comparison mismatch'
}
$release = Invoke-Simulation @('load scenarios/recovery.ls', 'step 1', 'step 1')
$transfer = @($release[2].events | Where-Object kind -eq 'redistribute')
if ($transfer.Count -ne 1 -or $transfer[0].remaining -ne 3) {
    throw 'The event stream must preserve remaining work on release'
}
Write-Output 'Backend checks passed'
