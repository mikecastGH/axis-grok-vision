<#
.SYNOPSIS
  Installs AgvProxy and AgvRelay side by side in a throwaway folder on test ports, checks that they
  work, then removes everything it created.

.DESCRIPTION
  Use this to confirm the installers work on a Windows PC before you install them for real. It
  binds only to 127.0.0.1, uses its own scheduled task names, firewall rule names, folder and ports,
  and never touches any other AgvProxy or AgvRelay install. It needs outbound internet only for the
  two example hosts used to check the proxy allow list.

  Checks:
    * both installers run, compile and start a startup scheduled task (SYSTEM)
    * a narrow firewall rule exists for each
    * the proxy accepts CONNECT to an allow-listed host and refuses others and non-CONNECT requests
    * the relay serves TLS with the generated "AGV Local CA" and the server certificate matches it
    * the relay answers 401 without credentials, 405 for GET and 404 for other paths, and forwards an
      authenticated request upstream
    * the proxy refuses to tunnel to loopback or private addresses, and a real TLS handshake works through
      an allow-listed tunnel
    * the installers did not add anything to the Windows certificate stores
    * uninstall removes the tasks, firewall rules, processes and files

  Run from an elevated PowerShell (Run as administrator):
    powershell -NoProfile -ExecutionPolicy Bypass -File .\smoke-test.ps1
#>
[CmdletBinding()]
param(
  [string]$TestRoot = "$env:ProgramData\AgvSmokeTest",
  [int]$ProxyPort = 13128,
  [int]$RelayPort = 18443,
  [string]$AllowedExternal = 'example.com:443',
  [string]$DeniedExternal = 'example.org:443',
  [string]$UpstreamUrl = 'https://example.com/api/ingest/snapshot',
  [switch]$KeepInstalled
)

$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path

if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw 'Run this script from an elevated PowerShell (Run as administrator).'
}

$proxyDir  = Join-Path $TestRoot 'proxy'
$relayDir  = Join-Path $TestRoot 'relay'
$proxyTask = 'AgvSmokeTest-Proxy'
$relayTask = 'AgvSmokeTest-Relay'
$proxyFw   = "AgvSmokeTest proxy inbound $ProxyPort"
$relayFw   = "AgvSmokeTest relay inbound $RelayPort"
$caPath    = Join-Path $relayDir 'AGV-Local-CA.crt'

$results = New-Object System.Collections.ArrayList
function Add-Result([string]$name, [bool]$ok, [string]$detail = '') {
  $label = 'FAIL'
  if ($ok) { $label = 'PASS' }
  [void]$results.Add([pscustomobject]@{ Check = $name; Result = $label; Detail = $detail })
  Write-Host ("[{0}] {1}  {2}" -f $label, $name, $detail)
}
function Step([string]$name, [scriptblock]$body) {
  try {
    $r = @(& $body) | Select-Object -Last 1
    if ($r -is [hashtable]) { Add-Result $name ([bool]$r.Ok) ([string]$r.Detail) } else { Add-Result $name ([bool]$r) }
  } catch {
    Add-Result $name $false $_.Exception.Message
  }
}

