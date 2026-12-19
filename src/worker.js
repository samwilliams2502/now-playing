// Cloudflare Worker: serves public/ as static files and a small, locked-down API.
//
//   POST /api/recognize   a Shazam fingerprint -> Shazam's one fixed URL (never audio, never a URL)
//   POST /api/audiotag    optional fallback: a short WAV clip -> AudioTag (only if the secret is set)
//   POST /api/state       the listener says idle / identifying / unknown
//   GET  /api/now         what's playing (the iPad 4 second screen polls this)
//   GET  /api/plays       the play log, for the stats page
//   POST /api/plays/delete  remove a wrong entry from the log
//   GET  /api/notes       liner notes: Wikipedia album/song/artist articles (MusicBrainz fallback), cached
//   GET  /api/lyrics      ?artist=&title=&album= -> LRCLIB lyrics (synced, plain or instrumental), cached
//   GET  /api/config      which optional features are switched on
//   GET  /api/spotify/login     start the Spotify login (PKCE) -> accounts.spotify.com
//   GET  /api/spotify/callback  Spotify sends the browser back here with a one-time code
//   GET  /api/spotify/now       what Spotify is playing, logged like a Shazam match
//   POST /api/spotify/unlink    forget the Spotify login
//
// Every /api call must come from a page on this same site (Origin or Referer).
// The play log and "now playing" live in one SQLite-backed Durable Object, which is
// on Cloudflare's free plan and needs no dashboard setup: wrangler creates it on deploy.
// Matches are logged by the Worker itself from Shazam's answer, so the log can't be
// filled with made-up tracks, and the Durable Object rate-limits calls to Shazam.

import { DurableObject } from "cloudflare:workers";
import { validate, askShazam, summarise } from "../lib/shazam.js";
import { askAudioTag, checkWav } from "../lib/audiotag.js";
import { buildAlbum, buildPart, albumKey, songKey, artistKey, NOTES_VERSION } from "../lib/notes.js";
import { checkQuery, findLyrics } from "../lib/lyrics.js";
import * as spotify from "../lib/spotify.js";

const MAX_SIG_BODY = 70 * 1024;
const MAX_WAV_BODY = 440 * 1024;
const STATES = ["idle", "identifying", "unknown"];

const LIMITS = {
  shazam: { perHour: 90 },
  audiotag: { perHour: 15, perDay: 60 },
  notes: { perHour: 60, perDay: 600 },
  lyrics: { perHour: 120 },
};

// Liner notes: found -> keep for 180 days; nothing found -> try again after 7 days;
// a lookup that errored part-way -> try again after an hour.
// The album, the song and the artist are cached separately ("a2|", "s2|", "r2|" rows), so a
// new song from an album that's already been looked up only costs the song's own lookup.
const NOTES_TTL = { found: 180 * 86400000, none: 7 * 86400000, partial: 3600000 };

function fresh(row) {
  if (!row || !row.data || row.data.v !== NOTES_VERSION) return false;
  const d = row.data;
  const ttl = d.partial ? NOTES_TTL.partial : d.found ? NOTES_TTL.found : NOTES_TTL.none;
  return Date.now() - row.t < ttl;
}

