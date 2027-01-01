# Changelog

## 1.0.0 (17 December 2026)

First public release.

### Listening and identification
- Gap detection on the mic level, relative to the music, so it works with vinyl surface noise.
- Shazam fingerprint built on the device in WebAssembly. Only the fingerprint is sent, never audio.
- Retries at 13 s, 38 s and 75 s into a track, then the optional AudioTag fallback.
- Gapless track changes: re-checks just after the song should end, using its length and position.
- A tap on the record or dropping the tonearm identifies now. Lifting the arm pauses listening without closing the mic.
- Optional Spotify input: follows what your Spotify account plays, with exact position for lyrics. Needs Spotify Premium and a free developer app.

### Display
- 70s hi-fi layout: sleeve with cover art, spinning record with a printed label, tonearm, VU meter, tuning-dial clock.
- SIGNAL, SEARCH and LOCKED lamps.
- DISPLAY keys (NOTES, LYRICS, LOG), an INPUT selector (MIC / SPOTIFY) and a 33 / 45 speed switch.
- Second screen page for old devices, down to iOS 10.

### Extras
- Liner notes from Wikipedia (the album, the song and the artist), with MusicBrainz credits as a fallback, cached per album.
- Synced lyrics from LRCLIB, cached per track, with EARLIER / LATER timing nudges.
- The Listening Log: plays, hours, plays per day, top artists, albums and tracks.

### Hosting
- One Cloudflare Worker plus a SQLite Durable Object, both on the free plan and created on deploy.
- Deploy to Cloudflare button. No configuration needed.
- Rate limits on every outside service: Shazam 90/h, AudioTag 15/h and 60/day, liner notes 40/h and 300/day, lyrics 120/h.
