// Lyrics from LRCLIB (https://lrclib.net): free, open, no key. The Worker asks LRCLIB's
// two fixed endpoints only, with the track's artist / title / album as query values,
// so it can't be used to fetch anything else.

const BASE = "https://lrclib.net/api/";
// LRCLIB asks clients to identify themselves. Kept generic on purpose.
const UA = "NowPlayingTurntable/1.0 (self-hosted vinyl display)";
const MAX_FIELD = 200;

export function checkQuery(params) {
  const artist = (params.get("artist") || "").trim();
  const title = (params.get("title") || "").trim();
  const album = (params.get("album") || "").trim();
  if (!artist || !title) return { error: "artist and title are required" };
  if (artist.length > MAX_FIELD || title.length > MAX_FIELD || album.length > MAX_FIELD) return { error: "too long" };
  return { artist, title, album };
}

// "Song (2011 Remaster)", "Song - Live at Wembley", "Song [Mono]" -> "Song"
export function cleanTitle(t) {
  return t
    .replace(/\s*[\(\[][^\)\]]*\b(remaster(ed)?|mono|stereo|version|edit|mix|live|deluxe|bonus|single|demo|take|feat\.?|ft\.?)\b[^\)\]]*[\)\]]/gi, "")
    .replace(/\s+-\s+.*\b(remaster(ed)?|mono|stereo|version|edit|mix|live|single|demo)\b.*$/i, "")
    .trim();
}
function cleanArtist(a) {
  // "Artist feat. Someone", "Artist & Band" -> first credited artist
  return a.split(/\s+(feat\.?|ft\.?|featuring|with|x)\s+|\s*[,&]\s*/i)[0].trim();
}

// [mm:ss.xx] lines -> [[seconds, text], ...], sorted. Handles several stamps on one line.
export function parseLrc(lrc) {
  const out = [];
  const stamp = /\[(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)\]/g;
  for (const raw of String(lrc || "").split(/\r?\n/)) {
    const times = [];
    let m, last = 0;
    stamp.lastIndex = 0;
    while ((m = stamp.exec(raw))) {
      times.push(parseInt(m[1], 10) * 60 + parseFloat(m[2].replace(":", ".")));
      last = stamp.lastIndex;
    }
    if (!times.length) continue;
    const text = raw.slice(last).trim();
    for (const t of times) out.push([Math.round(t * 100) / 100, text]);
  }
  out.sort((a, b) => a[0] - b[0]);
  return out;
}

async function call(path, query, fetchImpl) {
  const url = BASE + path + "?" + new URLSearchParams(query).toString();
  const res = await fetchImpl(url, {
    headers: { "User-Agent": UA, Accept: "application/json" },
    signal: AbortSignal.timeout(8000),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error("LRCLIB HTTP " + res.status);
  return res.json();
}

function norm(s) {
  return String(s || "").toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

// Prefer synced, then plain, then instrumental; prefer the closest title/artist.
function pick(list, title, artist) {
  if (!Array.isArray(list) || !list.length) return null;
  const nt = norm(cleanTitle(title)), na = norm(cleanArtist(artist));
  let best = null, bestScore = -1;
  for (const r of list.slice(0, 20)) {
    const rt = norm(cleanTitle(r.trackName || r.name)), ra = norm(r.artistName);
    let s = 0;
    if (rt === nt) s += 4; else if (rt.includes(nt) || nt.includes(rt)) s += 2; else continue;
    if (ra === na) s += 3; else if (ra.includes(na) || na.includes(ra)) s += 1; else continue;
    if (r.syncedLyrics) s += 3; else if (r.plainLyrics) s += 2; else if (r.instrumental) s += 1;
    if (s > bestScore) { best = r; bestScore = s; }
  }
  return best;
}

function shape(r) {
  if (!r) return { found: false };
  const synced = r.syncedLyrics ? parseLrc(r.syncedLyrics) : null;
  return {
    found: true,
    id: r.id,
    instrumental: !!r.instrumental && !r.plainLyrics && !r.syncedLyrics,
    duration: typeof r.duration === "number" ? r.duration : null,
    synced: synced && synced.length ? synced : null,
    plain: r.plainLyrics || null,
    trackName: r.trackName || null,
    artistName: r.artistName || null,
  };
}

export async function findLyrics({ artist, title, album }, fetchImpl = fetch) {
  // 1. Exact lookup (fast, LRCLIB caches it). Album names from Shazam often differ, so
  //    try with and without.
  const tries = [];
  if (album) tries.push({ track_name: title, artist_name: artist, album_name: album });
  tries.push({ track_name: title, artist_name: artist });
  const ct = cleanTitle(title), ca = cleanArtist(artist);
  if (ct !== title || ca !== artist) tries.push({ track_name: ct, artist_name: ca });
  let fallback = null;
  for (const q of tries) {
    const r = await call("get", q, fetchImpl);
    if (r && (r.syncedLyrics)) return shape(r);
    if (r && !fallback) fallback = r;
  }
  // 2. Search, which tolerates small differences, and may turn up a synced copy.
  const list = await call("search", { track_name: ct, artist_name: ca }, fetchImpl);
  const best = pick(list, title, artist);
  if (best && (best.syncedLyrics || !fallback)) return shape(best);
  return shape(fallback);
}