function Read-Line([System.IO.Stream]$s) {
  $sb = New-Object System.Text.StringBuilder
  while ($true) {
    $b = $s.ReadByte()
    if ($b -lt 0 -or $b -eq 10) { break }
    if ($b -ne 13) { [void]$sb.Append([char]$b) }
  }
  return $sb.ToString()
}
function Open-Tunnel([string]$target) {
  $c = New-Object System.Net.Sockets.TcpClient
  $c.ReceiveTimeout = 20000
  $c.SendTimeout = 20000
  $c.Connect('127.0.0.1', $ProxyPort)
  $s = $c.GetStream()
  $req = [Text.Encoding]::ASCII.GetBytes("CONNECT $target HTTP/1.1`r`nHost: $target`r`n`r`n")
  $s.Write($req, 0, $req.Length)
  $status = Read-Line $s
  while ($true) { if ((Read-Line $s).Length -eq 0) { break } }
  return @{ Client = $c; Stream = $s; Status = $status }
}
function Start-Tls([System.IO.Stream]$inner, [bool]$trustAgvCa, [string]$targetHost = '127.0.0.1') {
  $global:AgvTls = @{ Errors = ''; Root = ''; Chain = '' }
  if ($trustAgvCa) {
    $global:AgvCa = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2 -ArgumentList $caPath
    $cb = [System.Net.Security.RemoteCertificateValidationCallback]{
      param($sender, $cert, $chain, $errors)
      $global:AgvTls.Errors = [string]$errors
      $ch = New-Object System.Security.Cryptography.X509Certificates.X509Chain
      $ch.ChainPolicy.RevocationMode = [System.Security.Cryptography.X509Certificates.X509RevocationMode]::NoCheck
      [void]$ch.ChainPolicy.ExtraStore.Add($global:AgvCa)
      [void]$ch.Build([System.Security.Cryptography.X509Certificates.X509Certificate2]$cert)
      $statuses = @($ch.ChainStatus | ForEach-Object { [string]$_.Status })
      $root = $ch.ChainElements[$ch.ChainElements.Count - 1].Certificate
      $global:AgvTls.Root = $root.Thumbprint
      $global:AgvTls.Chain = ($statuses -join ',')
      $nameOk = (($errors -band [System.Net.Security.SslPolicyErrors]::RemoteCertificateNameMismatch) -eq 0)
      $chainOk = (@($statuses | Where-Object { $_ -ne 'UntrustedRoot' }).Count -eq 0)
      return ($root.Thumbprint -eq $global:AgvCa.Thumbprint -and $chainOk -and $nameOk)
    }
    $ssl = New-Object System.Net.Security.SslStream -ArgumentList $inner, $false, $cb
  } else {
    $ssl = New-Object System.Net.Security.SslStream -ArgumentList $inner, $false
  }
  $ssl.ReadTimeout = 30000
  $ssl.WriteTimeout = 30000
  $ssl.AuthenticateAsClient($targetHost, (New-Object System.Security.Cryptography.X509Certificates.X509CertificateCollection), [System.Security.Authentication.SslProtocols]::Tls12, $false)
  return $ssl
}
function Send-Http([System.IO.Stream]$ssl, [string]$request) {
  $b = [Text.Encoding]::ASCII.GetBytes($request)
  $ssl.Write($b, 0, $b.Length)
  $ssl.Flush()
  $status = Read-Line $ssl
  $headers = @()
  while ($true) {
    $l = Read-Line $ssl
    if ($l.Length -eq 0) { break }
    $headers += $l
  }
  return @{ Status = $status; Headers = $headers }
}
function Open-RelayTls {
  $c = New-Object System.Net.Sockets.TcpClient
  $c.ReceiveTimeout = 20000
  $c.SendTimeout = 20000
  $c.Connect('127.0.0.1', $RelayPort)
  return @{ Client = $c; Ssl = (Start-Tls $c.GetStream() $true) }
}
function Find-AgvCa {
  $hits = @()
  foreach ($loc in 'LocalMachine', 'CurrentUser') {
    foreach ($st in 'Root', 'CA', 'My', 'TrustedPeople', 'AuthRoot') {
      $p = "Cert:\$loc\$st"
      if (Test-Path $p) { $hits += @(Get-ChildItem $p | Where-Object { $_.Subject -like '*AGV Local CA*' }) }
    }
  }
  return $hits
}
function Tail-Log([string]$path, [int]$n) {
  if (Test-Path $path) { Get-Content $path -Tail $n | ForEach-Object { "    $_" } } else { "    (no log at $path)" }
}

