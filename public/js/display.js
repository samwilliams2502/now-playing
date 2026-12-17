/* Now Playing display. Plain ES5 on purpose: the iPad 4 second screen runs iOS 10.
   Used by the listener (index.html) and the second screen (screen.html).

   var d = new NP.Display(document.getElementById("np"));
   d.update({ state, track, since, playId, signal, searching });
     state: "off" | "idle" | "listening" | "playing" | "unknown"
   d.setLevel(vuDb)   // -20..+3, or null for a resting needle
   d.setPlays(plays)  // today's plays, for the dial
*/
(function () {
  "use strict";
  var NP = (window.NP = window.NP || {});
  var SVGNS = "http://www.w3.org/2000/svg";

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  NP.esc = esc;
  function $(root, sel) { return root.querySelector(sel); }
  function pad2(n) { return (n < 10 ? "0" : "") + n; }
  NP.pad2 = pad2;
  function hhmm(t) { var d = new Date(t); return pad2(d.getHours()) + ":" + pad2(d.getMinutes()); }
  NP.hhmm = hhmm;
  function hash(s) {
    var h = 0; s = String(s || "");
    for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
    return Math.abs(h);
  }
  var now = Date.now || function () { return new Date().getTime(); };
  var raf = window.requestAnimationFrame || window.webkitRequestAnimationFrame || function (f) { return setTimeout(function () { f(now()); }, 33); };

  // Record-label stocks, the way a label pressed in one or two colours.
  var LABELS = [
    { bg: "#d8661c", ink: "#2a180d", ring: "#a9480f" },
    { bg: "#e2a52a", ink: "#2a180d", ring: "#b37c14" },
    { bg: "#7a7a2e", ink: "#f4e9d0", ring: "#5a5a1f" },
    { bg: "#efe2c2", ink: "#5a321b", ring: "#c9b48a" },
    { bg: "#7e2414", ink: "#f1d9b0", ring: "#5c180c" },
    { bg: "#2f6b6a", ink: "#f1e2c0", ring: "#1f4c4b" }
  ];

  // ---------- SVG builders ----------
  function recordSVG() {
    var g = [];
    g.push('<svg xmlns="' + SVGNS + '" viewBox="-500 -500 1000 1000">');
    g.push('<defs><path id="np-arc-top" d="M -132 0 A 132 132 0 0 1 132 0"/><path id="np-arc-bot" d="M -146 0 A 146 146 0 0 0 146 0"/>' +
      '<radialGradient id="np-lbl-shade" cx="50%" cy="45%" r="55%"><stop offset="70%" stop-color="#000" stop-opacity="0"/><stop offset="100%" stop-color="#000" stop-opacity=".22"/></radialGradient></defs>');
    g.push('<circle r="499" fill="#121010"/>');
    // grooves
    for (var r = 178, i = 0; r < 484; r += 2.7, i++) {
      g.push('<circle r="' + r.toFixed(1) + '" fill="none" stroke="' + (i % 3 === 0 ? "rgba(255,255,255,.045)" : "rgba(0,0,0,.35)") + '" stroke-width="1"/>');
    }
    // the dull bands between tracks
    var bands = [236, 298, 356, 404, 448];
    for (var b = 0; b < bands.length; b++) {
      g.push('<circle r="' + bands[b] + '" fill="none" stroke="#1b1716" stroke-width="5"/>');
      g.push('<circle r="' + (bands[b] + 3) + '" fill="none" stroke="rgba(255,255,255,.07)" stroke-width="1"/>');
    }
    g.push('<circle r="490" fill="none" stroke="#1c1817" stroke-width="12"/>');
    g.push('<circle r="497.5" fill="none" stroke="#3a3331" stroke-width="2"/>');
    g.push('<circle r="176" fill="none" stroke="#1d1918" stroke-width="10"/>');
    // the label
    g.push('<g class="np-label">');
    g.push('<circle class="lbl-bg" r="168" fill="#d8661c"/>');
    g.push('<circle class="lbl-ring" r="160" fill="none" stroke="#a9480f" stroke-width="2"/>');
    g.push('<circle class="lbl-ring" r="104" fill="none" stroke="#a9480f" stroke-width="1.5"/>');
    // the label company's stripes
    g.push('<g class="lbl-stripes" transform="translate(0,-62)">' +
      '<path d="M -70 12 A 70 70 0 0 1 70 12" fill="none" stroke="#5a321b" stroke-width="7"/>' +
      '<path d="M -58 12 A 58 58 0 0 1 58 12" fill="none" stroke="#b5441a" stroke-width="7"/>' +
      '<path d="M -46 12 A 46 46 0 0 1 46 12" fill="none" stroke="#f4e9d0" stroke-width="7"/></g>');
    g.push('<text class="lbl-ink lbl-title" font-family="NP Panel, Helvetica, sans-serif" font-size="17" letter-spacing="3.2" text-anchor="middle"><textPath href="#np-arc-top" xlink:href="#np-arc-top" startOffset="50%"></textPath></text>');
    g.push('<text class="lbl-ink lbl-artist" font-family="NP Display, Georgia, serif" font-style="italic" font-weight="500" font-size="25" text-anchor="middle"><textPath href="#np-arc-bot" xlink:href="#np-arc-bot" startOffset="50%"></textPath></text>');
    g.push('<text class="lbl-ink lbl-rpm" x="-62" y="8" font-family="NP Display, Georgia, serif" font-weight="900" font-size="30" text-anchor="middle">33⅓</text>');
    g.push('<text class="lbl-ink lbl-stereo" x="66" y="5" font-family="NP Panel, Helvetica, sans-serif" font-size="11" letter-spacing="2.5" text-anchor="middle">STEREO</text>');
    g.push('<text class="lbl-ink lbl-cat" x="0" y="52" font-family="NP Panel, Helvetica, sans-serif" font-size="10" letter-spacing="3" text-anchor="middle"></text>');
    g.push('<text class="lbl-ink lbl-side" x="0" y="78" font-family="NP Display, Georgia, serif" font-weight="900" font-size="24" text-anchor="middle"></text>');
    g.push('<circle r="168" fill="url(#np-lbl-shade)"/>');
    g.push('</g>');
    // A 7" single's big centre hole with a yellow three-spoke 45 adapter in it
    g.push('<g class="np-45" style="display:none">' +
      '<circle r="62" fill="#1a1512"/><circle r="62" fill="none" stroke="rgba(0,0,0,.5)" stroke-width="3"/>' +
      '<path d="M 0 -60 L 14 -20 L 52 30 L 18 22 L -18 22 L -52 30 L -14 -20 Z" fill="#e2a52a" stroke="#b37c14" stroke-width="2" stroke-linejoin="round"/>' +
      '<circle r="26" fill="#e2a52a" stroke="#b37c14" stroke-width="2"/>' +
      '<circle r="62" fill="none" stroke="#e2a52a" stroke-width="5" stroke-dasharray="30 35"/></g>');
    g.push('<circle r="9" fill="#cdb88e"/><circle r="9" fill="none" stroke="rgba(0,0,0,.4)" stroke-width="2"/>');
    g.push("</svg>");
    return g.join("");
  }

  function armSVG() {
    return '<svg xmlns="' + SVGNS + '" viewBox="0 0 200 1000">' +
      '<defs><linearGradient id="np-chrome" x1="0" x2="1" y1="0" y2="0">' +
      '<stop offset="0" stop-color="#6e6a63"/><stop offset=".35" stop-color="#f4f1ea"/><stop offset=".55" stop-color="#c9c5bc"/><stop offset="1" stop-color="#5c5852"/></linearGradient>' +
      '<linearGradient id="np-weight" x1="0" x2="1" y1="0" y2="0"><stop offset="0" stop-color="#1c1a18"/><stop offset=".4" stop-color="#58544e"/><stop offset="1" stop-color="#151311"/></linearGradient></defs>' +
      // shadow cast on the record
      '<rect x="102" y="150" width="12" height="720" rx="6" fill="rgba(0,0,0,.28)" transform="translate(9,10)"/>' +
      // counterweight
      '<rect x="70" y="6" width="60" height="74" rx="9" fill="url(#np-weight)"/>' +
      '<rect x="70" y="24" width="60" height="2" fill="rgba(255,255,255,.18)"/><rect x="70" y="40" width="60" height="2" fill="rgba(255,255,255,.18)"/><rect x="70" y="56" width="60" height="2" fill="rgba(255,255,255,.18)"/>' +
      '<rect x="92" y="78" width="16" height="64" fill="url(#np-chrome)"/>' +
      // the arm
      '<rect x="94" y="140" width="12" height="725" rx="6" fill="url(#np-chrome)"/>' +
      // headshell + cartridge, angled like the real thing
      '<g transform="rotate(20 100 862)">' +
      '<rect x="95" y="850" width="10" height="26" fill="url(#np-chrome)"/>' +
      '<path d="M 82 872 L 118 872 L 116 968 L 84 968 Z" fill="#2a2724"/>' +
      '<path d="M 118 884 L 146 880 L 146 888 L 118 894 Z" fill="url(#np-chrome)"/>' +
      '<rect x="86" y="928" width="28" height="34" rx="2" fill="#b5441a"/>' +
      '<rect x="86" y="928" width="28" height="5" fill="rgba(255,255,255,.25)"/>' +
      '</g>' +
      // pivot cap
      '<circle cx="100" cy="140" r="22" fill="url(#np-chrome)"/><circle cx="100" cy="140" r="8" fill="#3a3632"/>' +
      '</svg>';
  }

  function armBaseSVG() {
    return '<svg xmlns="' + SVGNS + '" viewBox="0 0 200 1000">' +
      '<circle cx="104" cy="148" r="84" fill="rgba(40,20,5,.25)"/>' +
      '<circle cx="100" cy="140" r="80" fill="#2a2724"/>' +
      '<circle cx="100" cy="140" r="74" fill="none" stroke="#5a5650" stroke-width="3"/>' +
      '<circle cx="100" cy="140" r="46" fill="#3d3935"/>' +
      '<circle cx="100" cy="140" r="46" fill="none" stroke="rgba(255,255,255,.18)" stroke-width="2"/>' +
      '</svg>';
  }

  function restSVG() {
    return '<svg xmlns="' + SVGNS + '" viewBox="0 0 100 180">' +
      '<ellipse cx="54" cy="150" rx="36" ry="12" fill="rgba(40,20,5,.3)"/>' +
      '<rect x="40" y="60" width="20" height="92" fill="#2a2724"/>' +
      '<path d="M 22 40 L 22 66 Q 50 84 78 66 L 78 40 L 68 40 L 68 58 Q 50 70 32 58 L 32 40 Z" fill="#3d3935"/>' +
      '<ellipse cx="50" cy="152" rx="30" ry="10" fill="#2a2724"/>' +
      '</svg>';
  }

  // The plain house sleeve, for when there's no cover to show.
  function houseSVG() {
    return '<svg xmlns="' + SVGNS + '" viewBox="0 0 1000 1000" preserveAspectRatio="xMidYMid slice">' +
      '<rect width="1000" height="1000" fill="#dccaa3"/>' +
      '<circle cx="500" cy="520" r="300" fill="#cfbb90"/>' +
      '<circle cx="500" cy="520" r="300" fill="none" stroke="#5a321b" stroke-width="3"/>' +
      '<circle cx="500" cy="520" r="286" fill="none" stroke="#5a321b" stroke-width="1"/>' +
      '<path d="M -20 230 L 1020 230" stroke="#5a321b" stroke-width="22"/>' +
      '<path d="M -20 262 L 1020 262" stroke="#b5441a" stroke-width="22"/>' +
      '<path d="M -20 294 L 1020 294" stroke="#d8661c" stroke-width="22"/>' +
      '<path d="M -20 326 L 1020 326" stroke="#e2a52a" stroke-width="22"/>' +
      '<text x="70" y="140" font-family="NP Display, Georgia, serif" font-weight="900" font-size="92" fill="#2a180d" letter-spacing="-1">High Fidelity</text>' +
      '<text x="74" y="186" font-family="NP Panel, Helvetica, sans-serif" font-size="20" letter-spacing="9" fill="#5a321b">STEREO · 33⅓ R.P.M.</text>' +
      '<text x="500" y="560" font-family="NP Display, Georgia, serif" font-style="italic" font-weight="500" font-size="54" fill="#5a321b" text-anchor="middle">this side up</text>' +
      '<text x="930" y="940" font-family="NP Panel, Helvetica, sans-serif" font-size="16" letter-spacing="6" fill="#5a321b" text-anchor="end">PLAY WITH CARE</text>' +
      '</svg>';
  }

  function vuSVG() {
    var cx = 150, cy = 205, R = 150;
    var marks = [-20, -10, -7, -5, -3, -2, -1, 0, 1, 2, 3];
    var s = ['<svg xmlns="' + SVGNS + '" viewBox="0 0 300 178">'];
    s.push('<defs><radialGradient id="np-vu-face" cx="50%" cy="100%" r="110%"><stop offset="0" stop-color="#fff3cf"/><stop offset=".55" stop-color="#f2d995"/><stop offset="1" stop-color="#c89a4a"/></radialGradient></defs>');
    s.push('<rect width="300" height="178" fill="url(#np-vu-face)"/>');
    function pt(a, r) { var rad = a * Math.PI / 180; return [cx + r * Math.sin(rad), cy - r * Math.cos(rad)]; }
    function arc(a0, a1, r) {
      var p0 = pt(a0, r), p1 = pt(a1, r);
      return "M " + p0[0].toFixed(1) + " " + p0[1].toFixed(1) + " A " + r + " " + r + " 0 0 1 " + p1[0].toFixed(1) + " " + p1[1].toFixed(1);
    }
    s.push('<path d="' + arc(-46, vuAngle(0), R - 22) + '" fill="none" stroke="#2a180d" stroke-width="1.6"/>');
    s.push('<path d="' + arc(vuAngle(0), 46, R - 22) + '" fill="none" stroke="#b3261a" stroke-width="7"/>');
    for (var i = 0; i < marks.length; i++) {
      var a = vuAngle(marks[i]);
      var p0 = pt(a, R - 22), p1 = pt(a, R - (marks[i] === 0 || marks[i] === -20 ? 8 : 12)), pl = pt(a, R + 2);
      var red = marks[i] > 0;
      s.push('<line x1="' + p0[0].toFixed(1) + '" y1="' + p0[1].toFixed(1) + '" x2="' + p1[0].toFixed(1) + '" y2="' + p1[1].toFixed(1) + '" stroke="' + (red ? "#b3261a" : "#2a180d") + '" stroke-width="2"/>');
      if ([-20, -10, -5, -3, 0, 3].indexOf(marks[i]) >= 0) s.push('<text x="' + pl[0].toFixed(1) + '" y="' + (pl[1] + 4).toFixed(1) + '" font-family="NP Panel, Helvetica, sans-serif" font-size="11" fill="' + (red ? "#b3261a" : "#2a180d") + '" text-anchor="middle">' + Math.abs(marks[i]) + "</text>");
    }
    s.push('<text x="22" y="44" font-family="NP Panel, Helvetica, sans-serif" font-size="13" fill="#2a180d">−</text>');
    s.push('<text x="270" y="44" font-family="NP Panel, Helvetica, sans-serif" font-size="13" fill="#b3261a">+</text>');
    s.push('<text x="150" y="128" font-family="NP Display, Georgia, serif" font-weight="900" font-size="34" fill="#2a180d" text-anchor="middle">VU</text>');
    s.push('<g class="np-needle"><line x1="' + cx + '" y1="' + cy + '" x2="' + cx + '" y2="' + (cy - R - 6) + '" stroke="#1a0f08" stroke-width="2.2"/></g>');
    s.push('<rect x="0" y="150" width="300" height="28" fill="#2a2724"/>');
    s.push('<text x="150" y="169" font-family="NP Panel, Helvetica, sans-serif" font-size="9" letter-spacing="3" fill="#c9c5bb" text-anchor="middle">SIGNAL LEVEL</text>');
    s.push('<rect width="300" height="178" fill="none" stroke="rgba(0,0,0,.35)" stroke-width="6"/>');
    s.push("</svg>");
    return s.join("");
  }
  // VU scales are linear in voltage, so the marks bunch up at the bottom.
  function vuAngle(vu) {
    var a = Math.pow(10, vu / 20), lo = Math.pow(10, -20 / 20), hi = Math.pow(10, 3 / 20);
    return -46 + 92 * (a - lo) / (hi - lo);
  }

  // A tuning dial whose "frequencies" are the hours of the day.
  function dialSVG() {
    var s = ['<svg xmlns="' + SVGNS + '" viewBox="0 0 1000 100" preserveAspectRatio="none">'];
    for (var h = 0; h <= 24; h++) {
      var x = 40 + h * (920 / 24);
      var major = h % 3 === 0;
      s.push('<line x1="' + x.toFixed(1) + '" y1="16" x2="' + x.toFixed(1) + '" y2="' + (major ? 34 : 26) + '" stroke="#ffb54a" stroke-opacity="' + (major ? ".9" : ".5") + '" stroke-width="' + (major ? 2.4 : 1.4) + '" vector-effect="non-scaling-stroke"/>');
    }
    s.push('<line x1="40" y1="16" x2="960" y2="16" stroke="#ffb54a" stroke-opacity=".5" stroke-width="1" vector-effect="non-scaling-stroke"/>');
    s.push('<g class="np-dial-dots"></g>');
    s.push('<g class="np-pointer"><rect x="-2.5" y="6" width="5" height="62" fill="#ff4a1c"/><rect x="-7" y="6" width="14" height="62" fill="#ff4a1c" opacity=".22"/></g>');
    s.push("</svg>");
    return s.join("");
  }

  function stripesSVG(w, h) {
    var vh = h / 100;
    var sw = 1.25 * vh, gap = 0.5 * vh, x0 = 3 * vh, y0 = 3 * vh, R0 = 10 * vh;
    var cols = ["#5a321b", "#b5441a", "#d8661c", "#e2a52a"];
    var s = ['<svg xmlns="' + SVGNS + '" width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + " " + h + '">'];
    for (var i = 0; i < 4; i++) {
      var o = i * (sw + gap) + sw / 2;
      var x = x0 + o, y = y0 + o, R = R0 - o;
      s.push('<path d="M ' + (w + 10) + " " + y + " L " + (x + R) + " " + y + " A " + R + " " + R + " 0 0 0 " + x + " " + (y + R) +
        " L " + x + " " + (h + 10) + '" fill="none" stroke="' + cols[i] + '" stroke-width="' + sw + '"/>');
    }
    s.push("</svg>");
    return s.join("");
  }

  // ---------- the display ----------
  function Display(root, opts) {
    this.opts = opts || {};
    this.root = root;
    root.className = "np state-off";
    root.innerHTML =
      '<div class="np-stripes"></div>' +
      '<div class="np-stage">' +
      '<div class="np-deck">' +
      '<div class="np-disc-wrap"><div class="np-disc">' + recordSVG() + '</div><div class="np-sheen"></div></div>' +
      '<div class="np-sleeve"><div class="np-house on">' + houseSVG() + '</div><img class="a" alt=""><img class="b" alt=""><div class="np-wear"></div></div>' +
      '<div class="np-rest">' + restSVG() + '</div>' +
      '<div class="np-speed"><span class="np-speed-l">Speed</span><div class="np-speed-sw">' +
      '<button type="button" class="np-sp" data-rpm="33">33</button><button type="button" class="np-sp" data-rpm="45">45</button></div></div>' +
      '<div class="np-arm-base">' + armBaseSVG() + '</div>' +
      '<div class="np-arm">' + armSVG() + '</div>' +
      "</div>" +
      '<div class="np-info np-fade">' +
      '<div class="np-kicker"><span class="dot"></span><span class="k-text"></span></div>' +
      '<h1 class="np-title"></h1>' +
      '<div class="np-artist"></div>' +
      '<div class="np-rule"></div>' +
      '<div class="np-meta"></div>' +
      "</div>" +
      '<div class="np-spine"></div>' +
      "</div>" +
      '<div class="np-panel">' +
      '<div class="np-wood"></div>' +
      '<div class="np-face">' +
      '<div class="np-vu">' + vuSVG() + "</div>" +
      '<div class="np-lamps">' +
      '<div class="np-lamp l-signal"><i></i><span class="np-engr">Signal</span></div>' +
      '<div class="np-lamp blink l-search"><i></i><span class="np-engr">Search</span></div>' +
      '<div class="np-lamp red l-lock"><i></i><span class="np-engr">Locked</span></div>' +
      "</div>" +
      '<div class="np-dial"><div class="np-dial-glow"></div>' + dialSVG() +
      '<div class="np-dial-text"></div><div class="np-glass"></div></div>' +
      '<div class="np-bank">' +
      '<div class="np-group np-group-show"><div class="np-engr np-group-l">Display</div><div class="np-keys">' +
      '<button class="np-key np-logkey" type="button"><i class="none"></i><span>Log</span></button></div></div>' +
      "</div>" +
      "</div>" +
      '<div class="np-wood"></div>' +
      "</div>";

    this.el = {
      stripes: $(root, ".np-stripes"),
      disc: $(root, ".np-disc"),
      arm: $(root, ".np-arm"),
      sleeve: $(root, ".np-sleeve"),
      house: $(root, ".np-house"),
      imgA: $(root, ".np-sleeve img.a"),
      imgB: $(root, ".np-sleeve img.b"),
      info: $(root, ".np-info"),
      kicker: $(root, ".k-text"),
      title: $(root, ".np-title"),
      artist: $(root, ".np-artist"),
      meta: $(root, ".np-meta"),
      spine: $(root, ".np-spine"),
      needle: $(root, ".np-needle"),
      lSignal: $(root, ".l-signal"),
      lSearch: $(root, ".l-search"),
      lLock: $(root, ".l-lock"),
      pointer: $(root, ".np-pointer"),
      dots: $(root, ".np-dial-dots"),
      dialText: $(root, ".np-dial-text"),
      key: $(root, ".np-logkey"),
      label: $(root, ".np-label")
    };
    this.s = { state: "off", track: null, since: null, playId: null, signal: false, searching: false };
    this.textKey = "";
    this.artKey = "";
    this.angle = Math.random() * 360;
    this.omega = 0;
    this.vuTarget = -20;
    this.vu = -20;
    this.plays = [];
    this.lastFrame = 0;
    this.running = false;
    this.rpm = 33;
    try { if (localStorage.getItem("np.rpm") === "45") this.rpm = 45; } catch (e) {}

    var self = this;
    this.drawStripes();
    window.addEventListener("resize", function () { self.drawStripes(); self.fitTitle(); });
    window.addEventListener("orientationchange", function () { setTimeout(function () { self.drawStripes(); self.fitTitle(); }, 300); });
    this.el.key.addEventListener("click", function (e) { e.stopPropagation(); if (self.onLog) self.onLog(); });
    $(root, ".np-deck").addEventListener("click", function (e) {
      e.stopPropagation();
      if (self.dragged) { self.dragged = false; return; }
      if (self.onRecordTap) self.onRecordTap();
    });
    var sp = root.querySelectorAll(".np-sp");
    for (var q = 0; q < sp.length; q++) sp[q].addEventListener("click", function (e) {
      e.stopPropagation();
      self.setRpm(this.getAttribute("data-rpm") === "45" ? 45 : 33);
    });
    this.setRpm(this.rpm, true);
    this.armDrag();
    this.tickClock();
    setInterval(function () { self.tickClock(); }, 20000);
    this.render(true);
  }

  // 33⅓ or 45: the spin rate, the label (a 7" single gets the big hole and a 45 adapter) and the spine.
  Display.prototype.setRpm = function (rpm, quiet) {
    this.rpm = rpm === 45 ? 45 : 33;
    var is45 = this.rpm === 45, root = this.root, lab = this.el.label;
    try { localStorage.setItem("np.rpm", String(this.rpm)); } catch (e) {}
    var sp = root.querySelectorAll(".np-sp");
    for (var i = 0; i < sp.length; i++) sp[i].className = "np-sp" + (sp[i].getAttribute("data-rpm") === String(this.rpm) ? " on" : "");
    root.querySelector(".np-45").style.display = is45 ? "" : "none";
    lab.querySelector(".lbl-stripes").style.display = is45 ? "none" : "";
    var r = lab.querySelector(".lbl-rpm");
    r.textContent = is45 ? "45" : "33⅓";
    r.setAttribute("x", is45 ? "-104" : "-62");
    r.setAttribute("y", is45 ? "10" : "8");
    lab.querySelector(".lbl-stereo").setAttribute("x", is45 ? "104" : "66");
    lab.querySelector(".lbl-cat").setAttribute("y", is45 ? "92" : "52");
    if (!quiet) { this.textKey = null; this.render(false); }
  };

  // Swipe the tonearm onto the record to start a search, like dropping the needle.
  Display.prototype.armDrag = function () {
    var self = this, arm = this.el.arm, base = this.root.querySelector(".np-arm-base");
    var dragging = false, angle = 0, startAngle = 0, moved = false;
    function point(e) {
      var t = e.touches && e.touches.length ? e.touches[0] : e.changedTouches && e.changedTouches.length ? e.changedTouches[0] : e;
      return { x: t.clientX, y: t.clientY };
    }
    function angleAt(p) {
      var r = base.getBoundingClientRect();
      var px = r.left + r.width * 0.5, py = r.top + r.height * 0.14;
      var a = Math.atan2(-(p.x - px), p.y - py) * 180 / Math.PI;
      return Math.max(0, Math.min(32, a));
    }
    function set(a) {
      var tf = "rotate(" + a.toFixed(1) + "deg)";
      arm.style.webkitTransform = tf;
      arm.style.transform = tf;
    }
    function down(e) {
      dragging = true; moved = false;
      startAngle = angle = self.spinning() ? 23.5 : 0;
      arm.style.webkitTransition = "none"; arm.style.transition = "none";
      e.stopPropagation();
    }
    function move(e) {
      if (!dragging) return;
      angle = angleAt(point(e));
      if (Math.abs(angle - startAngle) > 3) moved = true;
      set(angle);
      if (e.cancelable) e.preventDefault();
    }
    function up() {
      if (!dragging) return;
      dragging = false;
      arm.style.webkitTransition = ""; arm.style.transition = "";
      arm.style.webkitTransform = ""; arm.style.transform = "";
      if (!moved) return;
      self.dragged = true;
      setTimeout(function () { self.dragged = false; }, 400);
      if (angle > 14 && startAngle < 14 && self.onArmDrop) {
        arm.className = "np-arm on";
        self.onArmDrop();
      } else if (angle < 8 && startAngle > 14 && self.onArmLift) {
        self.onArmLift();
      } else {
        self.render(false);
      }
    }
    arm.addEventListener("touchstart", down, false);
    arm.addEventListener("mousedown", down, false);
    document.addEventListener("touchmove", move, { passive: false });
    document.addEventListener("mousemove", move, false);
    document.addEventListener("touchend", up, false);
    document.addEventListener("touchcancel", up, false);
    document.addEventListener("mouseup", up, false);
  };


  Display.prototype.drawStripes = function () {
    this.el.stripes.innerHTML = stripesSVG(window.innerWidth, window.innerHeight);
  };

  Display.prototype.update = function (patch) {
    for (var k in patch) if (patch.hasOwnProperty(k)) this.s[k] = patch[k];
    this.render(false);
  };

  Display.prototype.setLevel = function (vu) {
    this.vuTarget = vu == null ? -20 : Math.max(-22, Math.min(4, vu));
    this.kick();
  };

  Display.prototype.setPlays = function (plays) {
    this.plays = plays || [];
    this.drawDots();
    this.tickClock();
  };

  Display.prototype.spinning = function () {
    var st = this.s.state;
    return st === "listening" || st === "playing" || st === "unknown";
  };

  Display.prototype.render = function (first) {
    var s = this.s, el = this.el, t = s.track;
    this.root.className = "np state-" + s.state + (s.searching ? " searching" : "");

    // tonearm and platter
    if (this.spinning()) el.arm.className = "np-arm on";
    else el.arm.className = "np-arm";
    this.kick();

    // lamps
    el.lSignal.className = "np-lamp l-signal" + (s.signal ? " on" : "");
    el.lSearch.className = "np-lamp blink l-search" + (s.searching ? " on" : "");
    el.lLock.className = "np-lamp red l-lock" + (s.state === "playing" && t ? " on" : "");

    // sleeve
    var showArt = t && t.coverArt && (s.state === "playing" || s.state === "idle" || s.state === "listening" || s.state === "off");
    var artUrl = showArt ? t.coverArtLarge || t.coverArt : "";
    if (artUrl !== this.artKey) {
      this.artKey = artUrl;
      this.swapArt(artUrl, t && t.coverArt);
    }
    el.sleeve.className = "np-sleeve" + (s.state === "idle" || s.state === "off" ? " dim" : "");

    // words
    var words = this.words();
    var key = words.kicker + "|" + words.title + "|" + words.artist + "|" + words.meta;
    if (key !== this.textKey) {
      this.textKey = key;
      this.setWords(words, first);
    }
  };

  Display.prototype.words = function () {
    var s = this.s, t = s.track;
    var w = { kicker: "", title: "", artist: "", meta: "", spine: "", label: null };
    var cat = s.playId ? "NP " + ("0000" + s.playId).slice(-4) : "NP ––––";
    w.spine = "STEREO · " + (this.rpm === 45 ? "45" : "33⅓") + " · " + cat;
    if (s.state === "off") {
      w.kicker = "Power off";
      w.title = "Now Playing";
      w.artist = "Tap anywhere to switch on.";
      if (t) w.meta = metaRows([["Last on", t.title + " — " + t.artist]]);
    } else if (s.state === "idle") {
      w.kicker = s.micOff ? "Needle up \u00b7 paused" : "Standby";
      w.title = "Drop the needle.";
      w.artist = s.micOff ? "Swing the tonearm back onto the record to listen." : t ? "Last on the turntable:" : "Waiting for a record.";
      if (t) w.meta = metaRows([["Track", t.title], ["Artist", t.artist], ["Album", t.album]]);
    } else if ((s.state === "listening" || s.state === "playing") && t) {
      w.kicker = s.searching ? "Now playing · checking" : "Now playing";
      w.title = t.title;
      w.artist = t.artist;
      var sub = [];
      w.meta = metaRows([
        ["Album", t.album],
        ["Year", t.released],
        ["Label", t.label],
        ["Genre", t.genre],
        ["Since", s.since ? hhmm(s.since) : null]
      ]);
      w.label = { title: t.title, artist: t.artist, cat: cat, seed: t.artist + t.album };
    } else if (s.state === "unknown") {
      w.kicker = "Now playing";
      w.title = "Unidentified pressing.";
      w.artist = "Couldn’t name this one. Trying again on the next track.";
      w.meta = metaRows([["Tip", "Tap the record to try again now."]]);
    } else {
      w.kicker = "Listening";
      w.title = "Listening…";
      w.artist = "Give it a few seconds.";
    }
    return w;
  };

  function metaRows(rows) {
    var out = [];
    for (var i = 0; i < rows.length; i++) {
      if (!rows[i][1]) continue;
      out.push('<div class="row"><div class="k">' + esc(rows[i][0]) + '</div><div class="v">' + esc(rows[i][1]) + "</div></div>");
    }
    return out.join("");
  }

  Display.prototype.setWords = function (w, instant) {
    var self = this, el = this.el;
    function apply() {
      el.kicker.textContent = w.kicker;
      el.title.textContent = w.title;
      el.artist.textContent = w.artist;
      el.meta.innerHTML = w.meta;
      el.spine.textContent = w.spine;
      self.setLabel(w.label);
      self.fitTitle();
      el.info.className = "np-info np-fade";
    }
    // Same song, only the small print changed (e.g. "checking" during a re-check, or a
    // fresh label/genre): update in place. Only a different song fades out and back in.
    var ta = w.title + "|" + w.artist;
    var same = ta === this.shownTA && !this.wordsTimer;
    this.shownTA = ta;
    if (instant || same) { clearTimeout(this.wordsTimer); this.wordsTimer = null; return apply(); }
    el.info.className = "np-info np-fade out";
    clearTimeout(this.wordsTimer);
    this.wordsTimer = setTimeout(function () { self.wordsTimer = null; apply(); }, 650);
  };

  Display.prototype.setLabel = function (l) {
    var lab = this.el.label;
    var stock = LABELS[l ? hash(l.seed) % LABELS.length : 0];
    lab.querySelector(".lbl-bg").setAttribute("fill", stock.bg);
    var rings = lab.querySelectorAll(".lbl-ring");
    for (var i = 0; i < rings.length; i++) rings[i].setAttribute("stroke", stock.ring);
    var inks = lab.querySelectorAll(".lbl-ink");
    for (var j = 0; j < inks.length; j++) inks[j].setAttribute("fill", stock.ink);
    function cut(s, n) { s = String(s || ""); return s.length > n ? s.slice(0, n - 1) + "…" : s; }
    lab.querySelector(".lbl-title textPath").textContent = l ? cut(l.title, 28).toUpperCase() : "HIGH FIDELITY";
    lab.querySelector(".lbl-artist textPath").textContent = l ? cut(l.artist, 30) : "Now Playing";
    lab.querySelector(".lbl-cat").textContent = l ? l.cat : "";
    lab.querySelector(".lbl-side").textContent = "";
  };

  // Shrink the title until it fits in three lines.
  Display.prototype.fitTitle = function () {
    var el = this.el.title;
    var vh = window.innerHeight / 100;
    var portrait = window.innerHeight > window.innerWidth;
    var size = (portrait ? 6.2 : 7.6) * vh, min = 3.2 * vh;
    el.className = "np-title";
    el.style.fontSize = size + "px";
    var guard = 0;
    while (guard++ < 30 && size > min && (el.scrollHeight > size * 0.98 * 3 + 4 || el.scrollWidth > el.clientWidth + 1)) {
      size *= 0.93;
      el.style.fontSize = size + "px";
    }
    // A single word too long even at the smallest size: let it break.
    if (el.scrollWidth > el.clientWidth + 1) el.className = "np-title long";
  };

  Display.prototype.swapArt = function (url, fallbackUrl) {
    var el = this.el;
    var self = this;
    var showing = el.imgA.className.indexOf("on") >= 0 ? el.imgA : el.imgB;
    var next = showing === el.imgA ? el.imgB : el.imgA;
    if (!url) {
      showing.className = showing === el.imgA ? "a" : "b";
      el.house.className = "np-house on";
      return;
    }
    next.onload = function () {
      if (self.artKey !== url) return;
      next.className = (next === el.imgA ? "a" : "b") + " on";
      showing.className = showing === el.imgA ? "a" : "b";
      el.house.className = "np-house";
    };
    next.onerror = function () {
      if (fallbackUrl && next.src !== fallbackUrl) next.src = fallbackUrl;
    };
    next.src = url;
  };

  Display.prototype.tickClock = function () {
    var d = new Date();
    var mins = d.getHours() * 60 + d.getMinutes();
    var x = 40 + (mins / 1440) * 920;
    this.el.pointer.setAttribute("transform", "translate(" + x.toFixed(1) + ",0)");
    var today = this.todayPlays();
    var secs = 0;
    for (var i = 0; i < today.length; i++) secs += today[i].sec || 0;
    var mm = Math.round(secs / 60);
    var listened = mm >= 60 ? Math.floor(mm / 60) + "H " + pad2(mm % 60) + "M" : mm + " MIN";
    this.el.dialText.innerHTML =
      "<b>" + pad2(d.getHours()) + ":" + pad2(d.getMinutes()) + "</b>&nbsp;·&nbsp;" +
      "Today <b>" + today.length + "</b> " + (today.length === 1 ? "play" : "plays") + "&nbsp;·&nbsp;<b>" + listened + "</b><i> played</i>";
  };

  Display.prototype.todayPlays = function () {
    var d = new Date(); d.setHours(0, 0, 0, 0);
    var from = d.getTime(), out = [];
    for (var i = 0; i < this.plays.length; i++) if (this.plays[i].t >= from) out.push(this.plays[i]);
    return out;
  };

  Display.prototype.drawDots = function () {
    var today = this.todayPlays(), g = [];
    for (var i = 0; i < today.length; i++) {
      var d = new Date(today[i].t);
      var x = 40 + ((d.getHours() * 60 + d.getMinutes()) / 1440) * 920;
      g.push('<rect x="' + (x - 1.6).toFixed(1) + '" y="40" width="3.2" height="12" fill="#ffd48a" opacity=".85"/>');
    }
    this.el.dots.innerHTML = "";
    // innerHTML on SVG groups isn't in iOS 10, so parse it as a fragment.
    var frag = new DOMParser().parseFromString('<svg xmlns="' + SVGNS + '">' + g.join("") + "</svg>", "image/svg+xml").documentElement;
    while (frag.firstChild) this.el.dots.appendChild(document.importNode(frag.firstChild, true)), frag.removeChild(frag.firstChild);
  };

  // One animation loop for the platter and the VU needle; it sleeps when both are still.
  Display.prototype.kick = function () {
    if (this.running) return;
    this.running = true;
    this.lastFrame = 0;
    var self = this;
    raf(function (ts) { self.frame(ts); });
  };

  Display.prototype.frame = function (ts) {
    var dt = this.lastFrame ? Math.min(0.1, (ts - this.lastFrame) / 1000) : 0.016;
    this.lastFrame = ts;
    // 33 1/3 rpm = 200 degrees a second, 45 rpm = 270. Spin up over ~1.5 s, coast down over ~3 s.
    var target = this.spinning() ? (this.rpm === 45 ? 270 : 200) : 0;
    var tau = target > this.omega ? 0.45 : 0.9;
    this.omega += (target - this.omega) * (1 - Math.exp(-dt / tau));
    if (target === 0 && this.omega < 0.4) this.omega = 0;
    this.angle = (this.angle + this.omega * dt) % 360;
    var tf = "rotate(" + this.angle.toFixed(2) + "deg) translateZ(0)";
    this.el.disc.style.webkitTransform = tf;
    this.el.disc.style.transform = tf;
    // VU ballistics: about 300 ms to settle.
    this.vu += (this.vuTarget - this.vu) * (1 - Math.exp(-dt / 0.11));
    this.el.needle.setAttribute("transform", "rotate(" + vuAngle(this.vu).toFixed(2) + " 150 205)");

    var still = this.omega === 0 && Math.abs(this.vu - this.vuTarget) < 0.05;
    if (still) { this.running = false; return; }
    var self = this;
    raf(function (t2) { self.frame(t2); });
  };

  NP.Display = Display;

  // The log sheet (stats page in an overlay), shared by both screens.
  NP.openLog = function () {
    var sheet = document.querySelector(".np-sheet");
    if (!sheet) {
      sheet = document.createElement("div");
      sheet.className = "np-sheet";
      sheet.innerHTML = '<button class="np-sheet-close" type="button" aria-label="Close"><i></i></button><iframe src="about:blank"></iframe>';
      document.body.appendChild(sheet);
      sheet.querySelector(".np-sheet-close").addEventListener("click", function (e) {
        e.stopPropagation();
        sheet.className = "np-sheet";
      });
      sheet.addEventListener("click", function (e) { e.stopPropagation(); });
    }
    sheet.querySelector("iframe").src = "stats.html?embed=1&t=" + now();
    sheet.className = "np-sheet open";
  };

  // Plays kept on this device (a mirror of the server log, and a backup if it's down).
  NP.localLog = {
    KEY: "np.plays.v1",
    all: function () {
      try { return JSON.parse(localStorage.getItem(this.KEY) || "[]"); } catch (e) { return []; }
    },
    save: function (list) {
      try { localStorage.setItem(this.KEY, JSON.stringify(list.slice(-3000))); } catch (e) {}
    },
    add: function (p) { var l = this.all(); l.push(p); this.save(l); },
    close: function (at) {
      var l = this.all(), last = l[l.length - 1];
      if (last && last.sec == null) { last.sec = Math.max(0, Math.min(1800, Math.round((at - last.t) / 1000))); this.save(l); }
    }
  };
})();
