// The listener: runs on the iPad Air 2 (Safari 14). Keeps the mic open, spots the gap
// between tracks, and fingerprints each new track once (with a couple of retries).
// Safari 14 rules: no top-level await, no class fields, no ??= / ||=.
// SOURCE switch: MIC (listen + Shazam) or SPOTIFY (ask Spotify what's playing; mic not used).

import initShazamio, { DecodedSignature } from "../vendor/shazamio-core/shazamio-core.js";
import { Detector } from "./detector.js?v=2";

(function () {
  const NP = window.NP;
  const params = new URLSearchParams(location.search);
  const num = (k, d) => (params.has(k) && !isNaN(parseFloat(params.get(k))) ? parseFloat(params.get(k)) : d);

  const CFG = {
    windowSec: 12,                         // what Shazam gets; 15 s or more always misses
    firstTryAfter: 13,                     // seconds after a track starts
    retryAt: [13, 38, 75],                 // Shazam attempts, seconds after the track started
    minGapBetweenCalls: 12,                // never call Shazam more often than this
    recheckEvery: num("recheck", 240),     // re-check a long-running track when its length isn't known
    endLead: 13,                           // gapless: first re-check this long after the predicted end (a full 12 s window of the next song)
    endConfirm: 15,                        // ...then once more this much later, to confirm
    endAfter: 90,                          // still the same after both: re-check this often (paused, or a long fade)
    audiotagSec: 20,
    ringSec: 26,
    nosleep: params.get("nosleep") !== "0",
    debug: params.get("debug") === "1",
    detector: {
      gapDb: num("gapdb", 11),
      gapSec: num("gapsec", 1.1),
      idleSec: num("idlesec", 22),
    },
  };

  const display = new NP.Display(document.getElementById("np"));
  const power = document.getElementById("power");
  const powerMsg = document.getElementById("powerMsg");
  let debugEl = null;
  const logLines = [];
  function log(msg) {
    const line = new Date().toTimeString().slice(0, 8) + " " + msg;
    logLines.push(line);
    if (logLines.length > 80) logLines.shift();
    if (window.console) console.log("[np] " + msg);
  }
  window.__nplog = logLines;

  // ---------- engine ----------
  let engineReady = false;
  const enginePromise = (async () => {
    const t0 = performance.now();
    const url = new URL("../vendor/shazamio-core/shazamio-core_bg.wasm", import.meta.url);
    const resp = await fetch(url);
    if (!resp.ok) throw new Error("engine HTTP " + resp.status);
    await initShazamio(await resp.arrayBuffer());
    engineReady = true;
    log("engine ready in " + Math.round(performance.now() - t0) + " ms");
  })().catch((err) => {
    log("ENGINE FAILED: " + (err && (err.stack || err)));
    powerMsg.textContent = "The recognition engine didn't load. Reload the page.";
  });

  // ---------- server state ----------
  let config = { audiotag: false, store: false, spotify: false };
  let current = null;     // the track on screen: { ...match, playId, since }
  let plays = [];

  function api(path, opts) {
    return fetch(path, Object.assign({ cache: "no-store" }, opts || {})).then((r) =>
      r.text().then((t) => {
        let data = null;
        try { data = JSON.parse(t); } catch (e) { data = { error: "bad JSON (HTTP " + r.status + ")" }; }
        data.httpStatus = r.status;
        return data;
      })
    );
  }
  function postState(state) {
    if (!config.store) return;
    api("/api/state", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ state }) }).catch(() => {});
  }
  function refreshPlays() {
    if (!config.store) {
      plays = NP.localLog.all();
      display.setPlays(plays);
      return Promise.resolve();
    }
    return api("/api/plays?limit=400").then((d) => {
      if (d.plays) { plays = d.plays; display.setPlays(plays); }
    }).catch(() => {});
  }

  api("/api/config").then((c) => { if (!c.error) config = c; log("config " + JSON.stringify(c)); })
    .catch(() => {})
    .then(() => (config.store ? api("/api/now") : null))
    .then((now) => {
      if (now && now.track) {
        current = Object.assign({}, now.track, { since: now.since });
        display.update({ track: current, playId: now.track.playId, since: now.since });
      }
      return refreshPlays();
    });

  // ---------- mic + ring buffer ----------
  let ctx = null, stream = null, proc = null, micSource = null;
  let sr = 48000, ring = null, ringPos = 0, ringFilled = 0;
  let det = null;
  let audioT = 0; // seconds of audio processed
  let lastBlockAt = 0;
  let micOff = false; // tonearm lifted by hand: audio ignored (the mic stream stays open)

  function lastSeconds(sec) {
    const n = Math.min(Math.round(sec * sr), ringFilled);
    const out = new Float32Array(n);
    const start = (ringPos - n + ring.length) % ring.length;
    const first = Math.min(n, ring.length - start);
    out.set(ring.subarray(start, start + first), 0);
    if (first < n) out.set(ring.subarray(0, n - first), first);
    return out;
  }

  async function startMic() {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
    await ctx.resume();
    sr = ctx.sampleRate;
    ring = new Float32Array(Math.round(CFG.ringSec * sr));
    ringPos = 0; ringFilled = 0;
    det = new Detector(CFG.detector);
    micSource = ctx.createMediaStreamSource(stream);
    proc = ctx.createScriptProcessor(4096, 1, 1);
    proc.onaudioprocess = onAudio;
    micSource.connect(proc);
    proc.connect(ctx.destination); // iOS only fires onaudioprocess when connected; output is silent
    stream.getAudioTracks()[0].addEventListener("ended", () => { if (micOff) return; log("mic track ended"); showPower("The microphone was switched off. Tap to switch back on."); });
    log("mic open at " + sr + " Hz");
  }

  function onAudio(e) {
    if (micOff) { lastBlockAt = Date.now(); return; }
    const input = e.inputBuffer.getChannelData(0);
    const n = input.length;
    // ring buffer
    const first = Math.min(n, ring.length - ringPos);
    ring.set(input.subarray(0, first), ringPos);
    if (first < n) ring.set(input.subarray(first), 0);
    ringPos = (ringPos + n) % ring.length;
    ringFilled = Math.min(ring.length, ringFilled + n);
    // level
    let sum = 0;
    for (let i = 0; i < n; i++) sum += input[i] * input[i];
    const rms = Math.sqrt(sum / n);
    const dt = n / sr;
    audioT += dt;
    lastBlockAt = Date.now();
    const ev = det.push(rms, dt);
    // The VU reads relative to the music level, so it sits around -3 when a record plays.
    // In standby there's no music level yet, so read against the background instead.
    display.setLevel(det.state === "idle" ? det.level - det.floor - 14 : det.level - det.music - 2);
    if (ev) onEvent(ev);
    const signal = source === "mic" && det.state === "playing";
    if (signal !== display.s.signal) display.update({ signal });
    tick();
    if (debugEl) drawDebug();
  }

  // ---------- the identify plan ----------
  // plan: { onset, attempt, nextAt, context, atTried, errors }
  let plan = null;
  let busy = false;
  let lastCallAt = -1e9;     // audio time of the last Shazam call
  let lastIdAt = -1e9;       // audio time of the last successful identify
  let unknownAt = -1e9;      // audio time of the last give-up

  function onEvent(ev) {
    if (source === "spotify") return; // Spotify says what's playing; the mic only drives the meter
    log("detector: " + ev + " (level " + det.level.toFixed(1) + ", music " + det.music.toFixed(1) + ", floor " + det.floor.toFixed(1) + ")");
    if (ev === "start" || ev === "track") {
      const cool = Math.max(0, unknownAt + 45 - audioT);
      plan = { onset: audioT, attempt: 0, nextAt: audioT + Math.max(CFG.retryAt[0], cool), context: "new", atTried: false, errors: 0 };
      postState("identifying");
      // Keep the current card up while we check (a re-check, or a quiet bit that looked like a stop);
      // it only changes if the answer is a different song.
      if (current && (ev === "track" || display.s.state === "playing")) display.update({ state: "playing", searching: true });
      else display.update({ state: "listening", track: null, playId: null, searching: true });
    } else if (ev === "gap") {
      // keep spinning; a gap might just be a quiet bit
    } else if (ev === "stop") {
      plan = null;
      postState("idle");
      NP.localLog.close(Date.now() - CFG.detector.idleSec * 1000);
      display.update({ state: "idle", searching: false, signal: false });
      setTimeout(refreshPlays, 1500);
    }
  }

  // When to re-check the track on screen. Gapless playback (Spotify, mixes) has no silence
  // to spot, so with a known song length we check just after the song should end, then
  // again 15 s later to confirm, then every 90 s. Without a length: every few minutes.
  let endPlan = null; // { key, endWall, n }: checks done since the current song's predicted end
  function checkDue() {
    const plain = { at: Math.max(lastIdAt, det.trackStart) + CFG.recheckEvery, why: "periodic check" };
    const dur = current.duration || (NP.durations && NP.durations[current.key]);
    if (!dur || current.offset == null || !current.syncAt) return plain;
    const endWall = current.syncAt + (dur - current.offset) * 1000;
    // Same song re-identified: keep counting, unless the end moved well later (wrong length).
    if (!endPlan || endPlan.key !== current.key || endWall > endPlan.endWall + 20000) endPlan = { key: current.key, endWall, n: 0 };
    endPlan.endWall = endWall;
    const endAudio = audioT + (endWall - Date.now()) / 1000;
    if (endPlan.n === 0) return { at: Math.min(plain.at, endAudio + CFG.endLead), why: "song should have ended: checking", end: endPlan };
    if (endPlan.n === 1) return { at: lastIdAt + CFG.endConfirm, why: "confirming the song change", end: endPlan };
    return { at: Math.min(plain.at, lastIdAt + CFG.endAfter), why: "still the same song: periodic check", end: endPlan };
  }

  function tick() {
    if (busy || !engineReady || source === "spotify") return;
    if (!plan && current && display.s.state === "playing" && det.state === "playing") {
      const due = checkDue();
      if (audioT >= due.at) {
        if (due.end) due.end.n++;
        plan = { onset: audioT - CFG.windowSec, attempt: 0, nextAt: audioT, context: "check", atTried: true, errors: 0 };
        log(due.why);
      }
    }
    if (!plan || audioT < plan.nextAt) return;
    if (det.state !== "playing" && plan.context !== "manual") { plan.nextAt = audioT + 1; return; } // wait for music
    if (audioT - lastCallAt < CFG.minGapBetweenCalls) return;
    if (ringFilled < CFG.windowSec * sr * 0.9) return;
    busy = true;
    identify(plan).catch((err) => log("identify error: " + (err && (err.stack || err)))).then(() => { busy = false; });
  }

  async function identify(p) {
    const t0 = performance.now();
    const samples = lastSeconds(CFG.windowSec);
    // When this clip started, on this device's clock. Shazam's offset is the song position
    // at the clip's start, so together they say where in the song we are (synced lyrics).
    const clipStart = Date.now() - CFG.windowSec * 1000;
    const sig = DecodedSignature.new(samples, sr, 1);
    const body = JSON.stringify({ uri: sig.uri, samplems: sig.samplems, context: p.context });
    sig.free();
    lastCallAt = audioT;
    log("fingerprint " + Math.round(performance.now() - t0) + " ms, asking Shazam (" + p.context + ", try " + (p.attempt + 1) + ")");
    let res;
    try {
      res = await api("/api/recognize", { method: "POST", headers: { "Content-Type": "application/json" }, body });
    } catch (err) {
      res = { error: String(err), httpStatus: 0 };
    }
    if (plan !== p) return; // a newer track started meanwhile

    if (res.match) {
      log("MATCH " + res.match.artist + " - " + res.match.title + (res.log ? " logged=" + res.log.logged : ""));
      if (res.match.offset != null) res.match.syncAt = clipStart;
      return accept(res.match, res.log, "shazam");
    }
    if (res.httpStatus === 429) {
      p.nextAt = audioT + Math.min(600, res.retryAfter || 60);
      log("rate limited, waiting " + Math.round(p.nextAt - audioT) + " s");
      return;
    }
    if (res.error || (res.relay && res.relay.shazamStatus !== 200)) {
      p.errors++;
      log("error: " + (res.error || "Shazam HTTP " + res.relay.shazamStatus));
      if (p.errors >= 4) return giveUp(p);
      p.nextAt = audioT + 30 * p.errors;
      return;
    }
    // A clean "no match".
    p.attempt++;
    log("no match");
    if (p.context === "check") { plan = null; lastIdAt = audioT; display.update({ searching: false }); return; }
    if (p.attempt < CFG.retryAt.length) {
      p.nextAt = Math.max(p.onset + CFG.retryAt[p.attempt], audioT + CFG.minGapBetweenCalls);
      return;
    }
    if (config.audiotag && !p.atTried) {
      p.atTried = true;
      return tryAudioTag(p);
    }
    giveUp(p);
  }

  async function tryAudioTag(p) {
    log("trying AudioTag");
    const wav = NP.encodeWav8k(lastSeconds(CFG.audiotagSec), sr);
    let res;
    try {
      res = await api("/api/audiotag?context=" + p.context, { method: "POST", headers: { "Content-Type": "audio/wav" }, body: wav });
    } catch (err) {
      res = { error: String(err) };
    }
    if (plan !== p) return;
    if (res.match) {
      log("AudioTag MATCH " + res.match.artist + " - " + res.match.title);
      return accept(res.match, res.log, "audiotag");
    }
    log("AudioTag: " + (res.error || "no match"));
    giveUp(p);
  }

  function giveUp(p) {
    if (plan !== p) return;
    plan = null;
    lastIdAt = audioT;
    if (p.context === "new" || p.context === "manual") {
      if (current && display.s.state === "playing") {
        // We were showing the previous track: a quiet passage probably fooled the
        // detector, or this one is unknown. Keep the card, stop searching.
        display.update({ searching: false });
      } else {
        unknownAt = audioT;
        postState("unknown");
        display.update({ state: "unknown", track: null, playId: null, searching: false });
      }
    } else {
      display.update({ searching: false });
    }
  }

  function accept(match, logRes, src) {
    plan = null;
    lastIdAt = audioT;
    const sameTrack = current && current.key === match.key;
    const isNew = logRes && !logRes.error ? logRes.logged : !sameTrack;
    if (isNew) {
      const since = (logRes && logRes.since) || Date.now() - 14000;
      NP.localLog.close(since);
      NP.localLog.add({
        id: logRes && logRes.playId, t: since, key: match.key, title: match.title, artist: match.artist,
        album: match.album, released: match.released, label: match.label, genre: match.genre,
        art: match.coverArtLarge || match.coverArt, src, sec: null,
      });
      current = Object.assign({}, match, { playId: logRes && logRes.playId, since });
      display.update({ state: "playing", track: current, playId: current.playId, since, searching: false });
      setTimeout(refreshPlays, 800);
    } else {
      // Same record as before (e.g. identified again from standby): put it back on screen.
      if (!current || current.key !== match.key) {
        current = Object.assign({}, match, { playId: logRes && logRes.playId, since: (logRes && logRes.since) || Date.now() });
      } else if (match.syncAt) {
        // Same record, fresh position: lets the lyrics resync.
        current = Object.assign({}, current, { offset: match.offset, syncAt: match.syncAt });
      }
      display.update({ state: "playing", track: current, playId: current.playId, since: current.since, searching: false });
    }
  }

  // ---------- pause / resume listening with the tonearm ----------
  // The mic stream stays open (closing it can make iOS ask for permission again);
  // with the arm up the audio is simply ignored: no detecting, no identifying.
  function stopMic() {
    micOff = true;
    display.setLevel(null);
    log("listening paused (tonearm lifted)");
  }

  function reopenMic() {
    micOff = false;
    if (ctx) ctx.resume();
    det = new Detector(CFG.detector);
    ringFilled = 0; // only fingerprint audio heard since the arm went back on
    display.update({ micOff: false });
    log("listening again");
    display.onRecordTap();
  }

  // ---------- tap the record to identify now ----------
  display.onRecordTap = () => {
    if (source === "spotify") { spStandby = false; display.update({ micOff: false, searching: true }); spPoll(); return; }
    if (micOff) { reopenMic(); return; }
    if (!det || busy) return;
    if (det.state !== "playing") {
      det.force();
      if (!current || display.s.state !== "playing") display.update({ state: "listening", track: null, playId: null });
      postState("identifying");
    }
    plan = { onset: audioT - CFG.windowSec, attempt: CFG.retryAt.length - 1, nextAt: audioT, context: "manual", atTried: !config.audiotag, errors: 0 };
    lastCallAt = Math.min(lastCallAt, audioT - CFG.minGapBetweenCalls);
    display.update({ searching: true });
    log("manual identify");
  };
  display.onArmDrop = () => display.onRecordTap();
  display.onArmLift = () => {
    if (source === "spotify") {
      // Needle up: stop asking Spotify until the arm goes back on.
      spStandby = true;
      clearTimeout(spTimer);
      display.setLevel(null);
      display.update({ state: "idle", searching: false, signal: false, micOff: true });
      return;
    }
    // Needle up by hand: stop searching, cut the mic, standby until the arm goes back on.
    plan = null;
    if (det) det._go("idle");
    postState("idle");
    NP.localLog.close(Date.now());
    if (!micOff) stopMic();
    display.update({ state: "idle", searching: false, signal: false, micOff: true });
  };
  display.onLog = () => NP.openLog();

  // ---------- SOURCE: MIC or SPOTIFY ----------
  // In Spotify mode the Worker asks Spotify what's playing (/api/spotify/now) and logs it
  // exactly like a Shazam match, so the log, lyrics, notes and second screen work the same.
  // progress_ms gives the exact song position, so synced lyrics line up without nudging.
  let source = "mic";
  try { if (localStorage.getItem("np.source") === "spotify") source = "spotify"; } catch (e) {}
  let powered = false;
  let spTimer = null, spBusy = false, spStandby = false, spPlaying = false;
  const SP = { maxEvery: 8000, minEvery: 1500, pausedEvery: 10000, idleEvery: 20000, errorEvery: 30000 };

  const srcEl = document.createElement("div");
  srcEl.className = "np-source";
  // A receiver-style INPUT selector standing on its side down the right edge, like the spine.
  srcEl.innerHTML = '<span class="np-src-l">Input</span><div class="np-src-sw">' +
    '<button type="button" class="np-srcb" data-src="mic">Mic</button><button type="button" class="np-srcb" data-src="spotify">Spotify</button></div>';
  const noteEl = document.createElement("div");
  noteEl.className = "np-src-note";
  const stage = document.querySelector("#np .np-stage") || document.getElementById("np");
  stage.appendChild(srcEl);
  stage.appendChild(noteEl);
  let noteTimer = null;
  function note(msg, sticky) {
    noteEl.textContent = msg || "";
    noteEl.className = "np-src-note" + (msg ? " on" : "");
    clearTimeout(noteTimer);
    if (msg && !sticky) noteTimer = setTimeout(() => note(""), 7000);
  }
  function paintSource() {
    const b = srcEl.querySelectorAll(".np-srcb");
    for (let i = 0; i < b.length; i++) b[i].className = "np-srcb" + (b[i].getAttribute("data-src") === source ? " on" : "");
  }
  paintSource();
  srcEl.addEventListener("click", (e) => {
    e.stopPropagation(); // not a record tap
    const b = e.target.closest ? e.target.closest(".np-srcb") : null;
    if (b) setSource(b.getAttribute("data-src"));
  });

  function setSource(next) {
    if (next === source) { if (next === "spotify" && powered) spPoll(); return; }
    if (next === "spotify" && !config.spotify) {
      // Ask again: the setting may have been added since this page loaded.
      api("/api/config").then((c) => {
        if (!c.error) config = c;
        if (config.spotify) setSource("spotify");
        else note("Spotify isn't switched on in the Worker yet: SPOTIFY_CLIENT_ID is missing.");
      }).catch(() => note("Couldn't reach the server."));
      return;
    }
    source = next;
    try { localStorage.setItem("np.source", source); } catch (e) {}
    paintSource();
    log("source: " + source);
    if (source === "spotify") {
      plan = null;
      if (det) det._go("idle");
      display.update({ signal: false, searching: true });
      spStandby = false;
      if (powered) spPoll();
    } else {
      clearTimeout(spTimer);
      spPlaying = false;
      note("");
      postState("idle");
      display.setLevel(null);
      display.update({ state: "idle", searching: false, micOff: false });
      if (powered) {
        micOff = false;
        const live = stream && stream.getAudioTracks()[0] && stream.getAudioTracks()[0].readyState === "live";
        if (!live) startMic().catch((err) => showPower("Couldn't open the microphone (" + (err && err.name ? err.name : err) + "). Tap to try again."));
        else { det = new Detector(CFG.detector); ringFilled = 0; }
      }
    }
  }

  function spSchedule(ms) {
    clearTimeout(spTimer);
    spTimer = setTimeout(spPoll, ms);
  }

  function spPoll() {
    if (source !== "spotify" || !powered || spStandby || spBusy) return;
    if (document.hidden) return; // picked up again on visibilitychange
    clearTimeout(spTimer);
    spBusy = true;
    const t0 = Date.now();
    api("/api/spotify/now").catch((err) => ({ error: String(err), httpStatus: 0 })).then((res) => {
      spBusy = false;
      // Spotify's position was taken roughly half-way through the round trip.
      spHandle(res, (t0 + Date.now()) / 2);
    });
  }

  function spHandle(res, at) {
    if (source !== "spotify" || spStandby) return;
    if (res.httpStatus === 501) { note("Spotify isn't set up on this server yet: see the README."); setSource("mic"); return; }
    if (res.linked === false) {
      // Never linked, or Spotify ended the login (they expire after 6 months): log in.
      note("Log in to Spotify...", true);
      location.href = "/api/spotify/login";
      return;
    }
    if (res.error) {
      log("spotify: " + res.error);
      note(/403|Premium/.test(res.error) ? "Spotify refused: the app owner needs Premium." : "Spotify didn't answer. Trying again.");
      display.update({ searching: false });
      spSchedule(res.retryAfter ? res.retryAfter * 1000 : SP.errorEvery);
      return;
    }
    if (!res.playing) {
      spPlaying = false;
      display.setLevel(null);
      if (display.s.state === "playing" || display.s.searching) display.update({ state: "idle", searching: false, signal: false });
      spSchedule(res.match ? SP.pausedEvery : SP.idleEvery);
      return;
    }
    spPlaying = true;
    note("");
    const match = res.match;
    match.syncAt = at;
    const changed = !current || current.key !== match.key || (res.log && res.log.logged);
    if (changed) {
      log("SPOTIFY " + match.artist + " - " + match.title + (res.log ? " logged=" + res.log.logged : ""));
      accept(match, res.log, "spotify");
    } else {
      // Same song: only move the lyrics if Spotify's position disagrees (a seek, or a resume).
      const guess = current.offset != null && current.syncAt ? current.offset + (at - current.syncAt) / 1000 : null;
      const drift = guess == null ? 99 : Math.abs(guess - match.offset);
      if (drift > 1.2 || display.s.state !== "playing") {
        current = Object.assign({}, current, { offset: match.offset, syncAt: match.syncAt, duration: match.duration });
        display.update({ state: "playing", track: current, playId: current.playId, since: current.since, searching: false });
      } else if (display.s.searching) display.update({ searching: false });
    }
    // Poll every few seconds (to catch skips), and right after the song should end.
    const left = (res.durationMs || 0) - (res.progressMs || 0);
    spSchedule(left > 0 ? Math.max(SP.minEvery, Math.min(SP.maxEvery, left + 800)) : SP.maxEvery);
  }

  // No mic in Spotify mode, so keep the VU needle alive while a song plays.
  setInterval(() => {
    if (source !== "spotify" || !powered || spStandby || !spPlaying) return;
    if (stream && det && !micOff) return; // a mic is open anyway: let it drive the meter
    display.setLevel(-5 + Math.random() * 6);
  }, 180);

  // Back from Spotify's login page.
  (function () {
    const r = params.get("spotify");
    if (!r) return;
    history.replaceState(null, "", location.pathname);
    const msgs = {
      linked: "Spotify linked. Tap to switch on.",
      denied: "Spotify login cancelled.",
      expired: "That login link expired: tap SPOTIFY to try again.",
      error: "Spotify login failed: check the Client ID and redirect URI.",
      off: "Spotify isn't set up on this server yet.",
    };
    if (r === "linked") {
      source = "spotify";
      try { localStorage.setItem("np.source", "spotify"); } catch (e) {}
      paintSource();
    } else if (source === "spotify") {
      source = "mic";
      try { localStorage.setItem("np.source", "mic"); } catch (e) {}
      paintSource();
    }
    note(msgs[r] || "", r !== "linked");
    if (msgs[r]) powerMsg.textContent = msgs[r];
  })();

  // ---------- power on (needs a tap: iOS only opens the mic from a user gesture) ----------
  let video = null;
  function keepAwake() {
    // iOS 14 has no Wake Lock API. A muted, looping, inline video stops the screen
    // dimming in most cases. Auto-Lock: Never is still the reliable fix.
    if (!CFG.nosleep) return;
    if (!video) {
      video = document.createElement("video");
      video.setAttribute("playsinline", "");
      video.setAttribute("muted", "");
      video.muted = true;
      video.loop = true;
      video.src = "media/blank.mp4";
      video.style.cssText = "position:fixed;left:0;top:0;width:2px;height:2px;opacity:0.01;pointer-events:none";
      document.body.appendChild(video);
    }
    const p = video.play();
    if (p && p.catch) p.catch((e) => log("keep-awake video: " + e));
  }

  function showPower(msg) {
    powered = false;
    clearTimeout(spTimer);
    powerMsg.textContent = msg || "";
    power.className = "np-power";
    display.update({ state: "off", signal: false, searching: false });
    display.setLevel(null);
  }

  async function powerOn() {
    power.className = "np-power gone";
    keepAwake();
    try {
      if (!ctx || ctx.state === "closed") {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        ctx = new Ctx(); // must be created inside the tap
      }
      ctx.resume();
      powered = true;
      if (source === "spotify") {
        // No mic needed (and no permission prompt): Spotify tells us what's on.
        display.update({ state: "idle", searching: true, micOff: false });
        spStandby = false;
        spPoll();
        log("powered on (Spotify)");
        return;
      }
      const live = stream && stream.getAudioTracks()[0] && stream.getAudioTracks()[0].readyState === "live";
      micOff = false;
      if (!live) await startMic();
      display.update({ state: "idle", searching: false, micOff: false });
      log("powered on");
    } catch (err) {
      log("mic failed: " + (err && (err.stack || err)));
      showPower("Couldn't open the microphone (" + (err && err.name ? err.name : err) + "). Check Settings › Safari › Microphone, then tap again.");
    }
  }
  power.addEventListener("click", powerOn);

  // If iOS suspends audio (a call, Siri, the app going to the background), offer the knob again.
  setInterval(() => {
    if (!ctx || power.className.indexOf("gone") < 0 || source === "spotify") return;
    if (ctx.state === "suspended" || ctx.state === "interrupted" || Date.now() - lastBlockAt > 5000) {
      ctx.resume().catch(() => {});
      if (Date.now() - lastBlockAt > 8000) showPower("Audio paused. Tap to switch back on.");
    }
  }, 3000);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && ctx) ctx.resume().catch(() => {});
    if (!document.hidden && source === "spotify" && powered && !spStandby) spPoll();
  });

  // ---------- debug overlay (?debug=1) ----------
  let lastDebug = 0;
  function drawDebug() {
    const t = Date.now();
    if (t - lastDebug < 250) return;
    lastDebug = t;
    const d = det.debug();
    debugEl.textContent =
      "state " + d.state + " for " + d.inState.toFixed(1) + " s\n" +
      "level " + d.level.toFixed(1) + " dB   music " + d.music.toFixed(1) + "   floor " + d.floor.toFixed(1) + "   wobble " + d.wobble.toFixed(1) + "\n" +
      "plan " + (plan ? plan.context + " try " + (plan.attempt + 1) + " in " + Math.max(0, plan.nextAt - audioT).toFixed(0) + " s" : "none") + (busy ? " (busy)" : "") + "\n\n" +
      logLines.slice(-14).join("\n");
  }
  if (CFG.debug) {
    debugEl = document.createElement("div");
    debugEl.className = "np-debug";
    document.body.appendChild(debugEl);
    debugEl.textContent = "debug on";
  }

  showPower(powerMsg.textContent);
  setInterval(refreshPlays, 5 * 60 * 1000);
})();
