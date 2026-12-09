<#
.SYNOPSIS
  Removes AgvProxy: stops and unregisters the scheduled task, removes the firewall rule,
  and optionally deletes the install folder.
.EXAMPLE
  .\uninstall.ps1
  .\uninstall.ps1 -RemoveFiles
#>
[CmdletBinding()]
param(
  [int]$ListenPort = 3128,
  [string]$InstallDir = "$env:ProgramData\AgvProxy",
  [string]$TaskName = 'AgvProxy',
  [string]$FirewallRuleName = "AgvProxy inbound $ListenPort",
  [switch]$RemoveFiles
)
$ErrorActionPreference = 'Continue'
$task = $TaskName
$fw = $FirewallRuleName
$exePath = Join-Path $InstallDir 'AgvProxy.exe'
if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw 'Run this script from an elevated PowerShell (Run as administrator).'
}
Stop-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue
Get-Process AgvProxy -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exePath } | Stop-Process -Force
Unregister-ScheduledTask -TaskName $task -Confirm:$false -ErrorAction SilentlyContinue
Get-NetFirewallRule -DisplayName $fw -ErrorAction SilentlyContinue | Remove-NetFirewallRule
if ($RemoveFiles) { Remove-Item $InstallDir -Recurse -Force -ErrorAction SilentlyContinue }
Write-Host 'AgvProxy removed. Clear the proxy settings on the camera.'
