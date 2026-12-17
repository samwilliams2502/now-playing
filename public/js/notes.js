/* Liner notes: the back of the record sleeve, in the pop-up card (js/panes.js).
   Plain ES5 for the iPad 4 (iOS 10). Fetched once per album from /api/notes and kept
   in localStorage, so an album that's been seen before works offline. */
(function () {
  "use strict";
  var NP = window.NP;
  if (!NP || !NP.Panes) return;
  var esc = NP.esc;
  var CACHE = "np.notes.v1";
  var MAX_ALBUMS = 150;

  var el = null, cur = null, curKey = "", visible = false, pending = {}, retryAt = {};

  // Same normalisation as the Worker's albumKey(), so both sides agree on "one album".
  var EDITION = /\s*[(\[]([^)\]]*\b(remaster(ed)?|deluxe|edition|anniversary|expanded|version|mono|stereo|bonus|reissue|special|legacy|collector'?s|super)\b[^)\]]*)[)\]]\s*$/i;
  function cleanAlbum(a) {
    a = String(a || "").replace(/^\s+|\s+$/g, "");
    for (var i = 0; i < 3; i++) a = a.replace(EDITION, "").replace(/\s+$/, "");
    return a.replace(/\s+-\s+(single|ep)$/i, "").replace(/\s+-\s+\d{4}\s+remaster(ed)?$/i, "").replace(/\s+$/, "");
  }
  function norm(s) {
    s = String(s || "").toLowerCase();
    if (s.normalize) s = s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
    return s.replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").replace(/^\s+|\s+$/g, "");
  }
  function keyOf(t) { return norm(t.artist) + "|" + norm(cleanAlbum(t.album)); }

  function readAll() {
    try { return JSON.parse(localStorage.getItem(CACHE) || "{}") || {}; } catch (e) { return {}; }
  }
  function cached(k) { var all = readAll(); return all[k] || null; }
  function store(k, notes) {
    var all = readAll();
    all[k] = { t: new Date().getTime(), notes: notes };
    var keys = [];
    for (var x in all) if (all.hasOwnProperty(x)) keys.push(x);
    if (keys.length > MAX_ALBUMS) {
      keys.sort(function (a, b) { return all[a].t - all[b].t; });
      for (var i = 0; i < keys.length - MAX_ALBUMS; i++) delete all[keys[i]];
    }
    try { localStorage.setItem(CACHE, JSON.stringify(all)); } catch (e) {
      // Storage full: drop the older half and try once more.
      keys.sort(function (a, b) { return all[a].t - all[b].t; });
      for (var j = 0; j < keys.length / 2; j++) delete all[keys[j]];
      try { localStorage.setItem(CACHE, JSON.stringify(all)); } catch (e2) {}
    }
  }

  function fetchNotes(t, k) {
    if (pending[k]) return;
    if (retryAt[k] && new Date().getTime() < retryAt[k]) return;
    pending[k] = true;
    var x = new XMLHttpRequest();
    x.open("GET", "/api/notes?artist=" + encodeURIComponent(t.artist) + "&album=" + encodeURIComponent(t.album), true);
    x.timeout = 30000;
    x.onload = function () {
      pending[k] = false;
      var d = null;
      try { d = JSON.parse(x.responseText); } catch (e) {}
      if (x.status === 200 && d && d.notes) {
        // Partial (a source was down): show it, but ask again later rather than keep it forever.
        if (!d.notes.partial) store(k, d.notes);
        else retryAt[k] = new Date().getTime() + 10 * 60 * 1000;
        if (k === curKey) render(d.notes);
      } else {
        failed(k);
      }
    };
    x.onerror = x.ontimeout = function () { pending[k] = false; failed(k); };
    x.send();
  }

  function failed(k) {
    retryAt[k] = new Date().getTime() + 2 * 60 * 1000;
    if (k === curKey && !cached(k)) render(null, true);
  }

  function list(arr) { return arr && arr.length ? arr.join(", ") : ""; }

  function row(k, v) {
    return v ? '<div class="ln-row"><div class="ln-k">' + esc(k) + '</div><div class="ln-v">' + esc(v) + "</div></div>" : "";
  }

  // Shazam's own fields fill gaps while loading, offline or when MusicBrainz has nothing.
  function render(n, offline) {
    if (!el) return;
    var t = cur;
    if (!t || !t.album) {
      el.innerHTML = '<div class="ln-empty"><div class="ln-emptyhead">Liner notes</div>' +
        "<p>Put a record on. The story behind the album will appear here.</p></div>";
      return;
    }
    n = n || {};
    var year = n.year || (t.released ? String(t.released).slice(0, 4) : "");
    var label = n.label || t.label || "";
    var h = [];
    h.push('<div class="ln-scroll"><div class="ln-sheet">');
    h.push('<div class="ln-top">');
    h.push('<div class="ln-cat"><span>' + esc(label ? label.toUpperCase() : "STEREO") + "</span>" +
      (n.catno ? "<span>" + esc(n.catno) + "</span>" : "<span>33⅓ R.P.M.</span>") + "</div>");
    h.push('<h2 class="ln-title">' + esc(n.album || cleanAlbum(t.album)) + "</h2>");
    h.push('<div class="ln-artist">' + esc(t.artist) + (year ? ' <span class="ln-year">· ' + esc(year) + "</span>" : "") + "</div>");
    h.push('<div class="ln-rule"></div>');
    h.push('<div class="ln-credits">');
    h.push(row("Released", n.date && n.date.length >= 7 ? fmtDate(n.date) : year));
    h.push(row("Label", label));
    h.push(row("Produced by", list(n.producers)));
    h.push(row("Recorded at", list(n.studios)));
    h.push(row("Engineers", list(n.engineers)));
    h.push("</div>");
    if (n.personnel && n.personnel.length) {
      h.push('<div class="ln-personnel"><div class="ln-k">Personnel</div><ul>');
      for (var i = 0; i < n.personnel.length; i++) {
        var p = n.personnel[i];
        h.push("<li><b>" + esc(p.name) + "</b>" + (p.roles && p.roles.length ? " — " + esc(p.roles.join(", ")) : "") + "</li>");
      }
      h.push("</ul></div>");
    }
    h.push("</div>");
    if (n.wiki && n.wiki.paragraphs && n.wiki.paragraphs.length) {
      h.push('<div class="ln-story">');
      for (var j = 0; j < n.wiki.paragraphs.length; j++) h.push("<p>" + esc(n.wiki.paragraphs[j]) + "</p>");
      h.push("</div>");
    } else if (n.v && !n.found) {
      h.push('<div class="ln-note">No sleeve notes in the archives for this one.</div>');
    } else if (!n.v) {
      h.push('<div class="ln-note">' + (offline ? "Couldn’t reach the archives. The notes will load next time this album plays." : "Pulling the sleeve notes from the archives…") + "</div>");
    }
    var src = [];
    if (n.wiki) src.push("Text from Wikipedia, “" + esc(n.wiki.title) + "”, CC BY-SA 4.0");
    if (n.mb) src.push("Credits from MusicBrainz");
    if (src.length) h.push('<div class="ln-src">' + src.join(" · ") + "</div>");
    h.push("</div></div>");
    var keep = el.firstChild && el.firstChild.className === "ln-scroll" && el.getAttribute("data-k") === curKey ? el.firstChild.scrollTop : 0;
    el.setAttribute("data-k", curKey);
    el.innerHTML = h.join("");
    if (keep) el.firstChild.scrollTop = keep;
    if (visible) kick();
  }

  // iOS Safari can build a touch scroller that never scrolls when it was made while its pane
  // was hidden (display:none). Re-applying the overflow once the pane is showing fixes it.
  function kick() {
    var sc = el && el.firstChild;
    if (!sc || sc.className !== "ln-scroll") return;
    sc.style.overflowY = "hidden";
    setTimeout(function () { sc.style.overflowY = ""; }, 30);
  }

  var MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  function fmtDate(d) {
    var p = String(d).split("-");
    var m = MONTHS[parseInt(p[1], 10) - 1];
    if (!m) return p[0];
    return (p[2] ? parseInt(p[2], 10) + " " : "") + m + " " + p[0];
  }

  NP.Panes.register("notes", {
    label: "Notes",
    order: 0,
    mount: function (e) { el = e; render(); },
    track: function (v) {
      var t = v.track;
      if (!t || !t.album || !t.artist) {
        // Keep the last album's notes up while idle; clear only if there never was one.
        if (!cur) render();
        return;
      }
      var k = keyOf(t);
      if (k === curKey) return;
      curKey = k;
      cur = t;
      var c = cached(k);
      render(c ? c.notes : null);
      // Fetch for every new album, even when the card is closed, so it's ready offline.
      if (!c) fetchNotes(t, k);
    },
    show: function () {
      visible = true;
      kick();
      if (cur && !cached(curKey)) fetchNotes(cur, curKey);
    },
    hide: function () { visible = false; }
  });
})();