async function handleNotes(url, env, db) {
  const q = (k) => (url.searchParams.get(k) || "").trim().slice(0, 200);
  const artist = q("artist"), album = q("album"), title = q("title");
  if (!artist || (!album && !title)) return json({ error: "artist and album or title required" }, 400);
  const parts = [
    { name: "album", key: "a2|" + albumKey(artist, album), want: !!album, build: () => buildAlbum({ artist, album }, env) },
    { name: "song", key: "s2|" + songKey(artist, title), want: !!title, build: () => buildPart("song", title, artist, env) },
    { name: "artist", key: "r2|" + artistKey(artist), want: true, build: () => buildPart("artist", artist, artist, env) },
  ].filter((p) => p.want);
  let stale = false, fromCache = true;
  for (const p of parts) p.row = await db.getNotes(p.key);
  const todo = parts.filter((p) => !fresh(p.row));
  if (todo.length) {
    const gate = await db.allow("notes");
    if (!gate.ok) {
      if (!parts.some((p) => p.row)) return json({ error: "rate limited", retryAfter: gate.retryAfter }, 429);
      stale = true;
    } else {
      fromCache = false;
      const built = await Promise.all(todo.map((p) => p.build()));
      for (let i = 0; i < todo.length; i++) {
        const p = todo[i], d = built[i];
        // Don't let a failed refresh replace good notes.
        if (d.partial && p.row && p.row.data && p.row.data.found && !d.found) { stale = true; continue; }
        await db.putNotes(p.key, d);
        p.row = { t: Date.now(), data: d };
      }
    }
  }
  const get = (name) => {
    const p = parts.find((x) => x.name === name);
    return p && p.row && p.row.data && p.row.data.v === NOTES_VERSION ? p.row.data : null;
  };
  const a = get("album"), s = get("song"), r = get("artist");
  const notes = a ? { ...a } : { v: NOTES_VERSION, found: false, artist, album: "", genres: [], producers: [], engineers: [], studios: [], personnel: [], wiki: null, mb: null };
  notes.song = s && s.page ? s.page : null;
  notes.artistInfo = r && r.page ? r.page : null;
  notes.found = !!(notes.found || notes.song || notes.artistInfo);
  notes.partial = parts.some((p) => !p.row || (p.row.data && p.row.data.partial));
  return json({ key: parts.map((p) => p.key).join(" "), cached: fromCache, stale, notes });
}

function json(obj, status = 200, extra = {}) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...extra },
  });
}

function sameOrigin(request) {
  const self = new URL(request.url).origin;
  const origin = request.headers.get("Origin");
  if (origin && origin !== "null") return origin === self;
  const referer = request.headers.get("Referer");
  return !!referer && (referer === self || referer.startsWith(self + "/"));
}

async function readLimited(request, max) {
  const len = Number(request.headers.get("Content-Length") || 0);
  if (len > max) return null;
  const buf = await request.arrayBuffer();
  return buf.byteLength > max ? null : buf;
}

function store(env) {
  if (!env.NP_STORE) return null;
  return env.NP_STORE.get(env.NP_STORE.idFromName("main"));
}

const CONTEXTS = ["new", "check", "manual"];

async function handleRecognize(request, env) {
  const buf = await readLimited(request, MAX_SIG_BODY);
  if (!buf) return json({ error: "body too large" }, 413);
  let body;
  try {
    body = JSON.parse(new TextDecoder().decode(buf));
  } catch {
    return json({ error: "body must be JSON" }, 400);
  }
  const problem = validate(body);
  if (problem) return json({ error: problem }, 400);
  const context = CONTEXTS.includes(body.context) ? body.context : "manual";

  const db = store(env);
  if (db) {
    const gate = await db.allow("shazam");
    if (!gate.ok) return json({ error: "rate limited", retryAfter: gate.retryAfter }, 429);
  }

  const colo = (request.cf && request.cf.colo) || null;
  let status, data, ms;
  try {
    const fetchImpl = env.DEV_FAKE_SHAZAM === "1" ? fakeShazam : fetch; // local testing only (.dev.vars)
    ({ status, data, ms } = await askShazam({ uri: body.uri, samplems: body.samplems }, fetchImpl));
  } catch (err) {
    return json({ relay: { colo }, error: String(err) }, 502);
  }
  const match = summarise(data);
  // When the identified sample started, on the server's clock: the request arrives about a
  // second after the clip ended. With match.offset, a second screen can follow synced lyrics.
  if (match) match.syncAt = Date.now() - Math.round(Number(body.samplems) || 12000) - 1000;
  let log = null;
  if (match && db) {
    try {
      log = await db.recordMatch(match, context, "shazam");
    } catch (err) {
      log = { error: String(err) };
    }
  }
  const out = { relay: { colo, shazamStatus: status, shazamMs: ms }, match, log };
  if (new URL(request.url).searchParams.get("raw") === "1") out.raw = data;
  return json(out);
}

