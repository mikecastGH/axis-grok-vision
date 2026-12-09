<#
.SYNOPSIS
  Removes AgvRelay: stops and unregisters the scheduled task, removes the firewall rule,
  and optionally deletes the install folder (including the generated private CA and server keys).
.EXAMPLE
  .\uninstall-relay.ps1
  .\uninstall-relay.ps1 -RemoveFiles
#>
[CmdletBinding()]
param(
  [int]$ListenPort = 8443,
  [string]$InstallDir = "$env:ProgramData\AgvRelay",
  [string]$TaskName = 'AgvRelay',
  [string]$FirewallRuleName = "AgvRelay inbound $ListenPort",
  [switch]$RemoveFiles
)
$ErrorActionPreference = 'Continue'
$task = $TaskName
$fw = $FirewallRuleName
$exePath = Join-Path $InstallDir 'AgvRelay.exe'
if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw 'Run this script from an elevated PowerShell (Run as administrator).'
}
Stop-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue
Get-Process AgvRelay -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exePath } | Stop-Process -Force
Unregister-ScheduledTask -TaskName $task -Confirm:$false -ErrorAction SilentlyContinue
Get-NetFirewallRule -DisplayName $fw -ErrorAction SilentlyContinue | Remove-NetFirewallRule
if ($RemoveFiles) {
  Remove-Item $InstallDir -Recurse -Force -ErrorAction SilentlyContinue
  Write-Host "Deleted $InstallDir, including the generated certificates."
}
Write-Host 'AgvRelay removed. Remove the "AGV Local CA" certificate from the camera if you uploaded it, and repoint the snapshot recipients.'
