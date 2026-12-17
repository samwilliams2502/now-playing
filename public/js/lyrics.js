/* Lyrics pane for the pop-up card (js/panes.js). Plain ES5: the iPad 4 runs iOS 10.
   Asks the Worker (/api/lyrics, which asks LRCLIB) once per track, keeps the last 40 on
   the device, and shows one of:
     synced        the current line lit, scrolling with the record, from where it was identified
     plain         the whole sheet, drifting slowly down over the length of the song
     instrumental  / not found: the cover, large
   Where we are in the song = Shazam's offset (song position at the start of the identified
   clip) + time since that clip started (track.syncAt). EARLIER / LATER nudge it by ½ s. */
(function () {
  "use strict";
  var NP = window.NP;
  if (!NP || !NP.Panes) return;
  var esc = NP.esc;
  var now = Date.now || function () { return new Date().getTime(); };
  var CACHE_KEY = "np.lyrics.v1";
  var params = (function () {
    var out = {}, q = location.search.replace(/^\?/, "").split("&");
    for (var i = 0; i < q.length; i++) { var kv = q[i].split("="); if (kv[0]) out[decodeURIComponent(kv[0])] = decodeURIComponent(kv[1] || ""); }
    return out;
  })();
  // ?lrcoffset=-1.5 shifts every synced sheet (seconds), e.g. if this deck always runs late.
  var baseNudge = parseFloat(params.lrcoffset) || 0;
  var LEAD = 0.35; // light a line a touch early: it fades in over about a second

  var el = {}, data = null, track = null, view = null, shown = false;
  var trackKey = "", nudge = 0, timer = null, cur = -2, req = null, lines = [], plainY = -1;

  // ---------- device cache ----------
  function cacheAll() {
    try { return JSON.parse(localStorage.getItem(CACHE_KEY) || "{}") || {}; } catch (e) { return {}; }
  }
  function cacheGet(k) {
    var c = cacheAll(), v = c[k];
    if (!v) return null;
    if (!v.d.found && now() - v.t > 86400000) return null; // retry misses after a day
    return v.d;
  }
  function cachePut(k, d) {
    var c = cacheAll(), keys = [];
    c[k] = { t: now(), d: d };
    for (var kk in c) if (c.hasOwnProperty(kk)) keys.push(kk);
    keys.sort(function (a, b) { return c[a].t - c[b].t; });
    while (keys.length > 40) delete c[keys.shift()];
    try { localStorage.setItem(CACHE_KEY, JSON.stringify(c)); } catch (e) {
      try { localStorage.removeItem(CACHE_KEY); } catch (e2) {}
    }
  }

  function get(url, cb) {
    var x = new XMLHttpRequest();
    x.open("GET", url, true);
    x.timeout = 20000;
    x.onload = function () {
      var d = null;
      try { d = JSON.parse(x.responseText); } catch (e) {}
      cb(x.status === 200 && d ? d : null, x.status);
    };
    x.onerror = x.ontimeout = function () { cb(null, 0); };
    x.send();
    return x;
  }

  // ---------- building ----------
  function mount(root) {
    root.innerHTML =
      '<div class="lx">' +
      '<div class="lx-head"><span class="lx-kind"></span><span class="lx-credit">via LRCLIB</span></div>' +
      '<div class="lx-view"><div class="lx-reel"></div><div class="lx-fade top"></div><div class="lx-fade bot"></div></div>' +
      '<div class="lx-art"><div class="lx-cover"><img alt=""></div><div class="lx-caption"></div><div class="lx-sub"></div></div>' +
      '<div class="lx-foot">' +
      '<button type="button" class="lx-btn lx-earlier"><i class="lx-tri l"></i>Earlier</button>' +
      '<span class="lx-nudge"></span>' +
      '<button type="button" class="lx-btn lx-later">Later<i class="lx-tri r"></i></button>' +
      "</div></div>";
    el.root = root.firstChild;
    el.kind = root.querySelector(".lx-kind");
    el.view = root.querySelector(".lx-view");
    el.reel = root.querySelector(".lx-reel");
    el.art = root.querySelector(".lx-art");
    el.img = root.querySelector(".lx-cover img");
    el.caption = root.querySelector(".lx-caption");
    el.sub = root.querySelector(".lx-sub");
    el.nudge = root.querySelector(".lx-nudge");
    root.querySelector(".lx-earlier").addEventListener("click", function (e) { e.stopPropagation(); shift(-0.5); }, false);
    root.querySelector(".lx-later").addEventListener("click", function (e) { e.stopPropagation(); shift(0.5); }, false);
    window.addEventListener("resize", function () { cur = -2; plainY = -1; tick(); }, false);
    render();
  }

  // Earlier = the words were late, so move our idea of "now" forward.
  function shift(d) {
    nudge = Math.round((nudge + d) * 10) / 10;
    el.nudge.textContent = nudge === 0 ? "" : (nudge > 0 ? "+" : "−") + Math.abs(nudge).toFixed(1) + " s";
    cur = -2;
    tick();
  }

  function mode(m) { el.root.className = "lx " + m; }

  function showArt(caption, sub) {
    var t = track;
    var url = t ? t.coverArtLarge || t.coverArt : "";
    if (url) {
      if (el.img.getAttribute("src") !== url) {
        el.img.onerror = function () { if (t.coverArt && el.img.src !== t.coverArt) el.img.src = t.coverArt; };
        el.img.src = url;
      }
      el.art.className = "lx-art";
    } else {
      el.img.removeAttribute("src");
      el.art.className = "lx-art bare";
    }
    el.caption.textContent = caption;
    el.sub.textContent = sub || "";
  }

  function render() {
    if (!el.root) return;
    stopTimer();
    cur = -2; plainY = -1;
    var playing = view && view.track && (view.state === "playing" || view.state === "listening");
    if (!playing) {
      mode("m-art");
      el.kind.textContent = "Lyrics";
      showArt(track ? "Between records" : "No record on", "Lyrics appear once a track is identified.");
      return;
    }
    if (!data) {
      mode("m-art loading");
      el.kind.textContent = "Lyrics";
      showArt("Finding the words…", track.title + " — " + track.artist);
      return;
    }
    if (data.error) {
      mode("m-art");
      el.kind.textContent = "Lyrics";
      showArt(track.title, "The lyrics service didn’t answer. Close and reopen to try again.");
      return;
    }
    if (data.synced) {
      mode("m-synced");
      el.kind.textContent = "In time";
      var h = [];
      lines = data.synced.slice(0);
      // Give the intro a line of its own, so the sheet doesn't sit on line one for 40 s.
      if (!lines.length || lines[0][0] > 4) lines.unshift([0, ""]);
      for (var i = 0; i < lines.length; i++) {
        var txt = lines[i][1];
        h.push('<div class="lx-line' + (txt ? "" : " gap") + '">' + (txt ? esc(txt) : "&#9834;&nbsp;&nbsp;&#9834;&nbsp;&nbsp;&#9834;") + "</div>");
      }
      el.reel.innerHTML = h.join("");
      setReel(0, true);
      startTimer(250);
      return;
    }
    if (data.plain) {
      mode("m-plain");
      el.kind.textContent = "Lyrics";
      var p = String(data.plain).split(/\r?\n/), out = [];
      for (var j = 0; j < p.length; j++) out.push(p[j].replace(/\s+$/, "") ? '<div class="lx-pline">' + esc(p[j]) + "</div>" : '<div class="lx-pgap"></div>');
      el.reel.innerHTML = out.join("");
      setReel(0, true);
      startTimer(1000);
      return;
    }
    mode("m-art");
    el.kind.textContent = data.instrumental ? "Instrumental" : "Lyrics";
    showArt(data.instrumental ? "Instrumental" : track.album || track.title,
      data.instrumental ? track.title + " — " + track.artist : "No lyrics on file for this one.");
  }

  // ---------- time ----------
  function position() {
    var t = track, n = now() + (NP.clockSkew || 0);
    var p;
    if (t && typeof t.offset === "number" && t.syncAt) p = t.offset + (n - t.syncAt) / 1000;
    else if (view && view.since) p = (n - view.since) / 1000; // no offset (e.g. AudioTag): from the track's start
    else p = 0;
    return p + nudge + baseNudge;
  }

  function startTimer(ms) {
    if (!shown) return;
    tick();
    timer = setInterval(tick, ms);
  }
  function stopTimer() { if (timer) { clearInterval(timer); timer = null; } }

  function setReel(y, instant) {
    var r = el.reel;
    if (instant) { r.style.webkitTransition = "none"; r.style.transition = "none"; }
    var tf = "translate3d(0," + (-Math.round(y)) + "px,0)";
    r.style.webkitTransform = tf;
    r.style.transform = tf;
    if (instant) { r.offsetHeight; r.style.webkitTransition = ""; r.style.transition = ""; }
  }

  function tick() {
    if (!shown || !data || !el.reel.firstChild) return;
    var pos = position();
    if (data.synced) {
      var i = -1;
      for (var k = 0; k < lines.length; k++) { if (lines[k][0] <= pos + LEAD) i = k; else break; }
      if (i < 0) i = 0;
      if (i === cur) return;
      var jump = cur < 0 || Math.abs(i - cur) > 3;
      cur = i;
      var nodes = el.reel.children;
      for (var j = 0; j < nodes.length; j++) {
        var d = j - i, c = "lx-line" + (lines[j][1] ? "" : " gap");
        if (d === 0) c += " on"; else if (d === -1 || d === 1) c += " near"; else if (d < 0) c += " past";
        nodes[j].className = c;
      }
      var line = nodes[i];
      // keep the lit line a little above the middle
      setReel(line.offsetTop + line.offsetHeight / 2 - el.view.clientHeight * 0.4, jump);
    } else {
      var max = el.reel.offsetHeight - el.view.clientHeight * 0.7;
      if (max <= 0) return;
      var dur = data.duration || 240;
      // start drifting after the intro, reach the end a little before the run-out
      var f = Math.max(0, Math.min(1, (pos - 12) / Math.max(30, dur - 35)));
      var y = Math.round(f * max);
      if (Math.abs(y - plainY) < 1) return;
      setReel(y, plainY < 0);
      plainY = y;
    }
  }

  // The listener uses the song length to re-check just after it should end (gapless playback).
  function noteDuration(t, d) {
    if (t && d && typeof d.duration === "number" && d.duration > 30) (NP.durations = NP.durations || {})[t.key] = d.duration;
  }

  // ---------- track changes ----------
  function lookup(t) {
    var k = (t.artist + "\u0001" + t.title + "\u0001" + (t.album || "")).toLowerCase();
    var hit = cacheGet(k);
    if (hit) { data = hit; noteDuration(t, hit); render(); return; }
    data = null;
    render();
    if (req) { try { req.abort(); } catch (e) {} }
    var q = "/api/lyrics?artist=" + encodeURIComponent(t.artist || "") + "&title=" + encodeURIComponent(t.title || "") +
      (t.album ? "&album=" + encodeURIComponent(t.album) : "");
    var mine = req = get(q, function (d) {
      if (req !== mine) return;
      req = null;
      if (!track || track.key !== t.key) return;
      if (d) { data = d; cachePut(k, d); noteDuration(t, d); } else data = { error: true };
      render();
    });
  }

  function onTrack(v) {
    view = v;
    var t = v.track;
    var k = t ? t.key + "|" + v.playId : "";
    if (k !== trackKey) {
      trackKey = k;
      track = t;
      nudge = 0;
      if (el.nudge) el.nudge.textContent = "";
      if (t && t.title && t.artist) return lookup(t);
      data = null;
      return render();
    }
    // Same track: a fresh offset from a re-check, or a state change.
    track = t || track;
    var wasTimer = !!timer;
    if (!wasTimer || !(v.state === "playing" || v.state === "listening")) render();
    else { cur = -2; tick(); }
  }

  NP.Panes.register("lyrics", {
    label: "Lyrics",
    order: 1,
    mount: mount,
    track: onTrack,
    show: function () { shown = true; render(); },
    hide: function () { shown = false; stopTimer(); }
  });
})();
