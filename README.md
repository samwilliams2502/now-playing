# Now Playing

**A 70s hi-fi "now playing" screen for your turntable.** Put an old iPad next to the record player. It listens through the mic, notices the gap between tracks, identifies each new track, and shows it full-screen: the sleeve, a record spinning at 33⅓ with the track printed on the label, the tonearm, a VU meter and a tuning-dial clock. Every play goes into a listening log with stats.

It's self-hosted: you deploy your own copy to Cloudflare's free plan in a couple of minutes. There's no shared server and no account.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/samwilliams2502/now-playing)

![The display while a record plays](docs/screenshots/playing.jpg)

| Liner notes | Synced lyrics |
|---|---|
| ![The NOTES card: label, catalogue number, producer, studio and personnel](docs/screenshots/notes.jpg) | ![The LYRICS card following the record line by line](docs/screenshots/lyrics.jpg) |
| **Standby, with the INPUT and SPEED switches** | **The Listening Log** |
| ![Standby: drop the needle, with the INPUT selector, SPEED switch and DISPLAY keys](docs/screenshots/standby.jpg) | ![The Listening Log with plays per day and top artists](docs/screenshots/log.jpg) |

*The band, album and lyrics in these screenshots are made up for the demo. Real cover art replaces the plain "High Fidelity" house sleeve when Shazam has it.*

> [!WARNING]
> **Unofficial API, personal use only.** Track recognition uses Shazam's private, undocumented API, reached with an open-source re-implementation of its fingerprint. Apple doesn't offer this publicly, using it is likely against Shazam's terms, and it can break or be blocked at any time without notice. This project is not affiliated with or endorsed by Apple or Shazam. Run your own copy for your own listening. Don't run it as a public service, don't resell it, and don't point other people's devices at your relay. You use it at your own risk.

## Features