async function handleAudioTag(request, env) {
  if (!env.AUDIOTAG_API_KEY) return json({ error: "audiotag not configured" }, 501);
  const buf = await readLimited(request, MAX_WAV_BODY);
  if (!buf) return json({ error: "clip too large" }, 413);
  const problem = checkWav(buf);
  if (problem) return json({ error: problem }, 400);
  const db = store(env);
  if (db) {
    const gate = await db.allow("audiotag");
    if (!gate.ok) return json({ error: "rate limited", retryAfter: gate.retryAfter }, 429);
  }
  const context = new URL(request.url).searchParams.get("context");
  const res = await askAudioTag(buf, env.AUDIOTAG_API_KEY);
  if (res.error) return json({ error: res.error }, 502);
  let log = null;
  if (res.match && db) log = await db.recordMatch(res.match, CONTEXTS.includes(context) ? context : "new", "audiotag");
  return json({ match: res.match, log });
}

// Lyrics: LRCLIB's answer is kept in the Durable Object (30 days for a hit, 1 day for a
// miss), so each track is only looked up once. (The edge Cache API does nothing on
// workers.dev, so it can't be used here.)
async function handleLyrics(request, env) {
  const url = new URL(request.url);
  const q = checkQuery(url.searchParams);
  if (q.error) return json({ error: q.error }, 400);
  const key = [q.artist, q.title, q.album].join("\u0001").toLowerCase();
  const db = store(env);
  if (db) {
    const hit = await db.lyricsGet(key);
    if (hit) return json(hit, 200, { "X-Lyrics-Cache": "hit" });
    const gate = await db.allow("lyrics");
    if (!gate.ok) return json({ error: "rate limited", retryAfter: gate.retryAfter }, 429);
  }
  let out;
  try {
    out = await findLyrics(q, env.DEV_FAKE_SHAZAM === "1" ? fakeLrclib : fetch);
  } catch (err) {
    return json({ error: String(err) }, 502);
  }
  if (db) await db.lyricsPut(key, out);
  return json(out);
}

// Local testing only: pretend LRCLIB, so `wrangler dev` works offline.
async function fakeLrclib(url) {
  const u = new URL(url);
  const title = u.searchParams.get("track_name") || "";
  if (/teardrop/i.test(title)) {
    return new Response(JSON.stringify({ id: 1, trackName: "Teardrop", artistName: "Massive Attack", duration: 330, instrumental: false,
      plainLyrics: "Placeholder line one\nPlaceholder line two",
      syncedLyrics: Array.from({ length: 40 }, (_, i) => "[" + String(Math.floor((20 + i * 7) / 60)).padStart(2, "0") + ":" + String((20 + i * 7) % 60).padStart(2, "0") + ".00] Test lyric line " + (i + 1)).join("\n") }), { status: 200 });
  }
  if (/dreams/i.test(title)) {
    return new Response(JSON.stringify({ id: 2, trackName: "Dreams", artistName: "Fleetwood Mac", duration: 257, instrumental: false,
      plainLyrics: Array.from({ length: 30 }, (_, i) => "Plain test line " + (i + 1) + (i % 5 === 4 ? "\n" : "")).join("\n"), syncedLyrics: null }), { status: 200 });
  }
  if (u.pathname.endsWith("/search")) return new Response("[]", { status: 200 });
  return new Response(JSON.stringify({ name: "TrackNotFound", statusCode: 404 }), { status: 404 });
}

// Local testing only: pretend Spotify. Each fake song lasts 40 s, so track changes are quick to see.
async function fakeSpotify(url) {
  const u = String(url);
  if (u.includes("/api/token")) return new Response(JSON.stringify({ access_token: "fake", refresh_token: "fake-r", expires_in: 3600 }), { status: 200 });
  const songs = [["Teardrop", "Massive Attack", "Mezzanine", "1998-04-20"], ["Dreams", "Fleetwood Mac", "Rumours", "1977-02-04"]];
  const n = Math.floor(Date.now() / 40000);
  const f = songs[n % songs.length];
  return new Response(JSON.stringify({
    is_playing: true, progress_ms: Date.now() % 40000, currently_playing_type: "track",
    item: { type: "track", id: "fake" + (n % songs.length), name: f[0], duration_ms: 40000, artists: [{ name: f[1] }],
      album: { name: f[2], release_date: f[3], images: [] }, external_urls: { spotify: "https://open.spotify.com/" } },
  }), { status: 200 });
}

