<#
.SYNOPSIS
  Installs AgvProxy, a minimal allowlisted HTTP CONNECT proxy, as a startup scheduled task.

.DESCRIPTION
  AgvProxy lets a camera on an isolated network reach only the hosts listed in allow.txt
  (for example your MQTT broker and your app). It compiles AgvProxy.cs with the .NET Framework
  compiler that ships with Windows, writes the config files, adds a narrow firewall rule, and
  registers a scheduled task that runs as SYSTEM at startup.

  Run from an elevated PowerShell (Run as administrator):
    .\install.ps1 -ListenAddress 192.168.x.x -CameraAddress 192.168.x.x `
        -AllowedTargets 'YOUR_BROKER_HOST:8883','YOUR_BROKER_HOST:8084','YOUR_APP_HOST:443'

  Use placeholder addresses only in documentation; pass your real addresses on the command line.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$ListenAddress,
  [Parameter(Mandatory = $true)][string]$CameraAddress,
  [Parameter(Mandatory = $true)][string[]]$AllowedTargets,
  [int]$ListenPort = 3128,
  [string]$InstallDir = "$env:ProgramData\AgvProxy",
  # Scheduled task and firewall rule names. Change them to run a second copy side by side.
  [string]$TaskName = 'AgvProxy',
  [string]$FirewallRuleName = "AgvProxy inbound $ListenPort"
)

$ErrorActionPreference = 'Stop'
$task = $TaskName
$fw = $FirewallRuleName
$exePath = Join-Path $InstallDir 'AgvProxy.exe'

function Assert-IPv4([string]$value, [string]$name) {
  $ip = $null
  if (-not [System.Net.IPAddress]::TryParse($value, [ref]$ip) -or $ip.AddressFamily -ne 'InterNetwork') {
    throw "$name must be an IPv4 address."
  }
}
Assert-IPv4 $ListenAddress 'ListenAddress'
Assert-IPv4 $CameraAddress 'CameraAddress'
foreach ($t in $AllowedTargets) {
  if ($t -notmatch '^[a-z0-9.-]+:[0-9]{1,5}$') { throw "AllowedTargets entries must look like host:port (got '$t')." }
}
if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw 'Run this script from an elevated PowerShell (Run as administrator).'
}

$here = Split-Path -Parent $MyInvocation.MyCommand.Path
New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null

# Stop an older copy of this task only.
if (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue) {
  Stop-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue
}
# Stop only the process started from this install folder (never other programs with a similar name).
Get-Process AgvProxy -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exePath } | Stop-Process -Force

# Compile
Copy-Item (Join-Path $here 'AgvProxy.cs') (Join-Path $InstallDir 'AgvProxy.cs') -Force
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) { $csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe' }
if (-not (Test-Path $csc)) { throw '.NET Framework 4.x compiler (csc.exe) not found.' }
& $csc /nologo /target:winexe /optimize+ "/out:$InstallDir\AgvProxy.exe" "$InstallDir\AgvProxy.cs"
if ($LASTEXITCODE -ne 0) { throw "csc failed with exit code $LASTEXITCODE" }

# Config
@(
  '# AgvProxy settings',
  "listen_address=$ListenAddress",
  "listen_port=$ListenPort"
) | Set-Content -Path (Join-Path $InstallDir 'proxy.conf') -Encoding ASCII
@(
  '# Exact host:port pairs the camera may open a CONNECT tunnel to (lowercase). Re-read on every connection.'
) + ($AllowedTargets | ForEach-Object { $_.ToLowerInvariant() }) | Set-Content -Path (Join-Path $InstallDir 'allow.txt') -Encoding ASCII
@(
  "# Source IPs allowed to use the proxy: the camera's IP. Re-read on every connection.",
  $CameraAddress
) | Set-Content -Path (Join-Path $InstallDir 'sources.txt') -Encoding ASCII

# Folder ACL: SYSTEM and Administrators full, Users read.
& icacls $InstallDir /inheritance:r /grant:r 'SYSTEM:(OI)(CI)F' 'Administrators:(OI)(CI)F' 'Users:(OI)(CI)RX' | Out-Null

# Firewall: only the camera may reach the proxy, only on the listen address and port.
Get-NetFirewallRule -DisplayName $fw -ErrorAction SilentlyContinue | Remove-NetFirewallRule
New-NetFirewallRule -DisplayName $fw -Direction Inbound -Action Allow -Protocol TCP `
  -LocalAddress $ListenAddress -LocalPort $ListenPort -RemoteAddress $CameraAddress `
  -Program (Join-Path $InstallDir 'AgvProxy.exe') -Profile Any -Enabled True | Out-Null

# Scheduled task: at startup, SYSTEM, restart on failure.
$action    = New-ScheduledTaskAction -Execute (Join-Path $InstallDir 'AgvProxy.exe') -WorkingDirectory $InstallDir
$trigger   = New-ScheduledTaskTrigger -AtStartup
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
$settings  = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) `
  -ExecutionTimeLimit (New-TimeSpan -Seconds 0) -MultipleInstances IgnoreNew -StartWhenAvailable
Register-ScheduledTask -TaskName $task -Action $action -Trigger $trigger -Principal $principal -Settings $settings `
  -Description 'Allowlisted CONNECT proxy for a camera on an isolated network.' -Force | Out-Null
Start-ScheduledTask -TaskName $task
Start-Sleep -Seconds 4

$listening = Get-NetTCPConnection -LocalPort $ListenPort -State Listen -ErrorAction SilentlyContinue |
  Where-Object { $_.LocalAddress -eq $ListenAddress }
if ($listening) {
  Write-Host "AgvProxy is listening on ${ListenAddress}:$ListenPort."
} else {
  Write-Warning "AgvProxy is not listening on ${ListenAddress}:$ListenPort yet. Check $InstallDir\proxy.log."
}
Write-Host "Allow list: $($AllowedTargets -join ', ')"
Write-Host "Allowed source: $CameraAddress"
Write-Host "On the camera, set the HTTP/HTTPS proxy to http://${ListenAddress}:$ListenPort (no credentials)."
