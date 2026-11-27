param([ValidateRange(0,3000)][int]$DelayB = 500)
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$demo = (Resolve-Path './build/loadsphere-v2-demo.exe').Path
$balancer = (Resolve-Path './build/loadsphere-v2-balancer.exe').Path

function Start-Listener($exe, $arguments, $port, $children) {
    $log = Join-Path $PSScriptRoot "build/start-$PID-$port.log"
    $child = Start-Process $exe -ArgumentList $arguments -PassThru -WindowStyle Hidden -RedirectStandardError $log
    $children.Add($child)
    if (!$child.WaitForExit(300)) { return $child }
    $detail = Get-Content $log -Raw
    if ($detail -match 'Cannot listen.*Winsock 10048') { return }
    throw "Startup failed on port $port. $detail"
}

function Get-Dashboard($port) {
    $client = New-Object Net.WebClient
    $client.Proxy = $null
    try {
        $root = "http://127.0.0.1:$port"
        $html = $client.DownloadString("$root/")
        if ($html -notmatch '<title>LoadSphere' -or $html -notmatch 'src="(/assets/[^"]+\.js)"') { return $false }
        $script = $Matches[1]
        if ($client.DownloadData("$root$script").Length -eq 0) { return $false }
        $status = $client.DownloadString("$root/api/status") | ConvertFrom-Json
        return ($null -ne $status.dispatches -and $status.servers.Count -eq 3 -and $status.algorithm -in @('round_robin','least_connections','weighted_least_load','adaptive_priority'))
    } catch { return $false } finally { $client.Dispose() }
}

foreach ($slot in 0..9) {
        $port = 8080 + $slot
        $first = 9001 + 3 * $slot
        $state = Join-Path $PSScriptRoot "build/session-$port.lock"
        try {
            $session = [IO.File]::Open($state, 'OpenOrCreate', 'ReadWrite', 'None')
        } catch [IO.IOException] {
            if (Get-Dashboard $port) { Write-Host "LoadSphere is already running at http://127.0.0.1:$port"; return }
            continue
        }
        $children = New-Object 'System.Collections.Generic.List[System.Diagnostics.Process]'
        try {
            $ready = $true
            foreach ($node in @(@('A',80),@('B',$DelayB),@('C',100))) {
                $nodePort = $first + $children.Count
                if (!(Start-Listener $demo @($node[0],$node[1],$nodePort) $nodePort $children)) { $ready=$false; break }
            }
            if (!$ready) { continue }
            $engine = Start-Listener $balancer @($port,$first) $port $children
            if (!$engine) { continue }
            if (!(Get-Dashboard $port)) {
                throw "Port $port opened, but the dashboard HTML, JavaScript, or status API failed its HTTP startup check. Run npm start from your local Windows PowerShell terminal."
            }
            Set-Content -LiteralPath (Join-Path $PSScriptRoot 'build/active-port.txt') -Value $port
            Write-Host "LoadSphere dashboard: http://127.0.0.1:$port (Ctrl+C to stop)"
            Write-Host "Backend ports: $first through $($first+2)"
            while (!$engine.HasExited) { Start-Sleep -Milliseconds 500; $engine.Refresh() }
            if ($engine.ExitCode -ne 0) { throw "Balancer exited with code $($engine.ExitCode)." }
            return
        } finally {
            foreach ($child in $children) { if (!$child.HasExited) { $child.Kill(); $child.WaitForExit() }; $child.Dispose() }
            $session.Dispose()
        }
    }
throw 'All ten local port groups are occupied.'