// Local testing only: `wrangler dev` with DEV_FAKE_SHAZAM=1 in .dev.vars. Never set in production.
let fakeN = 0;
const FAKE = [
  ["Teardrop", "Massive Attack", "Mezzanine", "1998", "Circa / Virgin", "Electronic", null],
  ["Dreams", "Fleetwood Mac", "Rumours", "1977", "Warner Bros.", "Rock", null],
  ["Superstition", "Stevie Wonder", "Talking Book", "1972", "Tamla", "R&B/Soul", null],
];
async function fakeShazam() {
  const f = FAKE[fakeN++ % FAKE.length];
  const body = {
    matches: [{ offset: 31.2 }],
    track: {
      key: String(1000 + FAKE.indexOf(f)), title: f[0], subtitle: f[1],
      images: f[6] ? { coverarthq: f[6] } : {},
      genres: { primary: f[5] },
      sections: [{ metadata: [{ title: "Album", text: f[2] }, { title: "Released", text: f[3] }, { title: "Label", text: f[4] }] }],
    },
  };
  return new Response(JSON.stringify(body), { status: 200 });
}

// ---------- Spotify login (Authorization Code + PKCE, no client secret) ----------
async function spotifyLogin(request, env, db) {
  const state = spotify.randomToken(24);
  const verifier = spotify.randomToken(48);
  await db.spotifyPending(state, verifier);
  if (env.DEV_FAKE_SHAZAM === "1") {
    // Local testing: skip Spotify's page and come straight back with a pretend code.
    return new Response(null, { status: 302, headers: { Location: "/api/spotify/callback?code=fake&state=" + state } });
  }
  const to = spotify.authorizeUrl({
    clientId: env.SPOTIFY_CLIENT_ID,
    redirect: spotify.redirectUri(request.url),
    state,
    challenge: await spotify.challengeFor(verifier),
  });
  return new Response(null, { status: 302, headers: { Location: to, "Cache-Control": "no-store" } });
}

async function spotifyCallback(request, env, db) {
  const url = new URL(request.url);
  const back = (result) => new Response(null, { status: 302, headers: { Location: "/?spotify=" + result, "Cache-Control": "no-store" } });
  if (!env.SPOTIFY_CLIENT_ID || !db) return back("off");
  const state = url.searchParams.get("state") || "";
  const code = url.searchParams.get("code") || "";
  const verifier = state ? await db.spotifyTakePending(state) : null;
  if (!verifier) return back("expired"); // unknown, used or stale state: not our login
  if (!code) return back(url.searchParams.get("error") === "access_denied" ? "denied" : "error");
  try {
    const tok = await spotify.exchangeCode({ clientId: env.SPOTIFY_CLIENT_ID, code, redirect: spotify.redirectUri(request.url), verifier },
      env.DEV_FAKE_SHAZAM === "1" ? fakeSpotify : fetch);
    await db.spotifySaveToken(tok);
  } catch (err) {
    return back("error");
  }
  return back("linked");
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (!path.startsWith("/api/")) return env.ASSETS.fetch(request);
    const db = store(env);
    const m = request.method;
    // Health check, safe to open straight in a browser.
    if (path === "/api/config" && m === "GET") {
      return json({ ok: true, audiotag: !!env.AUDIOTAG_API_KEY, spotify: !!(env.SPOTIFY_CLIENT_ID && db), store: !!db, colo: (request.cf && request.cf.colo) || null });
    }
    // Spotify sends the browser back here from accounts.spotify.com, so this one can't
    // have our own Origin/Referer. It's guarded by the one-time state value instead.
    if (path === "/api/spotify/callback" && m === "GET") return await spotifyCallback(request, env, db);
    if (!sameOrigin(request)) return json({ error: "forbidden origin" }, 403);

    try {
      if (path === "/api/recognize") {
        if (m === "POST") return await handleRecognize(request, env);
        if (m === "GET") return json({ ok: true, colo: (request.cf && request.cf.colo) || null });
      }
      if (path === "/api/audiotag" && m === "POST") return await handleAudioTag(request, env);
      if (path === "/api/lyrics" && m === "GET") return await handleLyrics(request, env);
      if (!db) return json({ error: "store not configured" }, 501);
      if (path === "/api/now" && m === "GET") return json(await db.getNow());
      if (path === "/api/notes" && m === "GET") return await handleNotes(url, env, db);
      if (path === "/api/state" && m === "POST") {
        const buf = await readLimited(request, 1024);
        let body = null;
        try {
          body = JSON.parse(new TextDecoder().decode(buf));
        } catch {}
        if (!body || !STATES.includes(body.state)) return json({ error: "bad state" }, 400);
        return json(await db.setState(body.state));
      }
      if (path.startsWith("/api/spotify/")) {
        if (!env.SPOTIFY_CLIENT_ID) return json({ error: "spotify not configured" }, 501);
        if (path === "/api/spotify/login" && m === "GET") return await spotifyLogin(request, env, db);
        if (path === "/api/spotify/now" && m === "GET") return json(await db.spotifyNow(env.SPOTIFY_CLIENT_ID));
        if (path === "/api/spotify/unlink" && m === "POST") return json(await db.spotifyUnlink());
      }
      if (path === "/api/plays" && m === "GET") {
        const limit = Math.min(5000, Math.max(1, parseInt(url.searchParams.get("limit") || "3000", 10) || 3000));
        return json({ plays: await db.getPlays(limit) });
      }
      if (path === "/api/plays/delete" && m === "POST") {
        const buf = await readLimited(request, 256);
        let id = 0;
        try {
          id = JSON.parse(new TextDecoder().decode(buf)).id;
        } catch {}
        if (!Number.isInteger(id) || id < 1) return json({ error: "bad id" }, 400);
        return json(await db.deletePlay(id));
      }
    } catch (err) {
      return json({ error: String(err) }, 500);
    }
    return json({ error: "not found" }, 404);
  },
};

