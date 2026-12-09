# Optional: cameras on an isolated network

Most setups do not need this folder. If your camera can reach the internet directly (or through your normal router), follow the [camera guide](../docs/camera-guide.md).

Some camera systems put cameras on an **isolated network** behind a Windows PC that runs video management software (VMS). The cameras can reach that PC, but they have no route to the internet, and you do not want to give them one. Two small Windows tools let such a camera use only the two outbound paths the app needs:

| Tool | What it does |
| --- | --- |
| **AgvProxy** | A minimal HTTP `CONNECT` proxy. It opens a tunnel only to the exact `host:port` pairs in `allow.txt` (your MQTT broker and, if needed, your app), and only for source IPs in `sources.txt` (your camera). Plain HTTP requests and every other target are refused. |
| **AgvRelay** | A narrow HTTPS relay. It accepts only `POST /api/ingest/snapshot` from allowed source IPs, terminates TLS with a certificate from its own private CA, answers the camera's `Expect: 100-continue` locally, and forwards the upload to your app over normally validated TLS. Every other method or path is refused. |

Both are single C# files compiled on the PC with the .NET Framework compiler that ships with Windows. Neither needs a runtime install, and neither opens anything inbound from the internet.

```mermaid
flowchart LR
  cam["Axis camera<br/>(isolated network)"]
  subgraph pc["Windows PC on the isolated network"]
    proxy["AgvProxy<br/>CONNECT allowlist"]
    relay["AgvRelay<br/>HTTPS, private CA"]
  end
  broker["MQTT broker<br/>(TLS)"]
  app["App on Vercel"]
  cam -- "MQTT over TLS via CONNECT" --> proxy --> broker -- "HTTP rule" --> app
  cam -- "HTTPS snapshot upload" --> relay -- "HTTPS" --> app
  app -. "Snap now via broker REST API" .-> broker -. "MQTT cmd/snap" .-> cam
```

## Placeholders

- `PC_IP`: the Windows PC's IPv4 address **on the isolated camera network**.
- `CAMERA_IP`: the camera's IPv4 address on that network.
- `YOUR_BROKER_HOST`: your MQTT broker host.
- `YOUR_APP_HOST`: your deployed app host.

Use dotted addresses such as `192.168.x.x` only as placeholders in notes. Pass your real values on the command line.

## Requirements

- Windows 10/11 or Windows Server with .NET Framework 4.x (includes `csc.exe`).
- An elevated PowerShell (Run as administrator).
- Two free TCP ports on the PC: `3128` (proxy) and `8443` (relay) by default.

## Install AgvProxy

```powershell
cd isolated-network\agvproxy
.\install.ps1 -ListenAddress PC_IP -CameraAddress CAMERA_IP `
  -AllowedTargets 'YOUR_BROKER_HOST:8883','YOUR_BROKER_HOST:8084','YOUR_APP_HOST:443'
```

The installer:

1. Copies and compiles `AgvProxy.cs` into `%ProgramData%\AgvProxy`.
2. Writes `proxy.conf` (listen address and port), `allow.txt` (allowed targets) and `sources.txt` (allowed cameras).
3. Locks the folder to SYSTEM and Administrators (Users read-only).
4. Adds a firewall rule that allows only `CAMERA_IP` to reach `PC_IP:3128`.
5. Registers a startup scheduled task running as SYSTEM, with restart on failure, and starts it.

**On the camera:** set the HTTP/HTTPS proxy to `http://PC_IP:3128`, no credentials. For MQTT through the proxy, use the camera's MQTT client with that proxy configured, or MQTT over WebSocket Secure if the firmware supports proxies for it. Check the camera's network settings for "HTTP proxy".

To change the allowlist later, edit `allow.txt` in `%ProgramData%\AgvProxy`. It is re-read on every connection, so no restart is needed.

## Install AgvRelay

```powershell
cd isolated-network\agvrelay
.\install-relay.ps1 -ListenAddress PC_IP -CameraAddress CAMERA_IP `
  -UpstreamUrl https://YOUR_APP_HOST/api/ingest/snapshot
