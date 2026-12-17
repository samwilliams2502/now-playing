/* The Listening Log. ES5, so it opens on every device in the house. */
(function () {
  "use strict";
  var esc = NP.esc, pad2 = NP.pad2, hhmm = NP.hhmm;
  var DAY = 86400000;
  var state = { plays: [], fromServer: false, days: 30, shown: 60, armed: null };
  var DOW = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];
  var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  function get(url, cb) {
    var x = new XMLHttpRequest();
    x.open("GET", url + "&_=" + new Date().getTime(), true);
    x.onload = function () { var d = null; try { d = JSON.parse(x.responseText); } catch (e) {} cb(x.status === 200 ? d : null); };
    x.onerror = function () { cb(null); };
    x.send();
  }
  function post(url, body, cb) {
    var x = new XMLHttpRequest();
    x.open("POST", url, true);
    x.setRequestHeader("Content-Type", "application/json");
    x.onload = function () { cb(x.status === 200); };
    x.onerror = function () { cb(false); };
    x.send(JSON.stringify(body));
  }

  function startOfDay(t) { var d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); }
  // A play still on the turntable has no length yet: count it up to now (max 30 min).
  function secs(p, i) {
    if (p.sec != null) return p.sec;
    return i === 0 ? Math.max(0, Math.min(1800, (new Date().getTime() - p.t) / 1000)) : 0;
  }
  function fmtDur(s) {
    s = Math.round(s);
    return Math.floor(s / 60) + ":" + pad2(s % 60);
  }
  function fmtHours(s) {
    var h = s / 3600;
    return h >= 10 ? Math.round(h) : (Math.round(h * 10) / 10);
  }

  function inRange(days) {
    if (!days) return state.plays;
    var from = startOfDay(new Date().getTime()) - (days - 1) * DAY, out = [];
    for (var i = 0; i < state.plays.length; i++) if (state.plays[i].t >= from) out.push(state.plays[i]);
    return out;
  }

  function top(list, keyFn, labelFn, n) {
    var map = {}, order = [];
    for (var i = 0; i < list.length; i++) {
      var k = keyFn(list[i]);
      if (!k) continue;
      if (!map[k]) { map[k] = { n: 0, sec: 0, p: list[i] }; order.push(k); }
      map[k].n++;
      map[k].sec += list[i]._sec;
      if (!map[k].p.art && list[i].art) map[k].p = list[i];
    }
    order.sort(function (a, b) { return map[b].n - map[a].n || map[b].sec - map[a].sec; });
    var out = [];
    for (var j = 0; j < Math.min(n, order.length); j++) out.push(map[order[j]]);
    return out;
  }

  function rankHTML(rows, kind) {
    if (!rows.length) return '<p class="note">Nothing yet.</p>';
    var max = rows[0].n, h = ['<ol class="rank">'];
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i], p = r.p, title, sub;
      if (kind === "artist") { title = p.artist; sub = null; }
      else if (kind === "album") { title = p.album; sub = p.artist; }
      else { title = p.title; sub = p.artist; }
      var art = kind !== "artist" ? (p.art ? '<img src="' + esc(p.art.replace("1000x1000", "200x200")) + '" alt="">' : '<div class="noart"></div>') : "";
      h.push('<li><span class="no">' + pad2(i + 1) + "</span>" + art + '<div class="what"><b>' + esc(title) + "</b>" +
        (sub ? "<i>" + esc(sub) + "</i>" : "") +
        '<div class="meter"><span style="width:' + Math.max(4, Math.round((r.n / max) * 100)) + '%"></span></div></div>' +
        '<span class="ct">' + r.n + (r.n === 1 ? " play" : " plays") + "</span></li>");
    }
    h.push("</ol>");
    return h.join("");
  }

  function daysHTML() {
    var today = startOfDay(new Date().getTime()), counts = [], max = 0, i, j;
    for (i = 13; i >= 0; i--) counts.push({ t: today - i * DAY, n: 0 });
    for (j = 0; j < state.plays.length; j++) {
      var idx = 13 - Math.floor((today - startOfDay(state.plays[j].t)) / DAY);
      if (idx >= 0 && idx < 14) counts[idx].n++;
    }
    for (i = 0; i < 14; i++) if (counts[i].n > max) max = counts[i].n;
    var bars = [], labels = [], table = ["<table class=\"sr\"><tr><th>Day</th><th>Plays</th></tr>"], peakDone = false;
    for (i = 0; i < 14; i++) {
      var c = counts[i], d = new Date(c.t);
      var hPct = max ? (c.n / max) * 100 : 0;
      var peak = !peakDone && c.n === max && max > 0;
      if (peak) peakDone = true;
      bars.push('<div class="day' + (i === 13 ? " today" : "") + (peak ? " peak" : "") + '" data-i="' + i + '">' +
        '<span class="val" style="bottom:calc(' + hPct + '% + 4px)">' + c.n + "</span>" +
        '<div class="bar" style="height:' + hPct + '%"></div></div>');
      labels.push("<span>" + (i === 13 ? "TODAY" : i % 2 === 1 ? d.getDate() : "") + "</span>");
      table.push("<tr><td>" + d.toDateString() + "</td><td>" + c.n + "</td></tr>");
    }
    table.push("</table>");
    return '<div class="days" id="days">' + bars.join("") + '</div><div class="daylabels">' + labels.join("") + "</div>" + table.join("");
  }

  function ledgerHTML() {
    var h = [], lastDay = null, list = state.plays.slice(0, state.shown);
    if (!list.length) return "";
    for (var i = 0; i < list.length; i++) {
      var p = list[i], day = startOfDay(p.t);
      if (day !== lastDay) {
        lastDay = day;
        var d = new Date(day), isToday = day === startOfDay(new Date().getTime());
        h.push('<div class="ledger-day">' + (isToday ? "Today" : DOW[d.getDay()]) + " &middot; " + d.getDate() + " " + MONTHS[d.getMonth()] + " " + d.getFullYear() + "</div>");
      }
      h.push('<div class="entry"><span class="tm">' + hhmm(p.t) + '</span><span class="tt"><b>' + esc(p.title) + "</b> <span>&mdash; " + esc(p.artist) +
        (p.album ? ", <i>" + esc(p.album) + "</i>" : "") + "</span>" + (p.src === "audiotag" ? '<span class="src">AUDIOTAG</span>' : "") + "</span>" +
        '<span class="du">' + (p._sec ? fmtDur(p._sec) : "&ndash;") + "</span>" +
        (state.fromServer && p.id ? '<button type="button" class="del" data-id="' + p.id + '">' + (state.armed === p.id ? "DELETE?" : "&times;") + "</button>" : "") +
        "</div>");
    }
    if (state.plays.length > state.shown) h.push('<button type="button" class="more" id="more">Show more</button>');
    return h.join("");
  }

  function render() {
    var body = document.getElementById("body");
    var all = state.plays;
    for (var i = 0; i < all.length; i++) all[i]._sec = secs(all[i], i);
    if (!all.length) {
      body.innerHTML = '<p class="empty">Nothing in the log yet. Put a record on.</p>' + sourceNote();
      return;
    }
    var range = inRange(state.days), totalSec = 0, artists = {}, nArtists = 0;
    for (var j = 0; j < range.length; j++) {
      totalSec += range[j]._sec;
      if (range[j].artist && !artists[range[j].artist]) { artists[range[j].artist] = 1; nArtists++; }
    }
    var rangeName = state.days ? "last " + state.days + " days" : "all time";
    var first = all[all.length - 1];
    body.innerHTML =
      '<div class="tiles">' +
      tile(range.length, "Plays, " + rangeName) +
      tile(totalSec < 3600 ? Math.round(totalSec / 60) + "<small> min</small>" : fmtHours(totalSec) + "<small> h</small>", "On the platter") +
      tile(nArtists, "Artists") +
      tile(all.length, "Plays since " + new Date(first.t).getDate() + " " + MONTHS[new Date(first.t).getMonth()]) +
      "</div>" +
      '<div class="cols">' +
      '<div class="col"><h2>Fourteen days</h2><div class="eyebrow">Plays per day</div>' + daysHTML() + "</div>" +
      '<div class="col"><h2>Most played artists</h2><div class="eyebrow">' + rangeName + "</div>" +
      rankHTML(top(range, function (p) { return p.artist; }, null, 6), "artist") + "</div>" +
      "</div>" +
      '<div class="cols">' +
      '<div class="col"><h2>Most played albums</h2><div class="eyebrow">' + rangeName + "</div>" +
      rankHTML(top(range, function (p) { return p.album ? p.artist + "\u0000" + p.album : null; }, null, 6), "album") + "</div>" +
      '<div class="col"><h2>Most played tracks</h2><div class="eyebrow">' + rangeName + "</div>" +
      rankHTML(top(range, function (p) { return p.key; }, null, 6), "track") + "</div>" +
      "</div>" +
      "<h2>The ledger</h2><div class=\"eyebrow\">Every play, newest first</div>" + ledgerHTML() + sourceNote();
  }

  function tile(n, label) { return '<div class="tile"><div class="n">' + n + '</div><div class="l">' + label + "</div></div>"; }
  function sourceNote() {
    return '<p class="note">' + (state.fromServer
      ? "Kept on Cloudflare, so every screen sees the same log."
      : "Showing the log kept on this device (the server log isn't reachable).") + "</p>";
  }

  document.getElementById("ranges").addEventListener("click", function (e) {
    var b = e.target;
    if (b.tagName !== "BUTTON") return;
    state.days = parseInt(b.getAttribute("data-days"), 10);
    var bs = this.querySelectorAll("button");
    for (var i = 0; i < bs.length; i++) bs[i].className = bs[i] === b ? "on" : "";
    render();
  });
  document.getElementById("body").addEventListener("click", function (e) {
    var t = e.target;
    if (t.id === "more") { state.shown += 100; render(); return; }
    if (t.className.indexOf("del") === 0) {
      var id = parseInt(t.getAttribute("data-id"), 10);
      if (state.armed !== id) { state.armed = id; render(); return; }
      post("/api/plays/delete", { id: id }, function (ok) { state.armed = null; if (ok) load(); });
      return;
    }
    var day = t.className === "bar" || t.className === "val" ? t.parentNode : t;
    if (day.className && day.className.indexOf("day") === 0) {
      var ds = document.querySelectorAll(".day");
      for (var i = 0; i < ds.length; i++) ds[i].className = ds[i].className.replace(" sel", "");
      day.className += " sel";
    }
  });

  function load() {
    get("/api/plays?limit=5000", function (d) {
      if (d && d.plays) { state.plays = d.plays; state.fromServer = true; }
      else {
        var local = NP.localLog.all().slice().reverse();
        state.plays = local; state.fromServer = false;
      }
      render();
    });
  }
  load();
})();