- **Hands-free.** It spots the gap between tracks by the change in level (vinyl is never truly silent, so it's relative, not a fixed threshold), and identifies each track once, with retries at different points in the song.
- **Gapless too.** With no gap to hear (a mix, a live album, a streaming app), it uses the song's length to check again just after the track should end, so the next one still gets picked up.
- **On-device fingerprinting.** The iPad turns 12 s of audio into a Shazam fingerprint in WebAssembly. Only the fingerprint leaves the device, never the audio (unless you switch on the AudioTag fallback).
- **The display.** Sleeve with cover art, spinning record with a printed label, a tonearm you can lift and drop, a VU meter on the live mic level, SIGNAL / SEARCH / LOCKED lamps, a tuning-dial clock that marks every play today, and a DISPLAY key bank.
- **Listening Log.** Plays, hours on the platter, plays per day, and top artists, albums and tracks for 7 days, 30 days or all time. Delete a wrong entry with one tap.
- **Liner notes and lyrics.** **NOTES** shows the back of the sleeve: the album's, the song's and the artist's Wikipedia articles (story, release date, studio, label, producers, genre, personnel), with MusicBrainz credits as a fallback for albums Wikipedia doesn't cover. **LYRICS** shows the words from LRCLIB, synced line by line where available. Both are looked up once and cached.
- **Hands-on when you want.** Tap the record or drop the tonearm to identify now; lift the arm to pause. A 33/45 switch spins the record at the right speed and puts a 7" single on the platter. See [The controls](#the-controls).
- **Second screen.** Any other device can mirror what's playing, down to an iPad 4 on iOS 10.
- **Free to run.** One Cloudflare Worker and one SQLite Durable Object, both on the free plan and created automatically on deploy.
- **Optional AudioTag fallback** for tracks Shazam can't find.
- **Optional Spotify source.** Set INPUT to SPOTIFY and the display follows what your Spotify account is playing, exactly and instantly, with lyrics synced to Spotify's own position. No mic needed.

## Deploy

### One click

1. Press **Deploy to Cloudflare** above and sign in to Cloudflare (a free account is fine).
2. Pick a name for the Worker, connect GitHub or GitLab so Cloudflare can create your own copy of this repo, and press **Deploy**.
3. When it finishes, open `https://<worker-name>.<your-subdomain>.workers.dev`. That's your listener.

From then on, every push to your copy's main branch redeploys it.

### Manually

You need Node.js 18 or newer.

```sh
git clone https://github.com/samwilliams2502/now-playing.git
cd now-playing
npx wrangler login
npx wrangler deploy
```

Wrangler prints the URL. To change the Worker's name (and so the URL), edit `name` in `wrangler.jsonc` first.

There's nothing to configure. The API only accepts calls from pages on the same host it's served from, so it works on any `workers.dev` address or custom domain without edits.

### Check it

Open `https://<your-worker>/api/config`. You should see `"ok": true` and `"store": true`.

## Using it

| Page | What it's for |
|---|---|
| `/` | The listener and display. Needs a mic |
| `/screen.html` | Second screen. Shows what the listener hears, no mic |
| `/stats.html` | The Listening Log (also opens from the **LOG** key) |

### The listener (Safari 14 or newer)

Built and tested on an iPad Air 2. Any iPad or iPhone on iOS/iPadOS 14+, or a recent desktop browser, should work.

1. Settings → Display & Brightness → **Auto-Lock: Never**. Keep it on charge.
2. In Safari, open your URL → Share → **Add to Home Screen**. Launch it from that icon so it runs full screen.
3. Tap the screen to switch on and allow the microphone.
4. Optional: Settings → Accessibility → **Guided Access**, then triple-click Home in the app to lock the iPad to it.

iOS stops the mic when the app goes to the background or the screen locks. The power knob comes back; tap it to carry on. Older iOS asks for mic permission on every launch of a Home Screen web app, so launch once and leave it running. In Safari itself you can set aA → Website Settings → Microphone → Allow.

Point the iPad's mic at the speakers, not the turntable. A normal listening volume is plenty.

### Second screen (iOS 10 or newer)

Open `https://<your-worker>/screen.html` on the other device, add it to the Home Screen, open it and tap once. It checks for the current track every 6 s. Set Auto-Lock to Never. This page is plain ES5, so it runs on an iPad 4.

## The controls

| Control | Where | What it does |
|---|---|---|
| Tap anywhere (power knob) | Middle of the screen | Switches on and opens the mic. iOS asks for permission the first time |
| Tap the record | Turntable | Identify the track now. The SEARCH lamp blinks while it works |
| Drop the tonearm onto the record | Turntable | Resume listening and identify now |
| Lift the tonearm off the record | Turntable | Pause listening. The mic stays open, so iOS doesn't ask for permission again |
| **SPEED 33 / 45** | Under the tonearm | Spin rate and label. 45 shows a 7" single with a 45 adapter |
| **INPUT MIC / SPOTIFY** | Top right (listener only) | Where the track comes from. See [Spotify source](#optional-spotify-source) |
| **NOTES** | DISPLAY keys | Opens the card on the liner notes. Press again to close |
| **LYRICS** | DISPLAY keys | Opens the card on the lyrics. **EARLIER** / **LATER** shift the timing by ½ s if the lines run ahead or behind |
| **LOG** | DISPLAY keys | Opens the Listening Log |

The lamps: **SIGNAL** means it hears music, **SEARCH** means it's identifying, and **LOCKED** means the track on screen is confirmed. The dial is a clock: the red needle is the time, and a marker on the scale shows each play today.

## How it works

```
iPad (Safari)                          Your Cloudflare Worker                 Shazam
mic → gap detector → 12 s of audio
    → fingerprint (WASM, on device) ──► /api/recognize ── fingerprint only ──► match
                                        logs the play in a Durable Object
second screen / log page  ◄──────────── /api/now, /api/plays
```

- **Gap detection** (`public/js/detector.js`) compares the mic level to the recent music level. A drop of 11 dB for 1.1 s is a gap, music coming back is a new track, and 22 s of quiet is the end of the side. From standby it starts when the level jumps or starts moving like music, so a record that's already playing is caught too.
- **Identification** (`public/js/listener.js`). 13 s into a track it fingerprints the last 12 s. No match: it tries again 38 s and 75 s in, then AudioTag if you've switched it on, then shows "Unidentified pressing". A quiet passage that looks like a gap just causes an extra check: the Worker sees it's the same track and doesn't log it twice.
- **Gapless changes.** Shazam says how far into the song the clip was, and Shazam or LRCLIB give its length, so the listener knows when the song should end. It checks 13 s after that, confirms 15 s later, then every 90 s while it's still the same song. Without a known length it re-checks every 4 minutes.
- **The Worker** (`src/worker.js`) serves `public/` and a small API. It sends fingerprints to Shazam, logs plays from Shazam's own answer (so nothing can write made-up tracks into the log), keeps "now playing" for the second screen, and caps Shazam at 90 calls an hour. The log is also mirrored in the listener's local storage as a backup.

## Tuning

Add these to the listener's URL, e.g. `/?debug=1&gapdb=9`. `lrcoffset` also works on `/screen.html`.

| Option | Default | What it does |
|---|---|---|
| `debug=1` | off | Shows live levels, detector state, plan and log in a corner. `wobble` is how much the level moves; music is above 2.2. Use it to tune |
| `gapdb` | 11 | How far (dB) below the music a gap has to drop. Lower it if gaps are missed, raise it if quiet passages count as gaps |
| `gapsec` | 1.1 | How long (s) a gap has to last |
| `idlesec` | 22 | Quiet this long (s) means the side is over and it goes to standby |
| `recheck` | 240 | Seconds between re-checks of a track whose length isn't known |
| `lrcoffset` | 0 | Shifts all synced lyrics by this many seconds (e.g. `-1.5` if your deck always runs late) |
| `nosleep=0` | on | Turns off the hidden looping video that helps keep the screen awake |

## Optional: AudioTag fallback

Used only after Shazam has missed three times on a track. Unlike Shazam it needs real audio, so each try sends a 20 s clip (8 kHz mono) to AudioTag. Their free tier covers a few hours of audio a month. The Worker caps it at 15 tries an hour and 60 a day.

1. Sign up at [audiotag.info](https://audiotag.info) and copy your API key from the **API keys** tab at user.audiotag.info.
2. Add it as a Worker secret named `AUDIOTAG_API_KEY`, either in the Cloudflare dashboard (Workers & Pages → your Worker → **Settings** → **Variables and Secrets** → **Add**, type **Secret**) or with:
   ```sh
   npx wrangler secret put AUDIOTAG_API_KEY
   ```
3. `https://<your-worker>/api/config` should now say `"audiotag": true`.

Secrets survive redeploys. Delete the secret to switch it off.

## Optional: Spotify source

The INPUT selector at the top right of the listener picks where the track comes from: **MIC** (listen and fingerprint, the default) or **SPOTIFY** (ask Spotify what your account is playing). In Spotify mode the mic isn't used, the track and position are exact, and plays are logged and shown on the second screen just like heard ones.

You need **Spotify Premium**: since February 2026 Spotify only lets Premium accounts own a development-mode app (up to 5 users, which is plenty for one household). It's free otherwise.

1. Go to [developer.spotify.com/dashboard](https://developer.spotify.com/dashboard), log in, and **Create app**. Any name and description. **Redirect URI**: `https://<your-worker>/api/spotify/callback` (your Worker's exact address, https). Tick **Web API**, accept the terms, **Save**.
2. Open the app's **Settings** and copy the **Client ID**. You don't need the client secret: login uses PKCE.
3. Under **User Management**, add the name and email of the Spotify account you'll listen on (the owner's own account usually works without this, but adding it does no harm).
4. Add the Client ID to the Worker as a secret named `SPOTIFY_CLIENT_ID`: Cloudflare dashboard → Workers & Pages → your Worker → **Settings** → **Variables and Secrets** → **Add**, type **Secret**. Or:
   ```
   npx wrangler secret put SPOTIFY_CLIENT_ID
   ```
5. `https://<your-worker>/api/config` should now say `"spotify": true`.
6. On the listener, tap **SPOTIFY**. The first time, it opens Spotify's login page; agree, and you're sent back. If the listener runs as a Home Screen app, the login may finish in Safari instead: that's fine, the login is kept by the Worker, so go back to the app and tap SPOTIFY again.

How it behaves:

- It asks Spotify every 8 s while a song plays (to catch skips) and again just after the song should end, every 10 s while paused, every 20 s when nothing's on. Calls from several screens within 2 s share one Spotify request.
- Pausing Spotify puts the deck in standby; resuming the same song carries on the same log entry. Starting a song again from the top logs a new play.
- Lifting the tonearm stops asking Spotify until you put it back.
- Spotify ends a login 6 months after you first linked it. When that happens, tapping SPOTIFY just takes you through the login again.
- To unlink, send a `POST` to `/api/spotify/unlink` from the listener page, or remove the app's access at [spotify.com/account/apps](https://www.spotify.com/account/apps/).

Plays logged from Spotify use Spotify's track IDs, so the same song heard through the mic and played on Spotify count as two different tracks in the stats.

## Liner notes

Works out of the box, no key needed. The Worker looks up the album, the song and the artist on English Wikipedia the first time each is played (it tries the likely article titles, skips disambiguation pages, checks the article's description names the artist, then falls back to a search). Only if Wikipedia has no article for the album does it ask MusicBrainz for credits. Each result is cached for 180 days (7 days if nothing was found), and lookups are capped at 60 an hour and 600 a day. Wikipedia text is shown with its source and licence (CC BY-SA 4.0).

Both services ask clients to identify themselves. The Worker sends a generic `User-Agent`. To add a contact, set a Worker variable `NOTES_CONTACT` to a URL or address (e.g. your fork's GitHub URL). Use something you're happy to share with those services.

## Lyrics

Also works with no key. The Worker asks [LRCLIB](https://lrclib.net), a free, community-run lyrics database, once per track and caches the answer for 30 days (1 day if nothing was found), capped at 120 lookups an hour. Synced lyrics follow the record line by line; otherwise the plain text is shown.

Lyrics are copyrighted by their writers and publishers. This project doesn't include or host any lyrics. It shows what LRCLIB returns, on your own screen, for your own listening.

## Privacy and limits

- Your play log lives in your own Cloudflare account. Nothing is sent anywhere except fingerprints to Shazam, artist, album and track names to MusicBrainz and Wikipedia for liner notes and to LRCLIB for lyrics, and, if you switch them on, clips to AudioTag and "what's playing" requests to Spotify (the Spotify login token stays in your Durable Object).
- **There's no login.** The API refuses calls from other websites, but that's a browser check, not a password: anyone who knows your URL can open your Listening Log and could send requests to your Worker with a script. Don't post your URL publicly. The Shazam and AudioTag caps above limit how much anyone could use it.
- The free Workers plan allows 100,000 requests a day. A second screen polling every 6 s uses about 14,400, so you're well inside it.

## Local development

```sh
echo 'DEV_FAKE_SHAZAM=1' > .dev.vars   # answers with canned tracks, never calls Shazam
npx wrangler dev
```

Add `SPOTIFY_CLIENT_ID=anything` too and the SPOTIFY source uses a pretend Spotify (two 40 s songs) and a pretend login.

`.dev.vars` is git-ignored. Never set `DEV_FAKE_SHAZAM` on a deployed Worker. In Chromium, `--use-fake-device-for-media-stream --use-file-for-fake-audio-capture=side-a.wav` plays a test record into the fake mic.

Browser support is deliberately old: `listener.js` must run on Safari 14 (no top-level `await`, no class fields, no `??=`), and `display.js`, `stats.js` and `screen.html` must stay ES5 for iOS 10. The CSS avoids flex `gap`, grid and `clamp()` for the same reason.

If you update shazamio-core, run the new `.wasm` through `wasm-opt --signext-lowering` (binaryen) or it won't load on Safari 14.0.

## Changes

See [CHANGELOG.md](CHANGELOG.md).

## Credits and licence

MIT, see [LICENSE](LICENSE). Fingerprinting by [shazamio-core](https://github.com/shazamio/shazamio-core) (MIT). Fonts: Fraunces, Michroma and Courier Prime (SIL OFL 1.1). Details in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Shazam is a trademark of Apple Inc. This project isn't affiliated with or endorsed by Apple.
