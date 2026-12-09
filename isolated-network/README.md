# Optional: cameras on an isolated network

Most setups do not need this folder. If your camera can reach the internet directly (or through your normal router), follow the [camera guide](../docs/camera-guide.md).

Some camera systems put cameras on an **isolated network** behind a computer that runs video management software (VMS) or simply sits on both networks. The cameras can reach that computer, but they have no route to the internet, and you do not want to give them one. Two small helpers let such a camera use only the two outbound paths the app needs:

| Tool | What it does |
| --- | --- |
| **AgvProxy** | A minimal HTTP `CONNECT` proxy. It opens a tunnel only to the exact `host:port` pairs in `allow.txt` (your MQTT broker and, if needed, your app), and only for source IPs in `sources.txt` (your camera). Plain HTTP requests and every other target are refused. |
| **AgvRelay** | A narrow HTTPS relay. It accepts only `POST /api/ingest/snapshot` from allowed source IPs, terminates TLS with a certificate from its own private CA, answers the camera's `Expect: 100-continue` locally, and forwards the upload to your app over normally validated TLS. Every other method or path is refused. |

Neither needs a runtime install, and neither opens anything inbound from the internet. Pick the computer that fits:

| Platform | Best for | Runs as | Section |
| --- | --- | --- | --- |
| **Windows** (primary) | A Windows VMS or NVR PC that is already on the camera network | Startup scheduled tasks as SYSTEM, compiled C# | [Windows](#windows) |
| **Raspberry Pi** (Raspberry Pi OS 64-bit, or other systemd Linux) | No spare PC: a small always-on box with one leg on the camera network | Hardened systemd services as an unprivileged `agvhelper` user | [Raspberry Pi and Linux](#raspberry-pi-and-linux) |
| **macOS** | Trying it from your laptop before you commit a box to it | launchd: a LaunchAgent as you, or a LaunchDaemon that drops to `nobody` | [macOS](#macos) |

All three behave the same: same allowlist and source checks, same refusals and status codes, same private-CA relay, same log lines. The Raspberry Pi and macOS versions are small Go programs in [`unix/`](unix/) that are built on your machine by the installer.

```mermaid
flowchart LR
  cam["Axis camera<br/>(isolated network)"]
  subgraph pc["Windows PC, Raspberry Pi or Mac on the isolated network"]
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

- `PC_IP`: the IPv4 address of the computer running the helpers (Windows PC, Pi or Mac) **on the isolated camera network**.
- `CAMERA_IP`: the camera's IPv4 address on that network.
- `YOUR_BROKER_HOST`: your MQTT broker host.
- `YOUR_APP_HOST`: your deployed app host.

Use dotted addresses such as `192.168.x.x` only as placeholders in notes. Pass your real values on the command line.

## Windows

### Requirements

- Windows 10/11 or Windows Server with .NET Framework 4.x (includes `csc.exe`).
- An elevated PowerShell (Run as administrator).
- Two free TCP ports on the PC: `3128` (proxy) and `8443` (relay) by default.

### Install AgvProxy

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

### Install AgvRelay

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

### Check

- `%ProgramData%\AgvProxy\proxy.log` and `%ProgramData%\AgvRelay\relay.log` show each connection as allowed or refused, with a reason. Logs rotate automatically.
- `Get-NetTCPConnection -State Listen -LocalPort 3128,8443` should list the two listeners on `PC_IP`.
- In the app, press **Snap now**: a fresh image should arrive through the relay.

### Smoke test

`smoke-test.ps1` installs both tools side by side in a throwaway folder (`%ProgramData%\AgvSmokeTest`), bound to `127.0.0.1` on test ports (13128 and 18443) with test-only task and firewall rule names, checks them, and then removes everything it created. It does not touch any other AgvProxy or AgvRelay install. Run it from an elevated PowerShell:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\smoke-test.ps1
```

It checks that both installers run and start a SYSTEM startup task, that the firewall rules are narrow, that the proxy tunnels only to allow-listed host and port pairs (and refuses others, plain HTTP requests and names that resolve to loopback or private addresses), that the relay serves TLS under the generated "AGV Local CA", answers 401, 405 and 404 where it should and forwards authenticated uploads, that nothing is added to the Windows certificate stores, and that uninstall leaves nothing behind. It needs outbound internet access for `example.com` and `example.org`.

Tested on Windows 10 IoT Enterprise (build 19045) with Windows PowerShell 5.1 and .NET Framework 4.8.1: 24 of 24 checks passed.

To run a second copy next to an existing install, pass a different `-InstallDir`, `-ListenPort`, `-TaskName` and `-FirewallRuleName` to the installers and the same values to the matching uninstaller.

### Uninstall

```powershell
cd isolated-network\agvproxy
.\uninstall.ps1                 # stops the task, removes the task and firewall rule
.\uninstall.ps1 -RemoveFiles    # also deletes %ProgramData%\AgvProxy

cd ..\agvrelay
.\uninstall-relay.ps1
.\uninstall-relay.ps1 -RemoveFiles   # also deletes the generated CA and server keys
```

Then clear the proxy setting on the camera, repoint the snapshot recipients at your app directly, and remove the "AGV Local CA" certificate from the camera.

## Raspberry Pi and Linux

The no-spare-PC, always-on option: a Raspberry Pi 4 or 5 on Raspberry Pi OS (64-bit), with one network leg on the camera network (for example a USB Ethernet adapter, or a port on the camera switch) and one on your home network. Any 64-bit systemd Linux (Debian, Ubuntu) works the same way.

### Requirements

- Raspberry Pi OS 64-bit (bookworm or newer) or another systemd distribution, and `sudo`.
- `nftables` (installed by default on Raspberry Pi OS bookworm) for the camera-only firewall rule.
- Go 1.19 or newer to build the helpers once: `sudo apt install golang-go`, or pass `--fetch-go` to download the pinned official Go release from go.dev into `unix/.go` (checksum verified, deletable afterwards).
- Two free TCP ports: `3128` (proxy) and `8443` (relay) by default.

### Install

```bash
cd isolated-network/unix
sudo ./install.sh proxy --listen PC_IP --camera CAMERA_IP \
  --allow YOUR_BROKER_HOST:8883,YOUR_BROKER_HOST:8084,YOUR_APP_HOST:443
sudo ./install.sh relay --listen PC_IP --camera CAMERA_IP \
  --upstream https://YOUR_APP_HOST/api/ingest/snapshot
```

The installer:

1. Builds the helper from source with Go (no cgo) into `/opt/agv/agvproxy` or `/opt/agv/agvrelay`, owned by root.
2. Writes the same settings files as on Windows: `proxy.conf`, `allow.txt`, `sources.txt` or `relay.conf`, `relay-sources.txt`.
3. Creates a locked system account `agvhelper` (no shell, no home) that the services run as.
4. For the relay, **generates its own private CA** (10 years) and a **server certificate for `PC_IP`** (5 years) on first run, in `certs/`. The CA key is root-only; the server key is readable by root and `agvhelper` only. It exports the CA's public certificate to `AGV-Local-CA.crt` and prints its SHA-256 fingerprint. Nothing is added to the system trust store.
5. Adds an nftables table (`agv_agvproxy` / `agv_agvrelay`) that drops anything but `CAMERA_IP` to `PC_IP:PORT`, and an allow rule if ufw is active. The rule is added when the service starts and removed when it stops.
6. Installs a hardened systemd unit (no capabilities, read-only system, private /tmp, only `logs/` writable), enables it at boot with restart on failure, and starts it.

Camera setup is the same as on Windows: proxy `http://PC_IP:3128`, snapshot recipients at `https://PC_IP:8443/api/ingest/snapshot?...`, and upload `/opt/agv/agvrelay/AGV-Local-CA.crt` to the camera as a CA certificate.

To change the allowlist later, edit `/opt/agv/agvproxy/allow.txt` (re-read on every connection). Run `./install.sh --help` for every option, including `--port`, `--name` and `--prefix` for a second copy, and `--bin-dir` to use prebuilt binaries from `./build.sh`.

### Check

- `systemctl status agvproxy agvrelay`
- `sudo tail /opt/agv/agvproxy/logs/proxy.log /opt/agv/agvrelay/logs/relay.log`
- `ss -ltn` should show the two listeners on `PC_IP` only.

### Smoke test

`smoke-test.sh` is the counterpart of `smoke-test.ps1`. It installs both helpers under test names on `127.0.0.1` ports 13128 and 18443 in a throwaway folder, checks them, and removes everything it created. It does not touch other installs.

```bash
cd isolated-network/unix
sudo ./smoke-test.sh            # add --fetch-go if Go is not installed
```

It checks that both services are enabled and running as `agvhelper` and listen only on `127.0.0.1`, that the nftables rule is narrow, that the proxy tunnels only to allow-listed pairs (and refuses others, plain HTTP and names that resolve to loopback), that the relay serves TLS only under the generated CA, answers 401, 405 and 404 where it should and forwards authenticated uploads, that key permissions are tight and nothing is added to the trust store, that logs record decisions without credentials, and that uninstall leaves nothing behind (28 checks). It needs outbound access to `example.com` and `example.org`.

Tested in a Debian 12 (bookworm) arm64 systemd container under emulation, building with Debian's Go 1.19 (28 of 28, firewall rule skipped with `--no-firewall` because the emulator does not support it), and in a Debian 12 amd64 systemd container with the nftables rule (28 of 28, plus a check that a non-camera source is dropped and a reboot check). Not yet run on physical Raspberry Pi hardware, and not yet tested with ufw active.

### Uninstall

```bash
sudo ./uninstall.sh proxy                  # stops and removes the service and firewall rule
sudo ./uninstall.sh relay --remove-files   # also deletes /opt/agv/agvrelay, including the generated CA
```

`--remove-files` also removes the `agvhelper` account once no AGV service uses it. Then undo the camera settings as on Windows.

## macOS

The try-it-from-your-laptop option. It works on Apple silicon and Intel Macs. Nothing opens a window or a dialog: the only password prompt is `sudo` in your own Terminal, and the user-scope install needs no password at all.

### Requirements

- macOS 12 or newer.
- Go 1.19 or newer, or `--fetch-go` to download the pinned official release from go.dev into `unix/.go` (checksum verified). No Homebrew and no Xcode command line tools needed.
- The Mac on the camera network (for example with a USB Ethernet adapter) if you want a camera to use it. For a quick look, the smoke test runs entirely on `127.0.0.1`.

### Install

Two scopes:

| Scope | Command | Runs | Starts |
| --- | --- | --- | --- |
| `system` (default) | `sudo ./install.sh ...` | LaunchDaemon in `/Library/LaunchDaemons`, binds as root, then drops to `nobody` | At boot, before anyone logs in |
| `user` | `./install.sh ... --scope user` | LaunchAgent in `~/Library/LaunchAgents`, as you | When you log in |

```bash
cd isolated-network/unix
sudo ./install.sh proxy --listen PC_IP --camera CAMERA_IP \
  --allow YOUR_BROKER_HOST:8883,YOUR_BROKER_HOST:8084,YOUR_APP_HOST:443
sudo ./install.sh relay --listen PC_IP --camera CAMERA_IP \
  --upstream https://YOUR_APP_HOST/api/ingest/snapshot
```

Files go to `/usr/local/agv/agvproxy` and `/usr/local/agv/agvrelay` (system) or `~/Library/Application Support/AGV/...` (user). The relay generates its private CA and server certificate the same way, keeps the keys readable only by root (or only by you in user scope), and **adds nothing to your keychain**. If the macOS application firewall is on, the system-scope installer allows the helper with `socketfilterfw` so no "accept incoming connections" dialog appears. A user-scope install on a non-loopback address is refused while the firewall is on, for the same reason; use the system scope for a camera. macOS has no per-source firewall rule here, so the camera-only check is enforced by the helper itself (`sources.txt` / `relay-sources.txt`), as it also is on Windows and Linux.

### Check

- `sudo launchctl print system/local.agv.agvproxy` (user scope: `launchctl print gui/$(id -u)/local.agv.agvproxy`)
- `tail /usr/local/agv/agvproxy/logs/proxy.log`
- `lsof -nP -iTCP -sTCP:LISTEN | grep agv`

### Smoke test

```bash
cd isolated-network/unix
./smoke-test.sh --scope user --fetch-go    # no sudo, loopback only
sudo ./smoke-test.sh --fetch-go            # optional: the boot-time LaunchDaemon version
```

Same checks as on Linux, minus the nftables ones (26 checks). Tested in a simulation on Linux (bash 3.2 as shipped with macOS, launchd and macOS tool stand-ins, darwin/arm64 binaries cross-built): 26 of 26 in both scopes. A run on real macOS hardware (real launchd and application firewall) has not been recorded yet.

### Uninstall

```bash
sudo ./uninstall.sh proxy --remove-files
sudo ./uninstall.sh relay --remove-files
./uninstall.sh proxy --scope user --remove-files   # for a user-scope install
```

## Metadata mode on an isolated network

[Metadata mode](../README.md#metadata-mode-optional) needs **no change to the helpers**. The camera's analytics publisher sends its text records over the same MQTT connection as the event rules, so they already travel through AgvProxy to the broker, and the broker's rule 2 posts them to your app. Nothing new is opened and no allow-list entry is added. If you run metadata-only mode with the camera's image rules turned off, you do not need AgvRelay at all, only AgvProxy.

To confirm the records are passing, look at the proxy log. You should see the camera's MQTT connection to your broker allowed, with no refused lines:

1. **Windows:** `%ProgramData%\AgvProxy\proxy.log`
2. **Raspberry Pi and Linux:** `/opt/agv/agvproxy/logs/proxy.log`
3. **macOS:** `/usr/local/agv/agvproxy/logs/proxy.log` (user scope: `~/Library/Application Support/AGV/agvproxy/logs/proxy.log`)

The camera-side steps are the same as on a normal network: [camera guide, section 9](../docs/camera-guide.md#9-optional-analytics-metadata-metadata_modeon).

## Files

| File | Purpose |
| --- | --- |
| `agvproxy/AgvProxy.cs` | Proxy source |
| `agvproxy/install.ps1`, `uninstall.ps1` | Installer and uninstaller |
| `smoke-test.ps1` | Installs both tools in a throwaway folder on test ports, checks them, removes them |
| `agvproxy/*.example` | Example `proxy.conf`, `allow.txt`, `sources.txt` with placeholders |
| `agvrelay/AgvRelay.cs` | Relay source |
| `agvrelay/install-relay.ps1`, `uninstall-relay.ps1` | Installer (generates certs) and uninstaller |
| `agvrelay/*.example` | Example `relay.conf`, `relay-sources.txt` with placeholders (same format on every platform) |
| `unix/agvproxy/`, `unix/agvrelay/` | Go sources and tests for the Raspberry Pi, Linux and macOS helpers (standard library only) |
| `unix/install.sh`, `uninstall.sh` | Installer and uninstaller: systemd on Linux, launchd on macOS |
| `unix/smoke-test.sh` | Throwaway install on test ports, checks, removal |
| `unix/build.sh` | Optional: cross-builds all four binaries into `unix/bin/` for `--bin-dir` |
