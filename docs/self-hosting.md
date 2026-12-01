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

- **Update the box together with the Mac's `cello`.** A CLI an older minor version than the board (0.8 against 0.9) is refused; one a patch behind only gets a warning. And `cello doc publish` and `cello task comment --attach` upload files (`POST /uploads`) since CEL-237: a `cello` from before that can't attach files to a newer box, and a newer one gets "older than this cello and can't take uploads" from an older box.
- **A release with the board on the box** (`bun run release` on the Mac) puts the new `cello` live on the Mac, restarts no service (there is none after the move), and prints these commands for the box.

## Restore a backup

Backups are in `data/backups/`. The server must be stopped while a restore runs:

```bash
docker compose run --rm cello backup list
docker compose stop cello && docker compose run --rm cello restore <id> && docker compose up -d
```

## Moving the Mac's board to the box

Run it in order, once, after "Set it up on the box": that started an empty board, which the restore below replaces.

1. Check that each project's repo path equals `git rev-parse --show-toplevel` of that path. List any that don't.
2. Stop the local board: `cello service uninstall`, then quit the app. Check that `~/.cello/server.lock` is gone.
3. Back up the Mac's board: `CELLO_DATA_DIR=~/.cello cello backup`. `CELLO_DATA_DIR` makes `cello` ignore a remote board set earlier, so this always backs up the Mac's own board. With its server down it reads the database straight from disk and writes one consistent copy (`VACUUM INTO`) to `~/.cello/backups/<id>`. Note the id it prints.
4. On the box, stop the empty board: `cd ~/cello-docker && docker compose stop cello`.
5. Copy the backup into the box's backups: `rsync -a ~/.cello/backups/<id> box:cello-docker/data/backups/`.
6. On the box, restore it:
   ```bash
   sudo chown -R 1000:1000 data
   docker compose run --rm cello restore <id>
   docker compose up -d
   ```
   `restore` checks the database (`PRAGMA integrity_check`) before it swaps anything in, keeps a safety backup of the empty board, and reports the files it copied against the backup's count. Never copy a `cello.db` over `data/` by hand: SQLite would replay the old board's `-wal` file onto it.
7. Point the Mac at the box (next section), then check with `cello remote status`, `cello context` and `cello task list`.

`~/.cello` stays untouched for 2 weeks as the rollback copy.

### Rollback

1. On the box, `docker compose stop cello`.
2. Back up the box's board in the container: `docker compose run --rm cello backup`. Note the id.
3. Copy it to the Mac's backups: `rsync -a box:cello-docker/data/backups/<id> ~/.cello/backups/`, then `cello restore <id>` (it always restores the Mac's `~/.cello`).
4. `cello remote clear`, then `cello service install`.

## Point the Mac at it

Copy Caddy's root certificate from the box over SSH and pin it, with the token piped straight from the box's `.env`, so it never sits in a file on the Mac:

```bash
mkdir -p ~/.config/cello
ssh box 'docker exec box-gateway-caddy-1 cat /data/caddy/pki/authorities/local/root.crt' > ~/.config/cello/caddy-root.crt
ssh box 'sed -n "s/^CELLO_SERVER_TOKEN=//p" ~/cello-docker/.env' | cello remote set https://cello.box --ca ~/.config/cello/caddy-root.crt
cello remote status                                  # Pinned: Caddy Local Authority - 2026 ECC Root (SHA-256 …)
```

- **The root comes over SSH**, which already proves it's the box. Don't fetch it from `http://ca.box` to trust or pin it: plain http can be answered by anyone between you and the box. `~/box-gateway/caddy-root.crt` on the box is the same file (same SHA-256), for devices that need it.
- **Without `--ca`**, `cello remote set` pins the root added to the Mac's keychain that signed the board's certificate, if Caddy's root is there.
- [cli.md](cli.md) ("A board on another machine") has the details.

## The accepted risks

Backups stay on the box, next to the board (`data/backups/`, 14 daily). Once the 2-week `~/.cello` copy on the Mac is gone, one dead disk on the box loses the board and all its backups. This was accepted (Dec 1, 2026). Copying `data/backups/` off the box now and then is the cheap fix.

A phone browser can't pin a root the way the CLI and the app do: it trusts any public CA, and its `cello_token` cookie goes to whatever answers as `cello.box`. Off the tailnet that name is someone else's public domain, so a phone that opens it there could hand them the token. This was accepted with the name (Dec 1, 2026); open the board on the phone only with Tailscale on.