```

The installer:

1. Compiles `AgvRelay.cs` into `%ProgramData%\AgvRelay`.
2. Writes `relay.conf` (listen address, port, upstream URL) and `relay-sources.txt`.
3. **Generates its own private CA** (10 years) and a **server certificate for `PC_IP`** (5 years) on first run. No certificates ship with this kit. The keys stay in `%ProgramData%\AgvRelay\certs`, which only SYSTEM and Administrators can read. The temporary key containers used to create them are deleted.
4. Exports only the CA's **public** certificate to `%ProgramData%\AgvRelay\AGV-Local-CA.crt` and prints its SHA-256 fingerprint.
5. Adds a firewall rule allowing only `CAMERA_IP` to reach `PC_IP:8443`, and a startup scheduled task as SYSTEM.

**On the camera:**

1. **System → Security → Certificates**: upload `AGV-Local-CA.crt` as a **CA certificate**. Compare the fingerprint with the one the installer printed.
2. Point the three HTTPS snapshot recipients ([camera guide, step 5](../docs/camera-guide.md#5-https-recipients-snapshot-uploads)) at `https://PC_IP:8443/api/ingest/snapshot?kind=event|periodic|snap&device=front-cam`, and select that CA for server validation.

The camera's upload credentials (`SNAPSHOT_SECRET`) are passed through unchanged; the relay does not store them.

## Check

- `%ProgramData%\AgvProxy\proxy.log` and `%ProgramData%\AgvRelay\relay.log` show each connection as allowed or refused, with a reason. Logs rotate automatically.
- `Get-NetTCPConnection -State Listen -LocalPort 3128,8443` should list the two listeners on `PC_IP`.
- In the app, press **Snap now**: a fresh image should arrive through the relay.

## Smoke test

`smoke-test.ps1` installs both tools side by side in a throwaway folder (`%ProgramData%\AgvSmokeTest`), bound to `127.0.0.1` on test ports (13128 and 18443) with test-only task and firewall rule names, checks them, and then removes everything it created. It does not touch any other AgvProxy or AgvRelay install. Run it from an elevated PowerShell:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\smoke-test.ps1
```

It checks that both installers run and start a SYSTEM startup task, that the firewall rules are narrow, that the proxy tunnels only to allow-listed host and port pairs (and refuses others, plain HTTP requests and names that resolve to loopback or private addresses), that the relay serves TLS under the generated "AGV Local CA", answers 401, 405 and 404 where it should and forwards authenticated uploads, that nothing is added to the Windows certificate stores, and that uninstall leaves nothing behind. It needs outbound internet access for `example.com` and `example.org`.

Tested on Windows 10 IoT Enterprise (build 19045) with Windows PowerShell 5.1 and .NET Framework 4.8.1: 24 of 24 checks passed.

To run a second copy next to an existing install, pass a different `-InstallDir`, `-ListenPort`, `-TaskName` and `-FirewallRuleName` to the installers and the same values to the matching uninstaller.

## Uninstall

```powershell
cd isolated-network\agvproxy
.\uninstall.ps1                 # stops the task, removes the task and firewall rule
.\uninstall.ps1 -RemoveFiles    # also deletes %ProgramData%\AgvProxy

cd ..\agvrelay
.\uninstall-relay.ps1
.\uninstall-relay.ps1 -RemoveFiles   # also deletes the generated CA and server keys
```

Then clear the proxy setting on the camera, repoint the snapshot recipients at your app directly, and remove the "AGV Local CA" certificate from the camera.

## Files

| File | Purpose |
| --- | --- |
| `agvproxy/AgvProxy.cs` | Proxy source |
| `agvproxy/install.ps1`, `uninstall.ps1` | Installer and uninstaller |
| `smoke-test.ps1` | Installs both tools in a throwaway folder on test ports, checks them, removes them |
| `agvproxy/*.example` | Example `proxy.conf`, `allow.txt`, `sources.txt` with placeholders |
| `agvrelay/AgvRelay.cs` | Relay source |
| `agvrelay/install-relay.ps1`, `uninstall-relay.ps1` | Installer (generates certs) and uninstaller |
| `agvrelay/*.example` | Example `relay.conf`, `relay-sources.txt` with placeholders |
