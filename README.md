<div align="center" width="100%">
    <img src="./frontend/public/icon.svg" width="128" alt="" />
</div>

# Dockge

A fancy, easy-to-use and reactive self-hosted docker compose.yaml stack-oriented manager.

[![GitHub Repo stars](https://img.shields.io/github/stars/Ext745/dockge?logo=github&style=flat)](https://github.com/Ext745/dockge) [![GitHub release (latest by date)](https://img.shields.io/github/v/release/Ext745/dockge?label=release)](https://github.com/Ext745/dockge/releases) [![GitHub last commit (branch)](https://img.shields.io/github/last-commit/Ext745/dockge/master?logo=github)](https://github.com/Ext745/dockge/commits/master/)

This is **Ext745/dockge**, a fork of [darthrater78/dockge](https://github.com/darthrater78/dockge), which builds on Louis Lam's [original Dockge](https://github.com/louislam/dockge). It is kept in sync with darthrater78 and adds importing existing stacks, moving stacks between hosts, image update checks, Agent Maintenance and safer pruning. Where each part comes from: [Credits](#credits). What changed in each release: [Version History](#version-history).

<img src="docs/images/desktop-hero.png" width="900" alt="Stack page on desktop: stack list grouped by agent with port badges, container card, compose.yaml, and the terminal with Download Log" />

## ⭐ Features

**Stacks and compose files**
- 🧑‍💼 Create, edit, start, stop, restart, update and delete `compose.yaml` stacks; Delete lists what goes and what stays, and asks for the stack's name
- 🎛️ Start, stop and restart each service of a stack on its own; every service card shows its restart policy, with what it does after a reboot
- 📙 File based: your compose files stay on your drive as usual, and plain `docker compose` keeps working on them
- ⌨️ Compose editor with `.env` and `compose.override.yaml`, form editors that change only what you edited, a full-screen mode, and **Format** / "Format on save"
- 🗂️ Backups: Dockge keeps a copy of a stack's files before each Save, Deploy, Drift Sync or restore (the last 20 per stack, `.env` encrypted); view or restore one from the stack's menu → Backups
- ✅ Compose check before Save and Deploy: `docker compose config` reads the edited file first, so a typo blocks Deploy with compose's own error
- 🛑 Port check on Save and Deploy, and a banner listing every host port that two running stacks publish (including ports set through `.env`, override files and ranges)
- 🏪 Convert `docker run …` commands into `compose.yaml`
- 🔌 Shared proxy network (Settings → General): new stacks join it as an external network, ready for a reverse proxy on it

**Updates**
- ☁️ Update available: stacks whose images have a newer version on their registry are marked in the stack list and on the stack page; checked every 6 hours on every node (Settings → Image updates)
- 🔄 Compose Drift Check: finds services whose `compose.yaml` names a different image tag than the running container, and **Sync** writes the running tag back (comments kept)
- 🔑 Registry logins for private registries like ghcr.io (Settings → Registry logins), used by pulls and the update check, one set per agent
- 🔔 In-app notice when a new release of this fork is out

**Bring stacks in, move them around**
- 📥 Import Stacks: compose projects Docker runs from outside the stacks folder, or found in a host folder, come under Dockge with volumes and networks kept, data left where it is, and a roll back
- 🐳 Import `docker run` containers: Dockge writes the compose file from the container (only what differs from the image) for you to review, and keeps the original until you choose Keep
- 🧭 Import Portainer stacks, stack variables included (access token used per request, never saved)
- 🔀 Node-to-node transfer: move a stack to another agent, with its named volumes and bind-mounted data, ownership and permissions kept; rolls back cleanly if the deploy fails

**Terminals**
- 🦦 Live output for every action (Pull/Up/Down/Update), with `[y/N]` prompts and Ctrl+C working
- 🐚 Shell into any container (bash or sh), and an optional host Console with tab completion and history (`DOCKGE_ENABLE_CONSOLE=true`)
- ✂️ Copy and paste that work over plain HTTP, Copy-all, and **Download Log** to save a terminal's output
- ↕️ Every terminal can be resized or expanded to full screen

**Docker hosts**
- 🕷️ Multiple agents: manage stacks on several Docker hosts from one interface, grouped per agent
- 🐳 Agent Maintenance: containers, images, networks and volumes of each agent; pull, remove, prune
- 🧩 CPU platform per stack (opt-in, Settings → Platform): Auto runs an image built only for another CPU (e.g. AMD64-only on a Raspberry Pi) under QEMU, or force amd64/arm64/armv7; QEMU is installed on the host only when you choose. Dockge adds a generated `.dockge.platform.yaml`, so a hand-run `docker compose up` leaves it out
- 🗺️ Network map (Agent Maintenance → Networks): which stacks share each network, with its subnet, gateway and each container's IP address
- 🛡️ "Prune all" keeps the images and volumes your stacks use, even for a stack that is down or runs only on demand
- 🧹 Dangling images are pruned after each Update
- 🙈 `dockge.status.ignore=true` label leaves a service out of its stack's status; one-time containers that finished cleanly (a migration, say) are left out by themselves

**Phone and desktop**
- 📱 A phone layout built around one job: find a stack, open it, edit it or act on it, and watch its logs, with the actions at the bottom of the screen
- ↔️ Resizable stack list on desktop; search by name, agent or port, and filter by agent, status, port conflicts or available updates

**Access and automation**
- 🔐 Two-factor login (TOTP), optional Cloudflare [Turnstile CAPTCHA](#optional-cloudflare-turnstile-captcha), and login rate limits per client
- 👤 [Run as a regular user](#runtime) (`PUID`/`PGID`, opt-in) with a read-only, capability-dropped container
- 🌐 [REST API](#rest-api) for scripts, CI/CD and the [Home Assistant integration](#optional-home-assistant-integration-hacs)

More screenshots (phone and desktop): [docs/screenshots.md](docs/screenshots.md).

<a id="install"></a>

## 🔧 How to Install

Requirements: [Docker](https://docs.docker.com/engine/install/) 20+ or Podman (with `podman-docker`) on Linux (Ubuntu, Debian/Raspbian Bullseye or newer, CentOS, Fedora, Arch; not Windows), on amd64, arm64 or armv7.

### Basic

- Compose file and Dockge's data: `/opt/docker/dockge`
- Stacks directory: `/opt/docker/stacks`
- Port: 5001

```bash
# Create the folders (needs root under /opt), make Dockge's folder yours, and go there
sudo mkdir -p /opt/docker/dockge/data /opt/docker/stacks \
  && sudo chown "$USER": /opt/docker/dockge && cd /opt/docker/dockge

# Download the compose file (saved as compose.yaml)
curl https://raw.githubusercontent.com/Ext745/dockge/master/compose.yaml --output compose.yaml

# Start Dockge
docker compose up -d
```

Dockge then runs as user `1000:1000` (see [Running as a regular user](#runtime)) and sees only its own data folder and `/opt/docker/stacks`, not your apps' data. Bind-mount folders outside the stacks folder (such as `/opt/docker/<app>`) are created by Docker, owned by root; if an app runs as a regular user, create its folder first. Already running Dockge from another folder? Nothing needs to move: these paths are only the recommended layout for new installs.

### Advanced

To use a different stacks directory or port, generate a compose file with the [interactive generator](https://dockge.kuma.pet) or its URL, and save it in `/opt/docker/dockge`:

```bash
curl "https://dockge.kuma.pet/compose.yaml?port=5001&stacksPath=/opt/docker/stacks" --output compose.yaml
```

Then set its `image:` to `ghcr.io/ext745/dockge:2.15.0` (the generator uses the upstream image). To run Dockge as a regular user, add under `environment:` (see [Running as a regular user](#runtime); without `DOCKGE_DROP_ROOT`, Dockge stays root and `PUID`/`PGID` only set the owner of the files it writes):

```yaml
      - PUID=1000
      - PGID=1000
      - DOCKGE_DROP_ROOT=true
```

### -OR- copy and paste

Save this as `/opt/docker/dockge/compose.yaml` (create the folders first: `sudo mkdir -p /opt/docker/dockge /opt/docker/stacks && sudo chown "$USER": /opt/docker/dockge /opt/docker/stacks`), then run `docker compose up -d` in that folder:

```yaml
services:
  dockge:
    image: ghcr.io/ext745/dockge:2.15.0
    restart: unless-stopped
    ports:
      - 5001:5001
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
      - /opt/docker/dockge/data:/app/data
      - /opt/docker/stacks:/opt/docker/stacks
    environment:
      - PUID=1000
      - PGID=1000
      - DOCKGE_DROP_ROOT=true
      - DOCKGE_STACKS_DIR=/opt/docker/stacks
    read_only: true
    tmpfs:
      - /tmp
    security_opt:
      - no-new-privileges:true
    cap_drop:
      - ALL
    cap_add:
      - CHOWN
      - DAC_OVERRIDE
      - FOWNER
      - SETUID
      - SETGID

# ports: host:container. To listen on one address only: 192.168.1.10:5001:5001
# /opt/docker/dockge/data: Dockge's database and settings. Back this folder up.
# /opt/docker/stacks: your stacks. Both sides MUST be the same full path.
# PUID/PGID + DOCKGE_DROP_ROOT=true: the user Dockge runs as (see the README).
```

<a id="runtime"></a>

## Running as a regular user (PUID/PGID)

With `PUID`, `PGID` and `DOCKGE_DROP_ROOT=true` set (the quickstart uses `1000`), Dockge starts as root for a moment, then:

1. takes ownership of its own folders: `data/`, the stacks folder, each stack's folder and its `compose.yaml` / `compose.override.yaml` / `.env`. Your apps' data is never touched;
2. joins the group that owns `/var/run/docker.sock`, whatever its number is on your host;
3. switches to `PUID:PGID` with no Linux capabilities, and runs from there.

No `chown`, no `getent group docker`, no `group_add`. Before every Deploy, Start, Restart or Update, Dockge also creates the stack's missing bind-mount folders (`./relative` ones and `${VARIABLE}` paths from `.env`), owned by `PUID:PGID`, so containers that run as `1000` can write to them.

| Your compose file | What happens |
|---|---|
| No `PUID`/`PGID`, no `user:` | Runs as root, as before |
| `PUID`/`PGID`, no `DOCKGE_DROP_ROOT` | Runs as root; the files and folders it creates are owned by `PUID:PGID` |
| `PUID`/`PGID` and `DOCKGE_DROP_ROOT=true` | Starts as root, fixes ownership, switches to `PUID:PGID` |
| `user: "1000:989"` | Runs as that user from the start; can't change ownership |

<details>
<summary><b>More: root-owned app data, hardening, private registries</b></summary>

- **Root-owned app data:** when a stack's Delete or a node-to-node Transfer hits files a container wrote as root, Dockge does that one step in a short-lived root helper container of its own image (`--network none`, only that stack folder mounted).
- **Hardening in the quickstart:** read-only filesystem, `no-new-privileges`, and every capability dropped except the five the start-up step needs. Dockge itself runs with none.
- **What it doesn't change:** `docker.sock` is root-equivalent on the host whoever holds it, so this is not a sandbox. Keep Dockge off the internet (LAN address, VPN or TLS reverse proxy), turn on 2FA, and leave the console off unless you need it.
- **Private registries:** logins are kept in `data/docker-config`; a `/root/.docker` mount from older instructions is copied there once on the first start.
- `.env` and `global.env` are saved readable by their owner only (`0600`).

</details>

<a id="bind-roots"></a>

<details>
<summary><b>Installed with an older quickstart that mounted all of <code>/opt/docker</code>?</b></summary>

Some older quickstarts mounted all of `/opt/docker` into Dockge and set `DOCKGE_BIND_ROOTS=/opt/docker`, so Dockge could create your apps' bind folders. That also let Dockge read and write every app's data, which it doesn't need. The quickstart now mounts only Dockge's data folder and the stacks folder, like upstream. Your old setup keeps working; to switch it back, run this on the Docker host:

```bash
curl -fsSL https://raw.githubusercontent.com/Ext745/dockge/master/extra/narrow-bind-root.sh -o narrow-bind-root.sh
less narrow-bind-root.sh     # read it first: it changes nothing until you answer y
bash narrow-bind-root.sh
```

It changes two lines of Dockge's `compose.yaml`, shows a diff and waits for `y`. Nothing moves. It warns about stacks that read files outside the stacks folder, backs up the compose file to `~/dockge-backup-<date>`, restarts only Dockge, and prints an undo command.

</details>

<a id="upgrade"></a>

## ⬆️ Upgrading an older install

<details>
<summary><b>What changes if you only update the image, and how to move to the recommended setup</b></summary>

### If you only change the image tag

The [one-line update](#update) changes only the image tag. What Dockge does then depends on what your compose file already has:

| Your compose file today | After updating only the image |
|---|---|
| No `PUID`/`PGID`, no `user:` (most installs) | **Runs as root, exactly as before.** You will notice two things: missing `./` bind-mount folders are created before a stack starts (as root, as Docker did); `.env` and `global.env` become readable by their owner only (`0600`) the next time they are saved. If root owns them, read them on the host with `sudo` |
| `PUID`/`PGID` set (they set the owner of stack files while Dockge runs as root) | **Unchanged:** still runs as root, and `PUID`/`PGID` still set the owner of the files it writes, now also of the bind-mount folders it creates. To run as that user instead, add `DOCKGE_DROP_ROOT=true` (below) |
| `user: "<uid>:<gid>"` (the old non-root workaround) | **Unchanged:** runs as that user. Bind-mount folders inside the stacks folder are now created as that user. If `PUID`/`PGID` are also set and differ, a warning appears after login |

In every case your login, settings and stacks are kept, and your stacks keep running while Dockge restarts. What an image update does **not** add: the read-only filesystem, `no-new-privileges` and the dropped capabilities. Those come from the compose file, below. Your stacks and app data stay where they are; nothing has to move.

### Moving to the recommended setup

**With the migration script** (any install started with `docker compose`). Run it on the Docker host, as your normal user:

```bash
curl -fsSL https://raw.githubusercontent.com/Ext745/dockge/master/extra/migrate-to-puid.sh -o migrate-to-puid.sh
less migrate-to-puid.sh      # read it first: it is short and changes nothing until you answer y
bash migrate-to-puid.sh
```

It reads your running Dockge (compose file, port and IP, data and stacks folders, other settings such as `TZ` or Turnstile keys), then asks for `PUID`/`PGID` (your ids by default) and adds `DOCKGE_DROP_ROOT=true`. Your stacks mount stays as it is. It then shows the new `compose.yaml` and a diff, and waits for `y`. Then it backs up the old file and the data folder to `~/dockge-backup-<date>`, switches, waits until Dockge answers, and prints the address and a ready-made undo command. It refuses, without changing anything, when the compose file has something it would lose: other services, custom networks, `env_file`, `${VARIABLE}` substitution or unknown settings. Use the steps below for those. The [one-line update](#update) keeps working afterwards.

**By hand:**

1. **Back up.** In the folder with Dockge's `compose.yaml`: `docker compose stop dockge`, then copy `compose.yaml` and Dockge's data folder (the one mounted at `/app/data`) somewhere safe.
2. **Edit `compose.yaml`**, keeping your own port and data folder:
   - remove `user:` and `group_add:` if you have them;
   - add `PUID` and `PGID` with your own ids (`id -u`, `id -g`), and `DOCKGE_DROP_ROOT=true`. Use your own group, not the docker group: that one is found automatically;
   - keep your stacks mount and `DOCKGE_STACKS_DIR` as they are;
   - add `read_only`, `tmpfs`, `security_opt`, `cap_drop` and `cap_add` from the [quickstart compose file](#install);
   - set the image tag to the new version.
3. **Start it:** `docker compose up -d`. `docker compose logs dockge | grep entrypoint` should show `running as uid … gid … (groups …)`.
4. **To go back,** restore the saved `compose.yaml` and run `docker compose up -d`. The data folder doesn't need restoring: the files stay usable by the old setup.

<details>
<summary><b>Example: from <code>user: "1000:989"</code> (the old non-root workaround) to PUID/PGID</b></summary>

A common older setup keeps the compose file and Dockge's data in the same folder:

```yaml
    user: "1000:989"           # remove: Dockge switches user itself now
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
      - /opt/docker/dockge:/app/data
      - /opt/docker/stacks:/opt/docker/stacks
```

Change it to this. The data folder stays where it is, so nothing has to move:

```yaml
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
      - /opt/docker/dockge:/app/data
      - /opt/docker/stacks:/opt/docker/stacks
    environment:
      - PUID=1000                    # your `id -u`
      - PGID=1000                    # your `id -g` (not the docker group: that one is found automatically)
      - DOCKGE_DROP_ROOT=true        # switch to PUID/PGID after start-up
      - DOCKGE_STACKS_DIR=/opt/docker/stacks
    read_only: true
    tmpfs:
      - /tmp
    security_opt:
      - no-new-privileges:true
    cap_drop:
      - ALL
    cap_add: [ CHOWN, DAC_OVERRIDE, FOWNER, SETUID, SETGID ]
```

Back up first (`docker compose stop dockge`, then copy `compose.yaml` and the data folder), then `docker compose up -d`. The log shows `[entrypoint] running as uid 1000 gid 1000 (groups 1000,989)`. Your stacks keep running while only Dockge restarts. To go back, restore the old `compose.yaml` and `docker compose up -d` again: the files stay usable by the old setup, so the data doesn't need restoring.

</details>

</details>

<a id="update"></a>

## How to Update

The compose file pins a release (`ghcr.io/ext745/dockge:2.15.0`) so an update never happens by surprise.

### One-line update

Dockge can't update itself (restarting its own container would cut the update off halfway), so run this on the Docker host. Set `V` to the [latest release](https://github.com/Ext745/dockge/releases/latest):

```bash
V=2.15.0; F=/opt/docker/dockge/compose.yaml
S=; docker ps >/dev/null 2>&1 || S=sudo; $S docker pull ghcr.io/ext745/dockge:$V \
  && $S sed -i.bak -E "s#(ghcr\.io/[^/]+/dockge:)[^[:space:]]+#\1$V#" "$F" \
  && $S docker compose -f "$F" up -d dockge && $S docker compose -f "$F" ps dockge \
  && echo "✅ Dockge updated to $V" || echo "❌ Update stopped: see the error above"
```

It pulls the new image first (and stops if that version doesn't exist), changes only the image tag in your compose file (keeping the original as `compose.yaml.bak`), then recreates the Dockge container. Your stacks keep running. It uses `sudo` if your user can't run `docker` directly. Roll back with `mv /opt/docker/dockge/compose.yaml.bak /opt/docker/dockge/compose.yaml` and the same `docker compose -f … up -d dockge`.

**Compose file somewhere else?** Ask Docker where it was started from, and use that path as `F`:

```bash
sudo docker ps -a \
  --format '{{.Names}}  →  {{.Label "com.docker.compose.project.config_files"}}' \
  | grep -i dockge
```

### Always on the newest release

Prefer not to pin? Use `ghcr.io/ext745/dockge:latest` in your compose file, then update with:

```bash
cd /opt/docker/dockge && docker compose pull && docker compose up -d
```

## Optional: Cloudflare Turnstile CAPTCHA

To require a CAPTCHA challenge on the login page, set both of the following environment variables on the Dockge container. If either is unset, CAPTCHA verification is skipped.

```
      - TURNSTILE_SITE_KEY=<your Turnstile site key>
      - TURNSTILE_SECRET_KEY=<your Turnstile secret key>
```

Keys can be created in the [Cloudflare dashboard](https://developers.cloudflare.com/turnstile/get-started/).

## Optional: Embedding Dockge in a dashboard

By default Dockge refuses to be shown inside an iframe on another site (`X-Frame-Options: SAMEORIGIN`, `frame-ancestors 'self'`), because a page that frames it could trick you into clicking Docker actions. If you embed Dockge in a dashboard such as Home Assistant or Organizr, set:

```
      - DOCKGE_ALLOW_FRAMING=true
```

Only do this if Dockge is not reachable from untrusted networks.

## Optional: Home Assistant integration (HACS)

**[darthrater78/ha-dockge](https://github.com/darthrater78/ha-dockge)** is a custom Home Assistant integration that adds your Dockge stacks and containers to Home Assistant so you can watch and control them from there:

- A sensor for each container showing its state (running, exited, etc.), image and health
- Start, Stop, Restart and Down buttons for each stack
- `dockge.start_stack`, `dockge.stop_stack`, `dockge.restart_stack` and `dockge.system_prune` services for automations
- Support for multiple Dockge agents, each shown as its own device

**This fork is required.** The integration talks to Dockge through the [REST API](#rest-api), which the original Dockge does not have.

The integration is not in the default HACS store. Add it to HACS as a custom repository:

1. In Dockge, set an API key (`DOCKGE_API_KEY`, see [Authentication](#authentication)).
2. In HACS, open the menu (three dots, top right) and choose **Custom repositories**. Add `https://github.com/darthrater78/ha-dockge` with category **Integration**.
3. Download **Dockge** in HACS and restart Home Assistant.
4. Go to **Settings > Devices & Services > Add Integration**, search for **Dockge**, and enter your Dockge URL (for example `http://192.168.1.100:5001`) and the API key.

Use an `https://` URL where you can: the API key is sent with every request. For a dashboard card, see [Dockge Card](https://github.com/darthrater78/dockge-card).

<a id="rest-api"></a>

## REST API

Dockge has a REST API for managing stacks from scripts. It runs on the main instance only; agents need no changes. (Framework from [finder39/dockge](https://github.com/finder39/dockge).)

### Authentication

All API endpoints require a static API key passed in the `X-API-Key` header.

Set your API key via environment variable:
```
      - DOCKGE_API_KEY=your-secret-api-key-here
```

Or set it at runtime through the UI/socket settings. The key is stored as a SHA-256 hash.

<details>
<summary><b>Endpoints, parameters, examples and agent compatibility</b></summary>

### Endpoints

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/stacks` | List all stacks (local and remote agents) |
| `GET` | `/api/stacks/:name` | Get details for a single stack |
| `POST` | `/api/stacks/:name/start` | Start a stack |
| `POST` | `/api/stacks/:name/stop` | Stop a stack |
| `POST` | `/api/stacks/:name/restart` | Restart a stack |
| `POST` | `/api/stacks/:name/update` | Pull images and restart a stack |
| `POST` | `/api/stacks/:name/down` | Tear down a stack |
| `GET` | `/api/version-sync/scan` | Scan for image tag mismatches between compose files and running containers |
| `POST` | `/api/version-sync/sync` | Sync a specific service's compose image to the running version |
| `POST` | `/api/version-sync/sync-all` | Sync all mismatched services for a stack |
| `GET` | `/api/version-sync/history` | Query version sync history with pagination |
| `POST` | `/api/version-sync/revert` | Revert a previous version sync |

### Query Parameters

**`GET /api/stacks`** and **`GET /api/stacks/:name`** accept:
- `?endpoint=hostname:port` — target a specific remote agent

**`GET /api/version-sync/scan`** accepts:
- `?stackName=mystack` — scan a specific stack (omit to scan all)
- `?endpoint=hostname:port` — target a specific remote agent

**`POST /api/version-sync/sync`** accepts JSON body:
- `stackName` (string, required) — stack to sync
- `service` (string, required) — service name within the stack
- `newImage` (string, required) — image tag to write into the compose file

**`POST /api/version-sync/sync-all`** accepts JSON body:
- `stackName` (string, required) — stack to sync all mismatches for

**`GET /api/version-sync/history`** accepts:
- `?page=1&limit=20` — pagination
- `?stackName=mystack` — filter by stack name
- `?service=myservice` — filter by service name

**`POST /api/version-sync/revert`** accepts JSON body:
- `stackName` (string, required) — stack containing the service to revert
- `service` (string, required) — service to revert to its previous image

### Example

```bash
# List all stacks
curl -H "X-API-Key: your-key" http://localhost:5001/api/stacks

# Scan all stacks for compose/running image mismatches
curl -H "X-API-Key: your-key" http://localhost:5001/api/version-sync/scan

# Scan a specific stack
curl -H "X-API-Key: your-key" "http://localhost:5001/api/version-sync/scan?stackName=myapp"

# Sync a service to its running image
curl -X POST -H "X-API-Key: your-key" -H "Content-Type: application/json" \
  -d '{"stackName":"myapp","service":"web","newImage":"nginx:1.27"}' \
  http://localhost:5001/api/version-sync/sync

# Revert a previous sync
curl -X POST -H "X-API-Key: your-key" -H "Content-Type: application/json" \
  -d '{"stackName":"myapp","service":"web"}' \
  http://localhost:5001/api/version-sync/revert
```

### Agent Compatibility

The API talks to remote agents over Socket.IO. Run the same Dockge version on the main instance and every agent: older agents are listed in the response, or skipped with a warning by checks they don't know (such as Compose Drift Check).

</details>

## Version History

Full notes for each release are on [GitHub Releases](https://github.com/Ext745/dockge/releases).

| Version | Date | Type | What changed |
|---|---|---|---|
| [2.15.0](https://github.com/Ext745/dockge/releases/tag/v2.15.0) | 2026-12-26 | Fix / Security | Update no longer skips stacks with a finished one-time container or a stopped service; Transfer keeps file owners, permissions and links, stops everything before copying, and leaves stopped services stopped; "partial" and "unhealthy" stack statuses; delete dialog lists what goes and asks for the stack name; number and long-form ports on service cards; Node.js 22.24.0 and dependency security fixes |
| [2.14.0](https://github.com/Ext745/dockge/releases/tag/v2.14.0) | 2026-12-08 | Feature | Network map and shared proxy network; stack file backups with restore; opt-in CPU platform per stack with QEMU; restart policy on service cards; stopped services show "exited"; Docker calls that hang time out; every failed request answers |
| [2.13.2](https://github.com/Ext745/dockge/releases/tag/v2.13.2) | 2026-12-08 | Fix | Registry logins page was blank with two or more agents; Image updates help points to Registry logins |
| [2.13.1](https://github.com/Ext745/dockge/releases/tag/v2.13.1) | 2026-12-05 | Fix | Registry logins page uses the same styling as the other settings pages |
| [2.13.0](https://github.com/Ext745/dockge/releases/tag/v2.13.0) | 2026-12-05 | Feature | Node-to-node transfer copies named volumes and bind-mounted data; registry logins for private registries |
| [2.12.6](https://github.com/Ext745/dockge/releases/tag/v2.12.6) | 2026-11-15 | Fix | Converting `docker run` commands kept quotes inside arguments (`--sysctl`, labels, log options…); vue-i18n 11 security update |
| [2.12.5](https://github.com/Ext745/dockge/releases/tag/v2.12.5) | 2026-11-08 | Fix | Progress terminal could shrink to 1-3 rows |
| [2.12.4](https://github.com/Ext745/dockge/releases/tag/v2.12.4) | 2026-11-06 | Fix | Progress terminal keeps its width across an action; Pull dialog shows `<none>` images |
| [2.12.3](https://github.com/Ext745/dockge/releases/tag/v2.12.3) | 2026-10-31 | Sync | darthrater78 2.4.2: quickstart mounts only Dockge's data and stacks folders; dependency security fixes |
| [2.12.2](https://github.com/Ext745/dockge/releases/tag/v2.12.2) | 2026-10-25 | Sync / Fix | darthrater78 2.4.1 (Node.js security update); offline-agent actions fail fast; login limit per client |
| [2.12.1](https://github.com/Ext745/dockge/releases/tag/v2.12.1) | 2026-10-18 | Fix | Paste and select-to-copy in container terminals, also over plain HTTP |
| [2.12.0](https://github.com/Ext745/dockge/releases/tag/v2.12.0) | 2026-10-11 | Sync / Feature | darthrater78 2.4.0: run as a regular user (opt-in with `DOCKGE_DROP_ROOT=true`), bind-mount folders created before start |
| [2.11.2](https://github.com/Ext745/dockge/releases/tag/v2.11.2) | 2026-10-05 | Security | npm audit fixes |
| [2.11.1](https://github.com/Ext745/dockge/releases/tag/v2.11.1) | 2026-10-05 | Fix | Agent Maintenance lists refresh after System Prune |
| [2.11.0](https://github.com/Ext745/dockge/releases/tag/v2.11.0) | 2026-10-02 | Feature | Update available: stacks with a newer image on their registry are marked |
| [2.10.3](https://github.com/Ext745/dockge/releases/tag/v2.10.3) | 2026-10-02 | Fix | Stack Update shows its live output again |
| [2.10.2](https://github.com/Ext745/dockge/releases/tag/v2.10.2) | 2026-09-29 | Fix | Volume "Prune all" keeps the volumes of stacks that are down |
| [2.10.1](https://github.com/Ext745/dockge/releases/tag/v2.10.1) | 2026-09-29 | Fix | Image Delete removes only the selected tag; no legacy-builder notice on prune |
| [2.10.0](https://github.com/Ext745/dockge/releases/tag/v2.10.0) | 2026-09-28 | Feature | "Prune all images" keeps images any stack uses |
| [2.9.0](https://github.com/Ext745/dockge/releases/tag/v2.9.0) | 2026-09-28 | Feature | Import Portainer stacks |
| [2.8.0](https://github.com/Ext745/dockge/releases/tag/v2.8.0) | 2026-09-28 | Feature | Import `docker run` containers |
| [2.7.0](https://github.com/Ext745/dockge/releases/tag/v2.7.0) | 2026-09-28 | Feature | Import Stacks page |
| [2.6.1](https://github.com/Ext745/dockge/releases/tag/v2.6.1) | 2026-09-28 | Fix | Form editors change only what you edited |
| [2.6.0](https://github.com/Ext745/dockge/releases/tag/v2.6.0) | 2026-09-28 | Feature | Compose check before Save and Deploy; Format and "Format on save" |
| [2.5.2](https://github.com/Ext745/dockge/releases/tag/v2.5.2) | 2026-09-27 | Fix | Stacks with an invalid `compose.yaml` can be deleted |
| [2.5.1](https://github.com/Ext745/dockge/releases/tag/v2.5.1) | 2026-09-27 | Fix | New-release notice checks this fork's releases |
| [2.5.0](https://github.com/Ext745/dockge/releases/tag/v2.5.0) | 2026-09-27 | Sync / Feature | darthrater78 2.3.1: phone layout, resizable terminals, port-conflict checks; raw-keystroke host Console |
| [2.4.0](https://github.com/Ext745/dockge/releases/tag/v2.4.0) | 2026-09-19 | Feature | Download Log and Copy-all on terminals; transfer rolls back on failure |
| [2.3.0](https://github.com/Ext745/dockge/releases/tag/v2.3.0) | 2026-09-19 | Feature | Node-to-node stack transfer; interactive progress terminal |
| [2.2.0](https://github.com/Ext745/dockge/releases/tag/v2.2.0) | 2026-09-19 | Feature | First release: darthrater78 2.1.0 plus Agent Maintenance and more from hamphh/dockge |

<a id="credits"></a>

## Credits

- **[louislam/dockge](https://github.com/louislam/dockge)**: the original Dockge by Louis Lam ([intro video](https://youtu.be/AWAlOQeNpgU?t=48), 2023 UI).
- **[darthrater78/dockge](https://github.com/darthrater78/dockge)**: the base of this fork. Its new code (REST API, Compose Drift Check, 2FA, port-conflict detection, the phone layout, running as a regular user and more) was written by [Claude Code](https://claude.ai/code) under human direction; build history and contributor credits are in [their README](https://github.com/darthrater78/dockge/blob/master/README.md).
- **This fork** was also written by Claude Code, and ports work from other forks:
  - [hamphh/dockge](https://github.com/hamphh/dockge) 1.2: Agent Maintenance, the ignore-status label, full-screen editor, stack-list filter ([PORTING.md](PORTING.md) has the details and what was left out on purpose)
  - [NekoSuneProjectsForks/dockge](https://github.com/NekoSuneProjectsForks/dockge): node-to-node transfer (with data), the interactive progress terminal, the CPU platform switcher, and Docker call timeouts
  - [ethanpil/dockge-mod](https://github.com/ethanpil/dockge-mod): registry logins, the network map and shared proxy network, stack file backups, the restart policy on service cards, the delete dialog that asks for the stack name, and fixes from its code review
  - [vidaniello/dockge](https://github.com/vidaniello/dockge): the idea that a cleanly finished one-time container doesn't make its stack "exited"
  - Manoj7ar's pull requests to louislam/dockge ([#1019](https://github.com/louislam/dockge/pull/1019), [#1020](https://github.com/louislam/dockge/pull/1020)): number and long-form ports, and variables inside them
  - [Lorwell/dockge](https://github.com/Lorwell/dockge): the raw-keystroke host console
  - [finder39/dockge](https://github.com/finder39/dockge): the REST API framework (via darthrater78)

## 🗣️ Community and Contribution

### Bug Reports and Help
This fork doesn't run its own issue tracker or discussion board. Almost all of Dockge's code comes from upstream, so report bugs and ask questions at [darthrater78/dockge](https://github.com/darthrater78/dockge/issues) (this fork's base), or [louislam/dockge](https://github.com/louislam/dockge/issues) for the original project. Please check that the problem also happens on their release, since this fork's own additions aren't theirs to support.

### Security Issues
Please report privately: https://github.com/Ext745/dockge/security/advisories/new

How Dockge handles security (login, API key, stored data, releases): [Security architecture](SECURITY.md#security-architecture)

### Translation
If you want to translate Dockge into your language, please read [Translation Guide](https://github.com/Ext745/dockge/blob/master/frontend/src/lang/README.md)

### Create a Pull Request

Be sure to read the [guide](https://github.com/Ext745/dockge/blob/master/CONTRIBUTING.md), as we don't accept all types of pull requests and don't want to waste your time.

## FAQ

#### "Dockge"?

A word Louis Lam made up, after Twitch emotes like `sadge`, `bedge` or `wokege`. It was meant to sound like `Dodge`, but `Dockage` is fine too.

#### Can I manage existing stacks or single containers?

Yes: **Import Stacks** (menu → Import Stacks) brings in compose projects running from other folders, `docker run` containers and Portainer stacks, each with a roll back. A compose file you copy into `/opt/docker/stacks/<stackName>/compose.yaml` yourself shows up after **Scan Stacks Folder** in the top-right menu.

#### Is Dockge a Portainer replacement?

For compose stacks, yes. Dockge does everything through `compose.yaml` (also known as `docker-compose.yml`, run with [Compose V2](https://docs.docker.com/compose/migrate/)); Agent Maintenance covers the containers, images, networks and volumes around them. You can run both side by side.
