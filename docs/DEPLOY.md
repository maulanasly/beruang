# Running Beruang

Server: `43.173.12.145` (`tencent-2`), shared with the landing page, Pantura and others.
Sites: `kalkulator.rayakala.ink` (canonical) and `hitung.rayakala.id`, through nginx to
`127.0.0.1:8002`. [turaes](https://github.com/maulanasly/turaes) runs it as the app
`kalkulator`; its control plane is on the Pi. Beruang keeps nothing on the server
(ledgers live in each visitor's browser) and needs no secrets.

| What | How |
|---|---|
| Ship | merge to `main`, then `make release VERSION=x.y.z`; live a few minutes later |
| Ship without a release | Actions, `Build + Deploy`, `Run workflow` on `main` |
| Last build | on the Pi: `turaes app follow kalkulator` |
| Undo a deploy | see [Undo a bad release](#undo-a-bad-release) |
| Changed `deploy/turaes.yaml` | on the Pi: `turaes apply -f turaes.yaml`, then `turaes app deploy kalkulator` |
| Logs | on the server: `journalctl -u kalkulator -f` |

Prereleases and drafts are not deployed. **The weekday market snapshot deploys all of
`main`**, so work that is merged but not released goes live with it.

`.github/workflows/deploy.yml` uploads the build to `builds.rayakala.ink`, and turaes
fetches it. GitHub stores no key for this. If a build does not answer `/health`, turaes
goes back to the one before. turaes shows the commit of `main` that started the build,
which can be newer than the release it built.

On the Pi, load turaes' settings first, as root: `set -a; . /etc/turaes/turaes.env`.

## Undo a bad release

**1. Stop the daily deploy first.** The market snapshot deploys all of `main` at about
18:00 WIB every weekday, which would bring the bad release back:

```bash
gh workflow disable market-snapshot.yml
```

**2. Go back**, one of:

- **Fastest, no build:** **Roll back** in the turaes dashboard, or on the Pi
  `turaes app rollback kalkulator`. This goes to the previous *build*, which can be a
  snapshot deploy that already has the same problem. To choose, use the Deployments tab.
  A second **Roll back** returns to the bad build.
- **To a known release, from any machine with `gh`:** builds that tag again and deploys
  it, in about two minutes:

  ```bash
  gh workflow run deploy.yml --ref main -f tag=v0.16.1
  ```

**3. Check** `curl https://kalkulator.rayakala.ink/health` and open the page that was
broken. The commit is in the asset links:
`curl -s https://kalkulator.rayakala.ink/ | grep -o 'app.js?v=[^"]*'`.

**4. Fix `main`:** revert the change (`git revert -m 1 <merge commit>`) through a PR,
release it, then start the daily deploy again:

```bash
gh workflow enable market-snapshot.yml
```

Until then, do not run `Build + Deploy` without a tag: that also ships `main`.
Going back never loses user data, which lives in each browser. Records saved by the
newer version may use fields the older one does not know.

## DNS

Create **A** records → `43.173.12.145` (Rumahweb, outside Tencent):
`kalkulator.rayakala.ink`, `hitung.rayakala.id`
(plus `kalkulator.rayakala.id` once you want it — add to `EXTRA_DOMAINS` then).
Apex + `www.rayakala.id` belong to rayakala-landing, not this vhost.
Verify from the VPS before requesting TLS: `getent hosts kalkulator.rayakala.ink hitung.rayakala.id`.

## New server

1. Join it to turaes. On the build store's server, add
   `kalkulator=maulanasly/beruang@main:deploy.yml` to `TURAES_BUILDS_SOURCES` in
   `/etc/turaes/builds.env`, then `systemctl restart turaes-builds`.
2. Set `server` in `deploy/turaes.yaml`, copy it to the Pi and run there:

   ```bash
   turaes apply -f turaes.yaml
   turaes app follow kalkulator --url https://builds.rayakala.ink --token-file <read token>
   ```

   The build store has one read token for all apps.
3. On the server, as root, with `deploy/` and `scripts/` copied there:

   ```bash
   bash scripts/setup-nginx.sh
   DOMAIN=kalkulator.rayakala.ink EXTRA_DOMAINS="hitung.rayakala.id" EMAIL=you@example.com bash scripts/setup-tls.sh
   ```

   `setup-nginx.sh` replaces the site's config, so run `setup-tls.sh` after it.

## Market-data snapshot (degraded tier)

`static/data/snapshot.json` is refreshed every weekday by the `Market
snapshot` workflow (cron 11:00 UTC, after the IDX close) and auto-deployed
via `Build + Deploy`, since the file is baked into the binary. When Yahoo
edge rate-limits the VPS IP, quote/history/yields endpoints serve the
snapshot flagged `delayed: true` with its `as_of` date instead of erroring.
Search then looks only through the saved stocks. The file holds last prices for
Kompas100 plus nine former members (`SAVED_EXTRA`), and 1y histories for the 24
starter stocks only. Regenerate manually with `make snapshot`; the
producer refuses to overwrite on a bad Yahoo day (exit 1, workflow skips
the commit).
