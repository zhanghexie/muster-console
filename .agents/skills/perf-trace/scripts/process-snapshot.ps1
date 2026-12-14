# Use a single CIM snapshot to bind the counters to process creation time.
$ErrorActionPreference = 'Stop'
Get-CimInstance Win32_Process | ForEach-Object {
  $role = if ($_.CommandLine -match '(?:^|\s)--type=([\w-]+)') { $Matches[1] } else { $null }
  [PSCustomObject]@{
    pid = [int]$_.ProcessId
    parentPid = [int]$_.ParentProcessId
    started = if ($_.CreationDate) { $_.CreationDate.ToUniversalTime().Ticks.ToString() } else { $null }
    name = $_.Name
    denied = [string]::IsNullOrEmpty($_.CommandLine)
    role = $role
    asNode = $_.CommandLine -match '(?:^|\s)--run-as-node\b'
    cpuMs = if ($null -ne $_.KernelModeTime -and $null -ne $_.UserModeTime) { ([double]$_.KernelModeTime + [double]$_.UserModeTime) / 10000 }
    rssBytes = $_.WorkingSetSize
    privateBytes = $_.PrivatePageCount
  }
} | ConvertTo-Json -Depth 3 -Compress
