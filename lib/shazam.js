// Shared relay logic: checks a fingerprint and forwards it to Shazam.
// Used by the Cloudflare Pages Function (functions/api/recognize.js)
// and (as a copy) by the fallback relay in fallback/vercel/.
//
// Request format copied from ShazamIO (shazamio/misc.py, api.py, converter.py),
// checked against its master branch on 2026-12-16.

const SIG_PREFIX = "data:audio/vnd.shazam.sig;base64,";
const MAX_URI_CHARS = 64 * 1024; // a 12 s signature is ~11-12 KB
const MIN_MS = 2000;
const MAX_MS = 14500; // Shazam answers no match from 15 s up (ShazamIO issue #150)

const SHAZAM_URL =
  "https://amp.shazam.com/discovery/v5/en-US/GB/iphone/-/tag/{u1}/{u2}" +
  "?sync=true&webv3=true&sampling=true&connected=&shazamapiversion=v3" +
  "&sharehub=true&hubv5minorversion=v5.1&hidelb=true&video=v3";

// Shazam only answers app user agents; ShazamIO picks from a list like these.
const USER_AGENTS = [
  "Dalvik/2.1.0 (Linux; U; Android 5.0.2; VS980 4G Build/LRX22G)",
  "Dalvik/2.1.0 (Linux; U; Android 6.0.1; SM-G920F Build/MMB29K)",
  "Dalvik/2.1.0 (Linux; U; Android 5.1.1; SM-J500FN Build/LMY48B)",
  "Dalvik/2.1.0 (Linux; U; Android 6.0.1; SM-G930F Build/MMB29K)",
];

function uuidUpper() {
  return crypto.randomUUID().toUpperCase();
}

/** Returns an error string, or null if the body is a valid fingerprint request. */
export function validate(body) {
  if (!body || typeof body !== "object") return "body must be JSON";
  const { uri, samplems } = body;
  if (typeof uri !== "string" || !uri.startsWith(SIG_PREFIX)) return "uri is not a Shazam signature";
  if (uri.length > MAX_URI_CHARS) return "signature too large";
  if (!/^[A-Za-z0-9+/=]+$/.test(uri.slice(SIG_PREFIX.length))) return "signature is not base64";
  if (!Number.isInteger(samplems) || samplems < MIN_MS || samplems > MAX_MS) {
    return `samplems must be an integer between ${MIN_MS} and ${MAX_MS}`;
  }
  return null;
}

/** Sends a validated fingerprint to Shazam. Returns { status, data, ms }. */
export async function askShazam({ uri, samplems }, fetchImpl = fetch) {
  const url = SHAZAM_URL.replace("{u1}", uuidUpper()).replace("{u2}", uuidUpper());
  const payload = {
    timezone: "Europe/London",
    signature: { uri, samplems },
    timestamp: Date.now(),
    context: {},
    geolocation: {},
  };
  const t0 = Date.now();
  const res = await fetchImpl(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Shazam-Platform": "IPHONE",
      "X-Shazam-AppVersion": "14.1.0",
      Accept: "*/*",
      "Accept-Language": "en-US",
      "User-Agent": USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)],
    },
    body: JSON.stringify(payload),
  });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    // Not JSON: likely a block page or HTML. Return the start of it for debugging.
    data = { nonJson: text.slice(0, 500) };
  }
  return { status: res.status, data, ms: Date.now() - t0 };
}

/** Pulls the useful bits out of a Shazam answer (or null if no match). */
export function summarise(data) {
  const t = data && data.track;
  if (!t) return null;
  const meta = {};
  for (const sec of t.sections || []) {
    for (const m of sec.metadata || []) meta[m.title] = m.text;
  }
  const art = (t.images && (t.images.coverarthq || t.images.coverart)) || null;
  const m0 = data.matches && data.matches[0];
  return {
    title: t.title,
    artist: t.subtitle,
    album: meta.Album || null,
    released: meta.Released || null,
    label: meta.Label || null,
    genre: (t.genres && t.genres.primary) || null,
    coverArt: art,
    // Apple artwork URLs take any size: ask for a sharp one for the Retina screen.
    coverArtLarge: art ? art.replace(/\/\d+x\d+(cc|bb)?\.(jpg|png)$/, "/1000x1000cc.$2") : null,
    offset: m0 && typeof m0.offset === "number" ? m0.offset : null,
    shazamUrl: t.url || null,
    key: String(t.key),
  };
}
