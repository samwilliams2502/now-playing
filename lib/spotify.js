// Spotify "currently playing", for the SPOTIFY source.
//
// Login is the Authorization Code flow with PKCE, so there's no client secret anywhere:
// only the app's Client ID, kept in the Worker variable SPOTIFY_CLIENT_ID (never committed).
// The refresh token lives in the Durable Object, so one login keeps working (Spotify ends
// it 6 months after the first login; then the SPOTIFY key just asks you to log in again).

const ACCOUNTS = "https://accounts.spotify.com";
const API = "https://api.spotify.com/v1";
export const SCOPES = "user-read-currently-playing user-read-playback-state";

export function redirectUri(requestUrl) {
  return new URL("/api/spotify/callback", requestUrl).toString();
}

function b64url(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function randomToken(n = 48) {
  return b64url(crypto.getRandomValues(new Uint8Array(n)));
}

export async function challengeFor(verifier) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return b64url(new Uint8Array(hash));
}

export function authorizeUrl({ clientId, redirect, state, challenge }) {
  const u = new URL(ACCOUNTS + "/authorize");
  u.search = new URLSearchParams({
    client_id: clientId,
    response_type: "code",
    redirect_uri: redirect,
    scope: SCOPES,
    state,
    code_challenge_method: "S256",
    code_challenge: challenge,
  }).toString();
  return u.toString();
}

async function tokenCall(params, fetchImpl) {
  const res = await fetchImpl(ACCOUNTS + "/api/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params).toString(),
  });
  let data = null;
  try { data = await res.json(); } catch {}
  if (!res.ok || !data || !data.access_token) {
    const err = new Error("spotify token " + res.status + " " + ((data && (data.error_description || data.error)) || ""));
    err.code = (data && data.error) || "http_" + res.status;
    throw err;
  }
  return {
    access: data.access_token,
    refresh: data.refresh_token || params.refresh_token || null, // Spotify may or may not rotate it
    expiresAt: Date.now() + (Number(data.expires_in) || 3600) * 1000 - 60000,
  };
}

export function exchangeCode({ clientId, code, redirect, verifier }, fetchImpl = fetch) {
  return tokenCall({ grant_type: "authorization_code", code, redirect_uri: redirect, client_id: clientId, code_verifier: verifier }, fetchImpl);
}

export function refreshToken({ clientId, refresh }, fetchImpl = fetch) {
  return tokenCall({ grant_type: "refresh_token", refresh_token: refresh, client_id: clientId }, fetchImpl);
}

// -> { status, data, retryAfter }. 204 means nothing is playing (or a private session).
export async function currentlyPlaying(access, fetchImpl = fetch) {
  const res = await fetchImpl(API + "/me/player/currently-playing?additional_types=track,episode", {
    headers: { Authorization: "Bearer " + access },
  });
  const retryAfter = Number(res.headers.get("Retry-After")) || null;
  if (res.status === 204) return { status: 204, data: null };
  let data = null;
  try { data = await res.json(); } catch {}
  return { status: res.status, data, retryAfter };
}

function pickImage(images, minPx) {
  if (!images || !images.length) return null;
  const sorted = images.slice().sort((a, b) => (a.width || 0) - (b.width || 0));
  const ok = sorted.find((i) => (i.width || 0) >= minPx);
  return (ok || sorted[sorted.length - 1]).url;
}

// Spotify's answer -> the same "match" shape Shazam answers become (lib/shazam.js summarise),
// so the display, log, lyrics and liner notes all work unchanged.
export function toMatch(data) {
  const it = data && data.item;
  if (!it) return null; // an advert, or nothing
  const episode = it.type === "episode";
  const album = episode ? it.show : it.album;
  const images = (album && album.images) || it.images || [];
  const id = it.id || (it.uri ? "local:" + it.uri : null);
  if (!id || !it.name) return null;
  return {
    title: it.name,
    artist: episode ? (it.show && (it.show.publisher || it.show.name)) || "Podcast" : (it.artists || []).map((a) => a.name).join(", "),
    album: (album && album.name) || null,
    released: (episode ? it.release_date : album && album.release_date) ? String(episode ? it.release_date : album.release_date).slice(0, 4) : null,
    label: null,
    genre: episode ? "Podcast" : null,
    coverArt: pickImage(images, 300),
    coverArtLarge: pickImage(images, 600),
    offset: typeof data.progress_ms === "number" ? data.progress_ms / 1000 : null,
    duration: it.duration_ms ? it.duration_ms / 1000 : null,
    spotifyUrl: (it.external_urls && it.external_urls.spotify) || null,
    key: "sp:" + id,
  };
}
