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
- **The image** builds the CLI with the web app inside for the box's own architecture (`TARGETARCH`), so the same file builds on an x86_64 box and on an arm64 Mac. `CELLO_BUILD_COMMIT` gives the build its commit, since the build context has no `.git`. The compose file passes `./src/.git` as a second context (`git`), so the image stores the repo's first-parent log (`CELLO_COMMIT_LOG`) and Settings → Builds lists what each build brought. A compose file from before CEL-251 builds fine, but every build says "no changes": copy `compose.example.yml` over it again.
- **The port** is published on `127.0.0.1` only, so nothing but Caddy on the same machine reaches it. 8113 was free on the box; any free loopback port works if it matches the Caddy block.
- **`hostname: cello`** stays fixed: the server's lock is keyed by host name, and a recreated container with a new one would never take over a lock left by a crash.

Once the Caddy block below is in, check it from the Mac (on the tailnet):

```bash
curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' -H 'Accept: text/html' -k https://cello.box/   # 302 https://cello.box/login
curl -s -o /dev/null -w '%{http_code}\n' -k https://cello.box/auth/check                              # 401: no token
```

- **Only a browser gets the redirect.** A page request without a token answers 302 to `/login` only when it sends `Accept: text/html`; a plain `curl` gets 401.
- **Test from the tailnet, not `127.0.0.1` on the box.** Caddy listens on the box's Tailscale address only, so `--resolve cello.box:443:127.0.0.1` finds nothing. On the box itself use `--resolve cello.box:443:<the box's Tailscale IP>`.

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

- **Once, for a box set up before CEL-251:** run `cp src/docker/compose.example.yml compose.yml` before the build (compose.yml holds no secrets; they're in `.env`). Without it every build in Settings → Builds says "no changes".
- **Rebuild the desktop app too.** A deploy or release updates the Mac's `cello`, but not the Cello Dev app around it. The app reads `~/.config/cello/config.json` itself, so it has to be at least as new as the box. Run this in the repo, then quit the app (⌘Q) and open it again:
  ```bash
  cd apps/desktop && bun run package -- --install    # installs /Applications/Cello Dev.app
  ```
  An app older than CEL-237 (0.8) knows nothing about remote boards: it starts its own server on `~/.cello` and fails with "was opened by a newer Cello" or shows the old local board.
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

1. Check that each project's repo path is its real folder, with no symlink in it. Run `cello context` in each repo and compare the path it prints with `git rev-parse --show-toplevel`. The Mac's server resolves symlinks in a saved path; the box can't, because the folder isn't there. A project saved as `~/projects/ThaiLookup/…` while `~/projects/ThaiLookup` links to `~/home/ThaiLookup` stops matching after the move: `cello` in that repo says it isn't a project, and `cello init` would make a second one. Nothing in the CLI changes a saved path yet, so fix those in step 7, in the restored database, while the box's server is stopped.
2. Rebuild the desktop app from the same commit as the box ("Update the box"), so it opens the remote board instead of starting its own server.
3. Stop the local board: `cello service uninstall`, then quit the app. Check that `~/.cello/server.lock` is gone.
4. Back up the Mac's board: `CELLO_DATA_DIR=~/.cello cello backup`. `CELLO_DATA_DIR` makes `cello` ignore a remote board set earlier, so this always backs up the Mac's own board. With its server down it reads the database straight from disk and writes one consistent copy (`VACUUM INTO`) to `~/.cello/backups/<id>`. Note the id it prints.
5. On the box, stop the empty board: `cd ~/cello-docker && docker compose stop cello`.
6. Copy the backup into the box's backups: `rsync -a ~/.cello/backups/<id> box:cello-docker/data/backups/`.
7. On the box, restore it:
   ```bash
   sudo chown -R 1000:1000 data
   docker compose run --rm cello restore <id>
   # only for projects step 1 found saved through a symlink, before starting the server again:
   sqlite3 data/cello.db "UPDATE project_repos SET path = replace(path, '/Users/you/projects/Link/', '/Users/you/real/Link/') WHERE path LIKE '/Users/you/projects/Link/%'"
   docker compose up -d
   ```
   `restore` checks the database (`PRAGMA integrity_check`) before it swaps anything in, keeps a safety backup of the empty board, and reports the files it copied against the backup's count. Never copy a `cello.db` over `data/` by hand: SQLite would replay the old board's `-wal` file onto it.
8. Point the Mac at the box (next section), then check with `cello remote status`, and `cello context` and `cello task list` in each repo. Open Cello Dev: its footer shows the box's build.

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

## MCP endpoint

The board serves its MCP tools over Streamable HTTP at `https://cello.box/mcp`, for mcpproxy on the box. It takes the same Bearer token as the CLI, and the allowed host, `CELLO_ALLOWED_HOSTS`, as every route does. Without the token it answers 401, and to a request with an `Origin` header it answers 403. Each session's changes show in the activity as "via" plus the client's name, so through mcpproxy they show "via mcpproxy". The mcpproxy config block and the tools are in [mcp.md](mcp.md).

## The accepted risks

Backups stay on the box, next to the board (`data/backups/`, 14 daily). Once the 2-week `~/.cello` copy on the Mac is gone, one dead disk on the box loses the board and all its backups. This was accepted (Dec 1, 2026). Copying `data/backups/` off the box now and then is the cheap fix.

A phone browser can't pin a root the way the CLI and the app do: it trusts any public CA, and its `cello_token` cookie goes to whatever answers as `cello.box`. Off the tailnet that name is someone else's public domain, so a phone that opens it there could hand them the token. This was accepted with the name (Dec 1, 2026); open the board on the phone only with Tailscale on.
