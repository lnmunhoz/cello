---
title: Self-hosting the board
summary: Running the board on a server of your own (the box) in Docker behind Caddy at https://cello.box on the tailnet. Building, the Caddy block, the token, updating, restoring, moving the Mac's board there and back, and pointing the CLI at it.
---

# Self-hosting the board

The board can run on a home server instead of the Mac: `cello start` in Docker, behind Caddy at `https://cello.box`, reached over Tailscale. The CLI, the desktop app and a phone browser all use that one board. The image is `docker/server.Dockerfile`; the stack is `docker/compose.example.yml`.

```mermaid
flowchart TD
  Mac["cello CLI on the Mac<br/>Bearer token"] --> Caddy
  Phone["Browser<br/>/login once, then a cookie"] --> Caddy
  Caddy["Caddy on the box (host network)<br/>cello.box, tls internal"] -->|"127.0.0.1:8113"| Server["cello start in Docker<br/>hostname cello, uid 1000"]
  Server --> Data["./data: cello.db, assets/, backups/"]
```

## Set it up on the box

```bash
mkdir -p ~/cello-docker && cd ~/cello-docker
git clone git@github.com:lnmunhoz/cello.git src
cp src/docker/compose.example.yml compose.yml
mkdir data && sudo chown 1000:1000 data            # the container runs as uid 1000
printf 'CELLO_SERVER_TOKEN=%s\nCELLO_ALLOWED_HOSTS=cello.box\n' "$(openssl rand -hex 32)" > .env
chmod 600 .env
CELLO_BUILD_COMMIT=$(git -C src rev-parse --short HEAD) docker compose build
docker compose up -d
docker compose logs cello                          # Cello is running at http://0.0.0.0:4747 (data in /data)
```

- **The token** is 64 hex characters from `openssl rand -hex 32`. The server refuses anything shorter. Keep it only in `.env` and in the Mac's `~/.config/cello/config.json`.
- **The image** builds the CLI with the web app inside for the box's own architecture (`TARGETARCH`), so the same file builds on an x86_64 box and on an arm64 Mac. `CELLO_BUILD_COMMIT` gives the build its commit, since the build context has no `.git`.
- **The port** is published on `127.0.0.1` only, so nothing but Caddy on the same machine reaches it. 8113 was free on the box; any free loopback port works if it matches the Caddy block.
- **`hostname: cello`** stays fixed: the server's lock is keyed by host name, and a recreated container with a new one would never take over a lock left by a crash.

## The Caddy block

Caddy runs in `~/box-gateway` on the host network and proxies `*.box` names to loopback ports. CoreDNS there already answers every `*.box` name, so only Caddy needs the new site. Add to `~/box-gateway/Caddyfile`:

```caddy
# Cello (~/cello-docker): the task board. Needs its token (/login once in a browser).
cello.box {
    tls internal
    reverse_proxy 127.0.0.1:8113
}
```

Then reload it:

```bash
docker exec box-gateway-caddy-1 caddy reload --config /etc/caddy/Caddyfile --address unix//config/caddy-admin.sock
```

Caddy passes `Host: cello.box` through, which the server accepts because of `CELLO_ALLOWED_HOSTS=cello.box`. A browser's origin must be exactly `https://cello.box`.

If Caddy ever runs on a Docker network instead of the host's, put the service on that network, drop `ports:`, and use `reverse_proxy cello:4747`.

## Point the Mac at it

```bash
cello remote set https://cello.box < token.txt   # reads the token from stdin, pins Caddy's root CA
cello remote status
```

Caddy's root ("Caddy Local Authority", from `http://ca.box`) must be trusted in the Mac's keychain first, or pass it with `--ca`. [cli.md](cli.md) ("A board on another machine") has the details.

## Update the box

Back up first, from the Mac: `cello backup` works against an older box, so it's safe before the update.

```bash
cello backup                                         # on the Mac
# on the box:
cd ~/cello-docker
git -C src pull
CELLO_BUILD_COMMIT=$(git -C src rev-parse --short HEAD) docker compose build
docker compose up -d
```

Update the box before the Mac's `cello`: a CLI newer than the board refuses to talk to it.

## Restore a backup

Backups are in `data/backups/`. The server must be stopped while a restore runs:

```bash
docker compose run --rm cello backup list
docker compose stop cello && docker compose run --rm cello restore <id> && docker compose up -d
```

## Moving the Mac's board to the box

Run it in order, once slices 1 to 5 of CEL-237 have shipped.

1. Check that each project's repo path equals `git rev-parse --show-toplevel` of that path. List any that don't.
2. Stop the local board: `cello service uninstall`, then quit the app. Check that `~/.cello/server.lock` is gone.
3. Run `cello backup`. With the server down, it reads the database straight from disk and writes one consistent file (`VACUUM INTO`).
4. rsync **that backup's** `cello.db` and its `assets/` to `box:~/cello-docker/data/`.
5. On the box:
   - run `sqlite3 cello.db 'PRAGMA integrity_check'`
   - compare the highest `events.seq` and the asset count with the Mac's backup
   - `sudo chown -R 1000:1000 data`
   - then run `docker compose up -d`
6. Run `cello remote set https://cello.box`, then check it with `cello remote status`, `cello context` and `cello task list`.

`~/.cello` stays untouched for 2 weeks as the rollback copy.

### Rollback

1. On the box, `docker compose stop cello`.
2. Run `cello backup` in the container: `docker compose run --rm cello backup`.
3. rsync that backup to the Mac and `cello restore` it.
4. `cello remote clear`, then `cello service install`.

## The accepted risk

Backups stay on the box, next to the board (`data/backups/`, 14 daily). Once the 2-week `~/.cello` copy on the Mac is gone, one dead disk on the box loses the board and all its backups. This was accepted (Dec 1, 2026). Copying `data/backups/` off the box now and then is the cheap fix.
