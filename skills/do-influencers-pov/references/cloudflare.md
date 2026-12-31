# Cloudflare Pages publishing

`scripts/publish.py` stages a note into a private backing repo, commits it, and uploads `site/` with Cloudflare Pages Direct Upload. No GitHub Actions, no build step, and no credentials in the repo.

## One-time setup

1. Create a **private** Git repo for the site (for example `notes-pages`) and clone it locally. `publish.py` refuses to push when the GitHub repo is not private, so `/p/<uuid>/` paths never reach public history.
2. Create the Pages project once:
   ```sh
   npx wrangler pages project create <project> --production-branch main
   ```
3. In the Cloudflare dashboard, attach your custom domain to the project (Workers & Pages → project → Custom domains).
4. Create an API token with **Account → Cloudflare Pages → Edit** for that account only. Store the token and the account ID in your secret manager.
5. Decide how credentials reach `wrangler`. Either export `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`, or give the publisher a command prefix that injects them:
   ```sh
   export NOTES_DEPLOY_WRAPPER='op run --env-file=cloudflare.env --'   # 1Password
   export NOTES_DEPLOY_WRAPPER='doppler run --'                        # Doppler
   export NOTES_DEPLOY_WRAPPER='sops exec-env secrets.enc.env'         # sops
   ```
   The wrapper string is read at run time only. Keep vault paths, account IDs and broker profiles in your own environment, never in this skill or the backing repo.

## Publish

```sh
python3 -I -B scripts/publish.py INPUT.json --repo-dir "$NOTES_PAGES_REPO" --private \
  --project <project> --base-url https://notes.example.com --verify-live
```

- `--uuid <uuid-v4>` updates an existing unlisted note in place.
- `--public <slug>` publishes an indexed note and refreshes `sitemap.xml`, `llms.txt`, `robots.txt` and the directory page.
- `--dry-run` stages and validates without pushing or deploying.
- `--no-deploy` commits and pushes only; deploy later with the same wrapper.

## What the publisher writes

- `site/_headers`: `/p/*` gets `X-Robots-Tag: noindex, nofollow, noarchive`, `Referrer-Policy: no-referrer` and `Cache-Control: private, no-store, max-age=0`.
- `site/robots.txt`: `Disallow: /p/`, plus `Sitemap:` when public notes exist.
- `site/sitemap.xml`, `site/llms.txt`, `site/index.html`: public notes only.
- `site/_redirects`: `/` redirects to the configured root while no public note exists.

## Verify the live note

```sh
python3 -I -B scripts/verify_live.py --repo-dir "$NOTES_PAGES_REPO" --url https://notes.example.com/p/<uuid>/
```

It retries for CDN propagation, compares `index.html`, `brief.md` and `og.png` byte for byte with the staged files, checks the privacy headers on unlisted notes, and confirms they are absent from `sitemap.xml` and `llms.txt`. Cloudflare may append its own default headers next to the `_headers` values; the checker accepts that as long as the private directives are present.

If Cloudflare Web Analytics is enabled on the project, Cloudflare injects a beacon script into HTML responses. The checker strips it before comparing and prints a notice. Turn analytics off for the project if unlisted notes must not load third-party scripts.

## Troubleshooting

- `The Pages project "<project>" does not exist`: the token or account ID belongs to a different Cloudflare account. Nothing was uploaded; retry with the right pair.
- `Authentication error [code: 10000]`: the token lacks Pages edit permission for that account.
- Live bytes differ after several retries: another deploy replaced the site, or the staged files changed after upload. Re-run `publish.py --no-push` from the committed state.
- Never send an unlisted URL to third-party unfurl or preview testers. Unlisted is not authenticated.