// ---------------------------------------------------------------------------
// One instance ("main") holds the play log, the current state and rate limits.

const MAX_PLAY_SEC = 30 * 60;
const SAME_TRACK_WINDOW_MS = 20 * 60 * 1000;

export class NowPlayingStore extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS plays (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      t INTEGER NOT NULL, key TEXT, title TEXT, artist TEXT, album TEXT,
      released TEXT, label TEXT, genre TEXT, art TEXT, src TEXT, sec INTEGER
    )`);
    this.sql.exec("CREATE INDEX IF NOT EXISTS plays_t ON plays(t)");
    // Liner notes cache, one row per album (see lib/notes.js). No migration needed.
    this.sql.exec("CREATE TABLE IF NOT EXISTS notes (k TEXT PRIMARY KEY, t INTEGER NOT NULL, data TEXT NOT NULL)");
    // Lyrics cache, one row per track (see handleLyrics). No migration needed.
    this.sql.exec("CREATE TABLE IF NOT EXISTS lyrics (k TEXT PRIMARY KEY, t INTEGER NOT NULL, found INTEGER, body TEXT)");
  }

  async getNotes(k) {
    const rows = this.sql.exec("SELECT t, data FROM notes WHERE k = ?", k).toArray();
    if (!rows.length) return null;
    try {
      return { t: rows[0].t, data: JSON.parse(rows[0].data) };
    } catch {
      return null;
    }
  }

  async putNotes(k, data) {
    this.sql.exec("INSERT OR REPLACE INTO notes (k, t, data) VALUES (?, ?, ?)", k, Date.now(), JSON.stringify(data));
    return { ok: true };
  }

  async lyricsGet(k) {
    const row = this.sql.exec("SELECT t, found, body FROM lyrics WHERE k = ?", k).toArray()[0];
    if (!row) return null;
    const ttl = row.found ? 30 * 86400000 : 86400000;
    if (Date.now() - row.t > ttl) return null;
    try { return JSON.parse(row.body); } catch { return null; }
  }

  async lyricsPut(k, value) {
    this.sql.exec("INSERT OR REPLACE INTO lyrics (k, t, found, body) VALUES (?, ?, ?, ?)", k, Date.now(), value.found ? 1 : 0, JSON.stringify(value));
    // Keep the table small: drop entries untouched for 60 days.
    this.sql.exec("DELETE FROM lyrics WHERE t < ?", Date.now() - 60 * 86400000);
  }

  async allow(kind) {
    const lim = LIMITS[kind];
    const now = Date.now();
    const key = "hits:" + kind;
    const hits = ((await this.ctx.storage.get(key)) || []).filter((t) => now - t < 86400000);
    const lastHour = hits.filter((t) => now - t < 3600000);
    if (lastHour.length >= lim.perHour) return { ok: false, retryAfter: Math.ceil((lastHour[0] + 3600000 - now) / 1000) };
    if (lim.perDay && hits.length >= lim.perDay) return { ok: false, retryAfter: Math.ceil((hits[0] + 86400000 - now) / 1000) };
    hits.push(now);
    await this.ctx.storage.put(key, lim.perDay ? hits : lastHour.concat([now]));
    return { ok: true };
  }

  async _now() {
    return (await this.ctx.storage.get("now")) || { state: "idle", track: null, since: null, endedAt: null };
  }

  _close(now, at) {
    if (!now.track || !now.track.playId || now.closed) return;
    const sec = Math.max(0, Math.min(MAX_PLAY_SEC, Math.round((at - now.since) / 1000)));
    this.sql.exec("UPDATE plays SET sec = ? WHERE id = ?", sec, now.track.playId);
    now.closed = true;
  }

  // startAt: when the track really started, if the source knows (Spotify does).
  async recordMatch(match, context, src, startAt) {
    const now = await this._now();
    const t = Date.now();
    const resumed = now.paused && now.track && now.track.key === match.key && t - (now.updated || 0) < 6 * 3600000;
    const sameAsCurrent = resumed ||
      (now.track && now.track.key === match.key && now.state !== "idle" && t - now.since < SAME_TRACK_WINDOW_MS);
    now.paused = false;
    if (sameAsCurrent) {
      // A quiet passage looked like a gap, or a periodic check: same record, carry on.
      now.state = "playing";
      if (now.track && match.offset != null) { now.track.offset = match.offset; now.track.syncAt = match.syncAt; }
      now.endedAt = null;
      now.closed = false;
      now.updated = t;
      await this.ctx.storage.put("now", now);
      return { logged: false, playId: now.track.playId, since: now.since };
    }
    // A different track: close the previous one at the gap (or now), then log this one.
    this._close(now, now.endedAt || t);
    // A periodic check notices a track change late, so back-date its start a little.
    const start = startAt || (context === "check" ? t - 20000 : t - 14000);
    const row = this.sql
      .exec(
        `INSERT INTO plays (t, key, title, artist, album, released, label, genre, art, src)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
        start, match.key, match.title, match.artist, match.album, match.released,
        match.label, match.genre, match.coverArtLarge || match.coverArt, src
      )
      .one();
    const next = { state: "playing", track: { ...match, playId: row.id, src }, since: start, endedAt: null, updated: t };
    await this.ctx.storage.put("now", next);
    return { logged: true, playId: row.id, since: start };
  }

  async setState(state) {
    const now = await this._now();
    const t = Date.now();
    if (state === "identifying") {
      // Possibly a new track. Remember when the last one stopped, in case it was.
      if (now.state === "playing") now.endedAt = t;
    } else if (state === "idle") {
      this._close(now, now.endedAt || t);
    }
    now.state = state;
    now.updated = t;
    await this.ctx.storage.put("now", now);
    return { ok: true };
  }

  async getNow() {
    const now = await this._now();
    return { state: now.state, track: now.track, since: now.since, updated: now.updated || null, serverTime: Date.now() };
  }

  // ---------- Spotify ----------
  async spotifyPending(state, verifier) {
    // Only the latest login attempt counts; it's good for 10 minutes.
    await this.ctx.storage.put("spotify:pending", { state, verifier, t: Date.now() });
    return { ok: true };
  }

  async spotifyTakePending(state) {
    const p = await this.ctx.storage.get("spotify:pending");
    if (!p || p.state !== state || Date.now() - p.t > 600000) return null;
    await this.ctx.storage.delete("spotify:pending");
    return p.verifier;
  }

  async spotifySaveToken(tok) {
    await this.ctx.storage.put("spotify:auth", tok);
    this.spLast = null;
    return { ok: true };
  }

  async spotifyUnlink() {
    await this.ctx.storage.delete("spotify:auth");
    this.spLast = null;
    return { ok: true, linked: false };
  }

  _spFetch() {
    return this.env.DEV_FAKE_SHAZAM === "1" ? fakeSpotify : fetch;
  }

  async _spotifyAccess(clientId) {
    const auth = await this.ctx.storage.get("spotify:auth");
    if (!auth || !auth.refresh) return null;
    if (auth.access && Date.now() < auth.expiresAt) return auth.access;
    // One refresh at a time, even if two screens ask at once.
    if (!this.spRefreshing) {
      this.spRefreshing = spotify.refreshToken({ clientId, refresh: auth.refresh }, this._spFetch())
        .then(async (tok) => { await this.ctx.storage.put("spotify:auth", tok); return tok.access; })
        .catch(async (err) => {
          // invalid_grant: the login was revoked or hit Spotify's 6-month limit. Log in again.
          if (err.code === "invalid_grant" || err.code === "invalid_client") await this.ctx.storage.delete("spotify:auth");
          throw err;
        })
        .finally(() => { this.spRefreshing = null; });
    }
    return this.spRefreshing;
  }

  // What Spotify is playing. Answers within 2 s of each other share one Spotify call.
  async spotifyNow(clientId) {
    const t = Date.now();
    if (this.spLast && t - this.spLast.t < 2000) return this.spLast.out;
    const out = await this._spotifyNow(clientId);
    this.spLast = { t, out };
    return out;
  }

  async _spotifyNow(clientId) {
    let access;
    try {
      access = await this._spotifyAccess(clientId);
    } catch (err) {
      const linked = !!(await this.ctx.storage.get("spotify:auth"));
      return { linked, error: String(err.message || err) };
    }
    if (!access) return { linked: false };
    let r = await spotify.currentlyPlaying(access, this._spFetch());
    if (r.status === 401) {
      // Token went stale early: refresh once and retry.
      const auth = await this.ctx.storage.get("spotify:auth");
      if (auth) { auth.expiresAt = 0; await this.ctx.storage.put("spotify:auth", auth); }
      try { r = await spotify.currentlyPlaying(await this._spotifyAccess(clientId), this._spFetch()); } catch (err) { return { linked: true, error: String(err.message || err) }; }
    }
    if (r.status === 429) return { linked: true, error: "rate limited", retryAfter: r.retryAfter || 30 };
    if (r.status === 403) return { linked: true, error: "spotify refused (403): the app owner needs Premium, and your account must be on the app's user list" };
    if (r.status !== 200 && r.status !== 204) return { linked: true, error: "spotify HTTP " + r.status };

    const t = Date.now();
    const match = r.status === 200 ? spotify.toMatch(r.data) : null;
    const playing = !!(match && r.data.is_playing);
    if (!playing) {
      await this._spotifyPause(t);
      return { linked: true, playing: false, match, serverTime: t };
    }
    // progress_ms is the position right now (to within the call's latency): exact lyric sync.
    match.syncAt = t;
    const progress = r.data.progress_ms || 0;
    const now = await this._now();
    // The same song started again from the top (repeat): that's a new play.
    const restarted = now.track && now.track.key === match.key && now.spProgress > 30000 && progress < 15000 && !now.paused;
    if (restarted) { this._close(now, t - progress); now.track = null; await this.ctx.storage.put("now", now); }
    const log = await this.recordMatch(match, "new", "spotify", t - progress);
    const after = await this._now();
    after.spProgress = progress;
    await this.ctx.storage.put("now", after);
    return { linked: true, playing: true, match, log, progressMs: progress, durationMs: Math.round((match.duration || 0) * 1000), serverTime: t };
  }

  async _spotifyPause(t) {
    const now = await this._now();
    if (now.state !== "playing" || !now.track || now.track.src !== "spotify") return;
    this._close(now, t);
    now.state = "idle";
    now.paused = true;
    now.updated = t;
    await this.ctx.storage.put("now", now);
  }

  async getPlays(limit) {
    return this.sql.exec("SELECT * FROM plays ORDER BY t DESC LIMIT ?", limit).toArray();
  }

  async deletePlay(id) {
    this.sql.exec("DELETE FROM plays WHERE id = ?", id);
    const now = await this._now();
    if (now.track && now.track.playId === id) {
      now.track = null;
      now.state = now.state === "playing" ? "unknown" : now.state;
      await this.ctx.storage.put("now", now);
    }
    return { ok: true };
  }
}
