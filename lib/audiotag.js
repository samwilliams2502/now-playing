// Optional fallback: AudioTag.info (free tier, needs an API key stored as the
// Worker secret AUDIOTAG_API_KEY). Unlike Shazam it needs real audio, so the page
// only sends a short 8 kHz mono WAV, and only after Shazam has missed.
// API reference: https://user.audiotag.info/doc/AudioTag-API_v1.0.pdf

const API = "https://audiotag.info/api";
const MAX_WAV_BYTES = 420 * 1024; // 25 s at 8 kHz, 16-bit mono is 400 KB

export function checkWav(bytes) {
  if (bytes.byteLength < 44 + 8000 * 2 * 5) return "clip shorter than 5 s";
  if (bytes.byteLength > MAX_WAV_BYTES) return "clip too large";
  const v = new DataView(bytes);
  const tag = (o) => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
  if (tag(0) !== "RIFF" || tag(8) !== "WAVE") return "not a WAV file";
  return null;
}

async function call(fields, apiKey, fetchImpl) {
  const form = new FormData();
  form.append("apikey", apiKey);
  for (const k in fields) form.append(k, fields[k]);
  const res = await fetchImpl(API, { method: "POST", body: form });
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return { success: false, error: "AudioTag returned non-JSON (HTTP " + res.status + ")" };
  }
}

/** Sends a WAV clip to AudioTag and waits (up to ~25 s) for the answer. */
export async function askAudioTag(wavBytes, apiKey, fetchImpl = fetch) {
  const seconds = Math.floor((wavBytes.byteLength - 44) / 16000);
  const sub = await call(
    {
      action: "identify",
      start_time: "0",
      time_len: String(seconds),
      file: new File([wavBytes], "clip.wav", { type: "audio/wav" }),
    },
    apiKey,
    fetchImpl
  );
  if (!sub.success || !sub.token) return { error: sub.error || "AudioTag refused the clip" };

  const deadline = Date.now() + 25000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 1200));
    const r = await call({ action: "get_result", token: sub.token }, apiKey, fetchImpl);
    if (!r.success) return { error: r.error || "AudioTag error" };
    if (r.result === "wait") continue;
    if (r.result !== "found" || !Array.isArray(r.data) || !r.data.length) return { match: null };
    // Highest-confidence candidate; each track entry is [title, artist, album, year].
    const best = r.data.slice().sort((a, b) => (b.confidence || 0) - (a.confidence || 0))[0];
    const t = best.tracks && best.tracks[0];
    if (!t || !t[0]) return { match: null };
    return {
      match: {
        title: String(t[0]),
        artist: String(t[1] || ""),
        album: t[2] ? String(t[2]) : null,
        released: t[3] ? String(t[3]) : null,
        label: null,
        genre: null,
        coverArt: null,
        coverArtLarge: null,
        offset: null,
        shazamUrl: null,
        key: "at:" + (String(t[1] || "") + "|" + String(t[0])).toLowerCase(),
        confidence: best.confidence || null,
      },
    };
  }
  return { error: "AudioTag timed out" };
}