# ---------------------------------------------------------------- environment
$os = (Get-CimInstance Win32_OperatingSystem).Caption + ' ' + (Get-CimInstance Win32_OperatingSystem).Version
$netRel = (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\NET Framework Setup\NDP\v4\Full' -ErrorAction SilentlyContinue).Release
Write-Host "OS: $os"
Write-Host "PowerShell: $($PSVersionTable.PSVersion)   .NET Framework release: $netRel"
Write-Host "Test folder: $TestRoot   proxy 127.0.0.1:$ProxyPort   relay 127.0.0.1:$RelayPort"

foreach ($p in $ProxyPort, $RelayPort) {
  if (Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue) { throw "Port $p is already in use. Pass a different -ProxyPort / -RelayPort." }
}
foreach ($n in $proxyTask, $relayTask) {
  if (Get-ScheduledTask -TaskName $n -ErrorAction SilentlyContinue) { throw "A scheduled task named $n already exists." }
}
$caBefore = @(Find-AgvCa).Count

try {
  # ------------------------------------------------------------ install
  Step 'AgvProxy installer runs without error' {
    & (Join-Path $here 'agvproxy\install.ps1') -ListenAddress 127.0.0.1 -CameraAddress 127.0.0.1 `
      -AllowedTargets @("localhost:$RelayPort", $AllowedExternal) -ListenPort $ProxyPort -InstallDir $proxyDir `
      -TaskName $proxyTask -FirewallRuleName $proxyFw
    @{ Ok = (Test-Path (Join-Path $proxyDir 'AgvProxy.exe')); Detail = 'AgvProxy.exe compiled' }
  }
  Step 'AgvRelay installer runs without error' {
    & (Join-Path $here 'agvrelay\install-relay.ps1') -ListenAddress 127.0.0.1 -CameraAddress 127.0.0.1 `
      -UpstreamUrl $UpstreamUrl -ListenPort $RelayPort -InstallDir $relayDir `
      -TaskName $relayTask -FirewallRuleName $relayFw
    @{ Ok = ((Test-Path (Join-Path $relayDir 'AgvRelay.exe')) -and (Test-Path $caPath)); Detail = 'AgvRelay.exe compiled, CA public certificate exported' }
  }

  # ------------------------------------------------------------ tasks, processes, listeners, firewall
  foreach ($spec in @(
      @{ Name = 'proxy'; Task = $proxyTask; Exe = 'AgvProxy'; Dir = $proxyDir; Port = $ProxyPort; Fw = $proxyFw },
      @{ Name = 'relay'; Task = $relayTask; Exe = 'AgvRelay'; Dir = $relayDir; Port = $RelayPort; Fw = $relayFw })) {
    $s = $spec
    Step "$($s.Name): scheduled task is a SYSTEM startup task and is running" {
      $t = Get-ScheduledTask -TaskName $s.Task
      $kinds = @($t.Triggers | ForEach-Object { $_.CimClass.CimClassName }) -join ','
      $exe = Join-Path $s.Dir ($s.Exe + '.exe')
      $proc = @(Get-Process $s.Exe -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe })
      $ok = ($t.Principal.UserId -eq 'SYSTEM') -and ($t.Principal.RunLevel -eq 'Highest') -and ($kinds -like '*Boot*') -and ($proc.Count -ge 1) -and ($t.State -eq 'Running')
      @{ Ok = $ok; Detail = "state=$($t.State) user=$($t.Principal.UserId) run=$($t.Principal.RunLevel) trigger=$kinds processes=$($proc.Count)" }
    }
    Step "$($s.Name): listening only on 127.0.0.1:$($s.Port)" {
      $l = @(Get-NetTCPConnection -LocalPort $s.Port -State Listen -ErrorAction SilentlyContinue)
      $addrs = ($l | ForEach-Object { $_.LocalAddress }) -join ','
      @{ Ok = ($l.Count -ge 1 -and $addrs -eq '127.0.0.1'); Detail = "listening on $addrs" }
    }
    Step "$($s.Name): firewall rule is narrow (this program, this address and port, camera address only)" {
      $r = Get-NetFirewallRule -DisplayName $s.Fw
      $pf = $r | Get-NetFirewallPortFilter
      $af = $r | Get-NetFirewallAddressFilter
      $app = $r | Get-NetFirewallApplicationFilter
      $ok = ($r.Enabled -eq 'True') -and ($r.Direction -eq 'Inbound') -and ($r.Action -eq 'Allow') -and ("$($pf.LocalPort)" -eq "$($s.Port)") `
        -and ("$($af.LocalAddress)" -eq '127.0.0.1') -and ("$($af.RemoteAddress)" -eq '127.0.0.1') -and ($app.Program -eq (Join-Path $s.Dir ($s.Exe + '.exe')))
      @{ Ok = $ok; Detail = "port=$($pf.LocalPort) local=$($af.LocalAddress) remote=$($af.RemoteAddress)" }
    }
  }

  # ------------------------------------------------------------ proxy behaviour
  Step "proxy: CONNECT to allow-listed $AllowedExternal succeeds" {
    $t = Open-Tunnel $AllowedExternal
    $t.Client.Close()
    @{ Ok = ($t.Status -match ' 200 '); Detail = $t.Status }
  }
  Step "proxy: CONNECT to $DeniedExternal (not listed) is refused" {
    $t = Open-Tunnel $DeniedExternal
    $t.Client.Close()
    @{ Ok = ($t.Status -match ' 403 '); Detail = $t.Status }
  }
  Step 'proxy: CONNECT to the right host on a wrong port is refused' {
    $h = $AllowedExternal.Split(':')[0]
    $t = Open-Tunnel "${h}:8080"
    $t.Client.Close()
    @{ Ok = ($t.Status -match ' 403 '); Detail = $t.Status }
  }
  Step 'proxy: a plain (non-CONNECT) request is refused' {
    $c = New-Object System.Net.Sockets.TcpClient
    $c.ReceiveTimeout = 20000
    $c.Connect('127.0.0.1', $ProxyPort)
    $s = $c.GetStream()
    $b = [Text.Encoding]::ASCII.GetBytes("GET http://example.com/ HTTP/1.1`r`nHost: example.com`r`n`r`n")
    $s.Write($b, 0, $b.Length)
    $line = Read-Line $s
    $c.Close()
    @{ Ok = ($line -notmatch ' 200 '); Detail = $(if ($line.Length -gt 0) { $line } else { 'connection closed without a tunnel' }) }
  }

  # ------------------------------------------------------------ relay behaviour
  Step 'relay: certificate chain is the generated AGV Local CA and matches 127.0.0.1' {
    $r = Open-RelayTls
    $r.Client.Close()
    @{ Ok = $true; Detail = "root thumbprint matches CA; policy errors seen by the client: [$($global:AgvTls.Errors)] chain: [$($global:AgvTls.Chain)]" }
  }
  Step 'relay: without the CA, a normal TLS client refuses the certificate' {
    $c = New-Object System.Net.Sockets.TcpClient
    $c.ReceiveTimeout = 20000
    $c.Connect('127.0.0.1', $RelayPort)
    $refused = $false
    $why = ''
    try { $ssl = Start-Tls $c.GetStream() $false } catch { $refused = $true; $why = $_.Exception.Message }
    $c.Close()
    @{ Ok = $refused; Detail = 'handshake rejected because the CA is not trusted by the PC' }
  }
  $snapPath = '/api/ingest/snapshot?kind=snap&device=front-cam'
  Step 'relay: POST without credentials gets 401 with a Basic challenge' {
    $r = Open-RelayTls
    $x = Send-Http $r.Ssl "POST $snapPath HTTP/1.1`r`nHost: 127.0.0.1`r`nContent-Type: image/jpeg`r`nContent-Length: 3`r`nConnection: close`r`n`r`nabc"
    $r.Client.Close()
    $challenge = (@($x.Headers | Where-Object { $_ -like 'WWW-Authenticate:*' }).Count -ge 1)
    @{ Ok = ($x.Status -match ' 401 ' -and $challenge); Detail = $x.Status }
  }
  Step 'relay: GET is refused with 405' {
    $r = Open-RelayTls
    $x = Send-Http $r.Ssl "GET /api/ingest/snapshot HTTP/1.1`r`nHost: 127.0.0.1`r`nConnection: close`r`n`r`n"
    $r.Client.Close()
    @{ Ok = ($x.Status -match ' 405 '); Detail = $x.Status }
  }
  Step 'relay: POST to any other path is refused with 404' {
    $r = Open-RelayTls
    $x = Send-Http $r.Ssl "POST /api/settings HTTP/1.1`r`nHost: 127.0.0.1`r`nContent-Length: 3`r`nConnection: close`r`n`r`nabc"
    $r.Client.Close()
    @{ Ok = ($x.Status -match ' 404 '); Detail = $x.Status }
  }
  Step 'relay: an authenticated POST is forwarded upstream (relay does not answer 401 itself)' {
    $cred = [Convert]::ToBase64String([Text.Encoding]::ASCII.GetBytes('ingest:throwaway-smoke-test'))
    $r = Open-RelayTls
    $x = Send-Http $r.Ssl "POST $snapPath HTTP/1.1`r`nHost: 127.0.0.1`r`nAuthorization: Basic $cred`r`nContent-Type: image/jpeg`r`nContent-Length: 3`r`nConnection: close`r`n`r`nabc"
    $r.Client.Close()
    $own401 = ($x.Status -match ' 401 ' -and (@($x.Headers | Where-Object { $_ -like 'WWW-Authenticate: Basic realm="agv"*' }).Count -ge 1))
    @{ Ok = ($x.Status.Length -gt 0 -and -not $own401); Detail = "upstream answered: $($x.Status)" }
  }
  Step 'proxy: an allow-listed name that resolves to a loopback or private address is refused (no tunnel into the local network)' {
    $t = Open-Tunnel "localhost:$RelayPort"
    $t.Client.Close()
    @{ Ok = ($t.Status -match ' 403 '); Detail = "CONNECT localhost:$RelayPort -> $($t.Status)" }
  }
  Step "proxy: a real TLS handshake with $AllowedExternal completes through the tunnel" {
    $t = Open-Tunnel $AllowedExternal
    if ($t.Status -notmatch ' 200 ') { throw "tunnel refused: $($t.Status)" }
    $ssl = Start-Tls $t.Stream $false ($AllowedExternal.Split(':')[0])
    $ok = $ssl.IsAuthenticated -and $ssl.IsEncrypted
    $t.Client.Close()
    @{ Ok = $ok; Detail = 'TLS established through the proxy with normal certificate validation' }
  }

  # ------------------------------------------------------------ certificates and logs
  Step 'installers did not add an AGV certificate to any Windows certificate store' {
    $n = @(Find-AgvCa).Count
    @{ Ok = ($n -eq $caBefore); Detail = "AGV Local CA entries in the stores: before=$caBefore now=$n" }
  }
  Step 'CA public certificate and SHA-256 fingerprint are available for the camera' {
    $ca = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2 -ArgumentList $caPath
    $fp = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($ca.RawData)).Replace('-', ':')
    $isCa = ($ca.Extensions | Where-Object { $_ -is [System.Security.Cryptography.X509Certificates.X509BasicConstraintsExtension] } | ForEach-Object { $_.CertificateAuthority })
    @{ Ok = ($ca.Subject -eq 'CN=AGV Local CA' -and $isCa); Detail = "subject=$($ca.Subject) valid until $($ca.NotAfter.ToString('yyyy-MM-dd')) sha256=$fp" }
  }
  Step 'private keys are not readable by ordinary users' {
    $acl = (Get-Acl (Join-Path $relayDir 'certs')).Access | ForEach-Object { "$($_.IdentityReference)" }
    $bad = @($acl | Where-Object { $_ -match 'Users$|Everyone|Authenticated Users' })
    @{ Ok = ($bad.Count -eq 0); Detail = "certs folder ACL: $($acl -join '; ')" }
  }
  Write-Host '--- proxy.log (last lines) ---'
  Tail-Log (Join-Path $proxyDir 'proxy.log') 12
  Write-Host '--- relay.log (last lines) ---'
  Tail-Log (Join-Path $relayDir 'relay.log') 14
}
finally {
  if (-not $KeepInstalled) {
    Write-Host '--- cleanup (only what this test created) ---'
    try { & (Join-Path $here 'agvproxy\uninstall.ps1') -ListenPort $ProxyPort -InstallDir $proxyDir -TaskName $proxyTask -FirewallRuleName $proxyFw -RemoveFiles } catch { Write-Host "proxy uninstall error: $($_.Exception.Message)" }
    try { & (Join-Path $here 'agvrelay\uninstall-relay.ps1') -ListenPort $RelayPort -InstallDir $relayDir -TaskName $relayTask -FirewallRuleName $relayFw -RemoveFiles } catch { Write-Host "relay uninstall error: $($_.Exception.Message)" }
    Start-Sleep -Seconds 2
    Step 'uninstall: tasks, firewall rules, processes, listeners and folders are gone' {
      $left = @()
      foreach ($n in $proxyTask, $relayTask) { if (Get-ScheduledTask -TaskName $n -ErrorAction SilentlyContinue) { $left += "task $n" } }
      foreach ($n in $proxyFw, $relayFw) { if (Get-NetFirewallRule -DisplayName $n -ErrorAction SilentlyContinue) { $left += "firewall $n" } }
      foreach ($pr in @(@('AgvProxy', $proxyDir), @('AgvRelay', $relayDir))) {
        $exe = Join-Path $pr[1] ($pr[0] + '.exe')
        if (Get-Process $pr[0] -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe }) { $left += "process $($pr[0])" }
        if (Test-Path $pr[1]) { $left += "folder $($pr[1])" }
      }
      foreach ($p in $ProxyPort, $RelayPort) { if (Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue) { $left += "listener $p" } }
      if (@(Find-AgvCa).Count -ne $caBefore) { $left += 'certificate store entry' }
      @{ Ok = ($left.Count -eq 0); Detail = $(if ($left.Count -eq 0) { 'nothing left behind' } else { 'left: ' + ($left -join ', ') }) }
    }
    if ((Test-Path $TestRoot) -and -not (Get-ChildItem $TestRoot -Force)) { Remove-Item $TestRoot -Force }
  }
}

$fail = @($results | Where-Object { $_.Result -eq 'FAIL' })
Write-Host ''
Write-Host ("RESULT: {0} passed, {1} failed" -f ($results.Count - $fail.Count), $fail.Count)
if ($fail.Count -gt 0) { exit 1 }
