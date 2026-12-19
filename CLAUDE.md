# CLAUDE.md

Notes for Claude (and anyone else) working on this repo. The README is the user-facing guide; this file covers how the code fits together and the rules that aren't obvious from it.

## What this is

A self-hosted "Now Playing" display for a turntable. An old iPad listens through Safari, fingerprints the audio on-device (shazamio-core WASM), and shows the track as a 70s hi-fi record sleeve with a spinning record. One Cloudflare Worker relays to Shazam, logs plays, and serves liner notes and lyrics. Everything runs on Cloudflare's free plan.

## Layout

- `src/worker.js`: the Worker. Serves `public/` as static assets and handles `/api/*` (`run_worker_first`). Also defines the `NowPlayingStore` SQLite Durable Object (binding `NP_STORE`): plays, now-playing state, Spotify tokens, and the `notes` and `lyrics` caches. Tables are `CREATE TABLE IF NOT EXISTS`, so new tables need no migration.
- `lib/`: Worker-side modules. `shazam.js` (Shazam request), `audiotag.js` (optional fallback), `lyrics.js` (LRCLIB), `spotify.js` (Spotify source mode), `notes.js` (liner notes builder), `wiki.js` (Wikipedia matching and wikitext parsing).
- `public/index.html` + `public/js/listener.js`: the main listener page (ES module, Safari 14).
- `public/screen.html`: second-screen mirror. `public/stats.html`: Listening Log.
- `public/js/display.js`, `panes.js`, `notes.js`, `lyrics.js`, `stats.js`: **ES5 only**, because the second screen must run on iOS 10. No arrow functions, `let`/`const`, template strings, classes or modules in these files.
- `public/css/*.css`: no flex `gap`, CSS grid or `clamp()` (old Safari).
- `test/`: `node:test` unit tests with wikitext fixtures.
- `docs/screenshots/`: README images.

## API routes (all same-origin only, except `/api/config`)

`/api/recognize`, `/api/audiotag`, `/api/now`, `/api/state`, `/api/plays`, `/api/plays/delete`, `/api/notes`, `/api/lyrics`, `/api/spotify/{login,callback,now,unlink}`, `/api/config`. External calls are rate-limited per service in the Durable Object (see `LIMITS` in `src/worker.js`).

## Liner notes (Wikipedia first, since PR 18)

- `lib/wiki.js` looks up the **album, the song and the artist** on English Wikipedia (MediaWiki Action API, no key):
  1. One request for the likely titles, e.g. `Rumours (Fleetwood Mac album)`, `Rumours (album)`, `Rumours`. Redirects are followed; disambiguation pages and section redirects are skipped.
  2. A page only counts if its short description names the right kind (album / song / musician or band) **and** the artist (`fits`).
  3. Otherwise one full-text search with the same check.
  4. The chosen page's intro plus wikitext give the infobox (released, recorded, studio, label, producer, genre, length, writers, B-side, origin, years active, members) and the Personnel section.
- `cleanName` strips remaster / deluxe / live / feat. / edit / "- Single" suffixes before matching. Add new cases to `test/wiki.test.mjs`.
- MusicBrainz is used **only when Wikipedia has no album article** (`fromMusicBrainz` in `lib/notes.js`); if MusicBrainz links a Wikipedia article (directly or via Wikidata), that article fills the story.
- `/api/notes?artist=&album=&title=` returns the three parts. The Worker caches each part separately in the `notes` table with keys `a2|`, `s2|`, `r2|` (`NOTES_VERSION = 2`): 180 days found, 7 days not found, 1 hour partial (a lookup that errored). Limits: 60 lookups an hour, 600 a day.
- Bumping the notes format: raise `NOTES_VERSION` and the key prefixes, and the client cache key `np.notes.vN` in `public/js/notes.js`.
- The card shows "The album", "The song" and "The artist" sections and works with no album. Wikipedia text must keep its source link and CC BY-SA 4.0 credit.
- User-Agent is generic (`NowPlayingRecordDisplay/1.0`), plus the optional `NOTES_CONTACT` variable. Never put personal details in it.
- MusicBrainz often returns 503 to shared IPs, so partial notes are normal; they retry after an hour.

## Working rules

- **Cache-busters.** Every edited JS/CSS file must have its `?v=N` bumped in each HTML page that loads it (`index.html`, `screen.html`, `stats.html`). Always bump past what `main` has, since parallel branches edit the same lines.
- No emoji anywhere in the UI. Keep the 70s sleeve look (cream paper, brown/rust/orange/mustard, Fraunces / Michroma / Courier Prime, self-hosted fonts).
- Primary target is an iPad Air 2 on iPadOS 14 (Safari 14), 1024x768 landscape. Check layouts there first.
- Lifting the tonearm only pauses listening; the mic stream stays open so iOS doesn't re-prompt.
- No secrets, play logs, personal emails or real deploy URLs in the repo. Secrets (`AUDIOTAG_API_KEY`, Spotify keys) are set in the Cloudflare dashboard; `keep_vars` preserves them on deploy.
- Third-party code or data sources go in `THIRD_PARTY_NOTICES.md`.

## Testing

- Unit tests: `node --test 'test/*.test.mjs'` (Node 18+, no install needed).
- Local run: `npx wrangler dev` with `DEV_FAKE_SHAZAM=1` in `.dev.vars` (gitignored). That fakes Shazam, LRCLIB and Spotify; liner notes still call the real Wikipedia/MusicBrainz.
- Debug URL flags on the listener: `?debug=1`, `gapdb`, `gapsec`, `idlesec`, `recheck`, `nosleep=0`.
- Deploy: Cloudflare Workers Builds deploys `main` on push. The PR preview build check fails on every PR for this Worker, even static-only ones; ignore it.
