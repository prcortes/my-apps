# my-apps

Static host for over-the-air (OTA) web UI bundles, published with GitHub Pages at
[https://prcortes.github.io/my-apps/](https://prcortes.github.io/my-apps/).

Live base URL: `https://prcortes.github.io/my-apps/`

This repository holds only public bundle files and manifests. Do not commit
personal data such as names, balances, transactions, sheet URLs, or account
numbers.

## Layout

Each app lives under `public/<app>/`:

```text
public/
  .nojekyll
  index.html
  personal-budget/
    manifest.json
    ...bundle files...
  audioshelf/
    manifest.json
    ...bundle files...
```

`public/index.html` lists the current OTA manifest endpoints. GitHub Pages
deploys the `public/` directory on pushes to `main`.

## Manifest format

`public/<app>/manifest.json` describes one published bundle:

```json
{
  "app": "personal-budget",
  "version": "0.0.0",
  "minNativeVersionCode": 1,
  "publishedAt": "2026-12-20T00:00:00Z",
  "notes": "Placeholder manifest awaiting first bundle publish",
  "files": []
}
```

Each entry in `files` has:

- `path`: POSIX path relative to `public/<app>/`
- `sha256`: lowercase SHA-256 hex digest of the file bytes
- `size`: exact byte size

`files` is sorted by `path`. Placeholder manifests ship with an empty `files`
array until the first bundle is published.

## Building a manifest

Place the bundle files in `public/<app>/`, then run:

```bash
node scripts/build-manifest.mjs <app-name> <version> <minNativeVersionCode> <notes>
```

Example:

```bash
node scripts/build-manifest.mjs personal-budget 1.0.0 1 "Initial UI bundle"
```

The script scans `public/<app-name>/`, skips `manifest.json`, computes a
SHA-256 hash and byte size for every remaining file, and writes
`public/<app-name>/manifest.json`.

Run the unit tests with:

```bash
node --test scripts/build-manifest.test.mjs
```
