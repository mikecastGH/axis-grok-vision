<#
.SYNOPSIS
  Installs AgvRelay, a narrow HTTPS relay, as a startup scheduled task, and generates its own
  private CA and server certificate.

.DESCRIPTION
  AgvRelay lets a camera on an isolated network upload snapshots over HTTPS to a host on the
  same network. The relay forwards only POST /api/ingest/snapshot to your deployed app and answers
  Expect: 100-continue locally for the camera. No certificates ship with this kit: the installer
  creates a private CA (10 years) and a server certificate for the listen address (5 years) on
  first run, keeps the keys in an ACL-locked folder, and exports only the CA's public certificate
  so you can upload it to the camera as a CA certificate.

  Run from an elevated PowerShell (Run as administrator):
    .\install-relay.ps1 -ListenAddress 192.168.x.x -CameraAddress 192.168.x.x `
        -UpstreamUrl https://YOUR_APP_HOST/api/ingest/snapshot
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$ListenAddress,
  [Parameter(Mandatory = $true)][string]$CameraAddress,
  [Parameter(Mandatory = $true)][string]$UpstreamUrl,
  [int]$ListenPort = 8443,
  [string]$InstallDir = "$env:ProgramData\AgvRelay",
  # Scheduled task and firewall rule names. Change them to run a second copy side by side.
  [string]$TaskName = 'AgvRelay',
  [string]$FirewallRuleName = "AgvRelay inbound $ListenPort"
)

$ErrorActionPreference = 'Stop'
$task    = $TaskName
$fw      = $FirewallRuleName
$exePath = Join-Path $InstallDir 'AgvRelay.exe'
$certDir = Join-Path $InstallDir 'certs'

function Assert-IPv4([string]$value, [string]$name) {
  $ip = $null
  if (-not [System.Net.IPAddress]::TryParse($value, [ref]$ip) -or $ip.AddressFamily -ne 'InterNetwork') {
    throw "$name must be an IPv4 address."
  }
}
Assert-IPv4 $ListenAddress 'ListenAddress'
Assert-IPv4 $CameraAddress 'CameraAddress'
if (-not ($UpstreamUrl.StartsWith('https://') -and $UpstreamUrl.EndsWith('/api/ingest/snapshot'))) {
  throw 'UpstreamUrl must start with https:// and end with /api/ingest/snapshot.'
}
if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw 'Run this script from an elevated PowerShell (Run as administrator).'
}

function New-Pass {
  $b = New-Object byte[] 24
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
  return ([Convert]::ToBase64String($b).Replace('+','A').Replace('/','B').Replace('=',''))
}
$script:createdKeys = New-Object System.Collections.ArrayList
function New-ExportableRsa([string]$tag) {
  $p = New-Object System.Security.Cryptography.CngKeyCreationParameters
  $p.ExportPolicy = [System.Security.Cryptography.CngExportPolicies]::AllowExport -bor [System.Security.Cryptography.CngExportPolicies]::AllowPlaintextExport
  $p.Parameters.Add([System.Security.Cryptography.CngProperty]::new('Length', [BitConverter]::GetBytes(2048), [System.Security.Cryptography.CngPropertyOptions]::None))
  $name = 'AgvRelayInstall-' + $tag + '-' + [Guid]::NewGuid().ToString('N')
  $k = [System.Security.Cryptography.CngKey]::Create([System.Security.Cryptography.CngAlgorithm]::Rsa, $name, $p)
  [void]$script:createdKeys.Add($k)
  return (New-Object System.Security.Cryptography.RSACng -ArgumentList $k)
}

$here = Split-Path -Parent $MyInvocation.MyCommand.Path

# Stop an older AgvRelay only.
if (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue) { Stop-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue }
Get-Process AgvRelay -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exePath } | Stop-Process -Force

# 1. Compile
New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
Copy-Item (Join-Path $here 'AgvRelay.cs') (Join-Path $InstallDir 'AgvRelay.cs') -Force
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) { $csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe' }
if (-not (Test-Path $csc)) { throw '.NET Framework 4.x compiler (csc.exe) not found.' }
& $csc /nologo /target:winexe /optimize+ "/out:$InstallDir\AgvRelay.exe" "$InstallDir\AgvRelay.cs"
if ($LASTEXITCODE -ne 0) { throw "csc failed with exit code $LASTEXITCODE" }

# 2. Config
@(
  '# AgvRelay settings',
  "listen_address=$ListenAddress",
  "listen_port=$ListenPort",
  "upstream_url=$UpstreamUrl"
) | Set-Content -Path (Join-Path $InstallDir 'relay.conf') -Encoding ASCII
@(
  "# Source IPs allowed to use the HTTPS relay: the camera's IP. Re-read on every connection.",
  $CameraAddress
) | Set-Content -Path (Join-Path $InstallDir 'relay-sources.txt') -Encoding ASCII

# 3. Private CA + server certificate (generated here, never shipped)
New-Item -ItemType Directory -Path (Join-Path $certDir 'ca') -Force | Out-Null
& icacls $certDir /inheritance:r /grant:r 'SYSTEM:(OI)(CI)F' 'Administrators:(OI)(CI)F' | Out-Null
$HA  = [System.Security.Cryptography.HashAlgorithmName]::SHA256
$PAD = [System.Security.Cryptography.RSASignaturePadding]::Pkcs1
$X   = 'System.Security.Cryptography.X509Certificates'
$caPublicPem = Join-Path $InstallDir 'AGV-Local-CA.crt'
try {
  if (-not ((Test-Path (Join-Path $certDir 'ca\AgvLocalCA.pfx')) -and (Test-Path (Join-Path $certDir 'relay-server.pfx')))) {
    $nb = [DateTimeOffset]::UtcNow.AddDays(-1)
    $caKey = New-ExportableRsa 'ca'
    $caReq = New-Object "$X.CertificateRequest" -ArgumentList @('CN=AGV Local CA', $caKey, $HA, $PAD)
    $caReq.CertificateExtensions.Add((New-Object "$X.X509BasicConstraintsExtension" -ArgumentList @($true, $true, 0, $true)))
    $caReq.CertificateExtensions.Add((New-Object "$X.X509KeyUsageExtension" -ArgumentList @(([System.Security.Cryptography.X509Certificates.X509KeyUsageFlags]'KeyCertSign, CrlSign'), $true)))
    $caReq.CertificateExtensions.Add((New-Object "$X.X509SubjectKeyIdentifierExtension" -ArgumentList @($caReq.PublicKey, $false)))
    $caCert = $caReq.CreateSelfSigned($nb, $nb.AddYears(10))

    $srvKey = New-ExportableRsa 'srv'
    $sReq = New-Object "$X.CertificateRequest" -ArgumentList @("CN=$ListenAddress", $srvKey, $HA, $PAD)
    $sReq.CertificateExtensions.Add((New-Object "$X.X509BasicConstraintsExtension" -ArgumentList @($false, $false, 0, $true)))
    $sReq.CertificateExtensions.Add((New-Object "$X.X509KeyUsageExtension" -ArgumentList @(([System.Security.Cryptography.X509Certificates.X509KeyUsageFlags]'DigitalSignature, KeyEncipherment'), $true)))
    $oids = New-Object System.Security.Cryptography.OidCollection
    [void]$oids.Add((New-Object System.Security.Cryptography.Oid('1.3.6.1.5.5.7.3.1', 'Server Authentication')))
    $sReq.CertificateExtensions.Add((New-Object "$X.X509EnhancedKeyUsageExtension" -ArgumentList @($oids, $false)))
    $sReq.CertificateExtensions.Add((New-Object "$X.X509SubjectKeyIdentifierExtension" -ArgumentList @($sReq.PublicKey, $false)))
    $sb = New-Object "$X.SubjectAlternativeNameBuilder"
    $sb.AddIpAddress([System.Net.IPAddress]::Parse($ListenAddress))
    $sReq.CertificateExtensions.Add($sb.Build($false))
    $serial = New-Object byte[] 16
    [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($serial)
    $serial[0] = $serial[0] -band 0x7F
    if ($serial[0] -eq 0) { $serial[0] = 1 }
    $srvPub  = $sReq.Create($caCert, $nb, $nb.AddYears(5), $serial)
    $srvCert = [System.Security.Cryptography.X509Certificates.RSACertificateExtensions]::CopyWithPrivateKey($srvPub, $srvKey)

    $srvPw = New-Pass
    [IO.File]::WriteAllBytes((Join-Path $certDir 'ca\AgvLocalCA.pfx'), $caCert.Export([System.Security.Cryptography.X509Certificates.X509ContentType]::Pfx, (New-Pass)))
    [IO.File]::WriteAllBytes((Join-Path $certDir 'relay-server.pfx'), $srvCert.Export([System.Security.Cryptography.X509Certificates.X509ContentType]::Pfx, $srvPw))
    [IO.File]::WriteAllText((Join-Path $certDir 'relay.pfx.pass'), $srvPw)
    $caPub = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2 -ArgumentList (,$caCert.RawData)
    Write-Host 'Generated a new private CA and relay server certificate.'
  } else {
    $caPub = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2 -ArgumentList (,(Join-Path $certDir 'ca-public.crt'))
    Write-Host 'Existing relay certificates reused.'
  }
} finally {
  foreach ($k in @($script:createdKeys)) { try { $k.Delete() } catch { } }
  $script:createdKeys.Clear()
}

# Export only the CA public certificate (PEM) for upload to the camera.
$b64 = [Convert]::ToBase64String($caPub.RawData)
$lines = [regex]::Matches($b64, '.{1,64}') | ForEach-Object { $_.Value }
[IO.File]::WriteAllText((Join-Path $certDir 'ca-public.crt'), "-----BEGIN CERTIFICATE-----`n" + ($lines -join "`n") + "`n-----END CERTIFICATE-----`n", [Text.Encoding]::ASCII)
Copy-Item (Join-Path $certDir 'ca-public.crt') $caPublicPem -Force
$fp = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($caPub.RawData)).Replace('-', ':')
Write-Host "CA public certificate: $caPublicPem"
Write-Host "CA SHA-256 fingerprint: $fp"

# 4. Firewall: only the camera may reach the relay, only on the listen address and port.
Get-NetFirewallRule -DisplayName $fw -ErrorAction SilentlyContinue | Remove-NetFirewallRule
New-NetFirewallRule -DisplayName $fw -Direction Inbound -Action Allow -Protocol TCP `
  -LocalAddress $ListenAddress -LocalPort $ListenPort -RemoteAddress $CameraAddress `
  -Program (Join-Path $InstallDir 'AgvRelay.exe') -Profile Any -Enabled True | Out-Null

# 5. Scheduled task: at startup, SYSTEM, restart on failure.
$action    = New-ScheduledTaskAction -Execute (Join-Path $InstallDir 'AgvRelay.exe') -WorkingDirectory $InstallDir
$trigger   = New-ScheduledTaskTrigger -AtStartup
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
$settings  = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) `
  -ExecutionTimeLimit (New-TimeSpan -Seconds 0) -MultipleInstances IgnoreNew -StartWhenAvailable
Register-ScheduledTask -TaskName $task -Action $action -Trigger $trigger -Principal $principal -Settings $settings `
  -Description 'Narrow HTTPS relay for camera snapshot uploads from an isolated network.' -Force | Out-Null
Start-ScheduledTask -TaskName $task
Start-Sleep -Seconds 5

$listening = Get-NetTCPConnection -LocalPort $ListenPort -State Listen -ErrorAction SilentlyContinue |
  Where-Object { $_.LocalAddress -eq $ListenAddress }
if ($listening) {
  Write-Host "AgvRelay is listening on ${ListenAddress}:$ListenPort (TLS)."
} else {
  Write-Warning "AgvRelay is not listening on ${ListenAddress}:$ListenPort yet. Check $InstallDir\relay.log."
}
Write-Host "Upstream: $UpstreamUrl"
Write-Host "On the camera: upload $caPublicPem as a CA certificate, then point the HTTPS snapshot recipients at https://${ListenAddress}:$ListenPort/api/ingest/snapshot."
