/* Pop-up panes: one card that slides over the words column, with a switch between
   panes (liner notes, lyrics, ...). Plain ES5: the iPad 4 second screen runs iOS 10.
   Load after display.js. It doesn't need display.js changes: it adds its own key to
   the hi-fi panel and watches Display.prototype.update.

   NP.Panes.register("notes", {
     label: "Notes",            // text on the switch
     order: 0,                  // position on the switch, low first
     mount: function (el) {},   // once, with the pane's own empty div (absolute, definite height,
                                //   overflow hidden: the pane does its own scrolling)
     track: function (view) {}, // view = { state, track, since, playId } on every change of
                                //   state / track / since / offset / syncAt, even while hidden
     show: function () {},      // this pane became visible
     hide: function () {}       // this pane stopped being visible (switched away or card closed)
   });
   NP.Panes.open(name) / NP.Panes.close() / NP.Panes.toggle()
*/
(function () {
  "use strict";
  var NP = (window.NP = window.NP || {});
  var KEY = "np.panes.v1";
  var panes = [];          // { name, def, el, tab, mounted }
  var root = null, card = null, tabsEl = null, bodyEl = null, keysEl = null, logKey = null;
  var isOpen = false, active = null, lastView = null, viewKey = "";

  function load() {
    try { return JSON.parse(localStorage.getItem(KEY) || "{}") || {}; } catch (e) { return {}; }
  }
  function save() {
    try { localStorage.setItem(KEY, JSON.stringify({ open: isOpen, tab: active })); } catch (e) {}
  }
  function stop(e) { e.stopPropagation(); }
  function find(name) {
    for (var i = 0; i < panes.length; i++) if (panes[i].name === name) return panes[i];
    return null;
  }
  function call(p, fn, arg) {
    if (p && p.def[fn]) {
      try { p.def[fn](arg); } catch (e) { if (window.console) console.error("pane " + p.name + "." + fn, e); }
    }
  }

  function build(display) {
    root = display.root;
    var stage = root.querySelector(".np-stage");
    card = document.createElement("div");
    card.className = "np-pop" + (card.className.indexOf("has-now") >= 0 ? " has-now" : "");
    card.innerHTML =
      '<div class="np-pop-head"><div class="np-pop-tabs"></div>' +
      '<button class="np-pop-close" type="button" aria-label="Close">&times;</button></div>' +
      '<div class="np-pop-now"><span class="t"></span><span class="a"></span></div>' +
      '<div class="np-pop-body"></div>';
    stage.appendChild(card);
    tabsEl = card.querySelector(".np-pop-tabs");
    bodyEl = card.querySelector(".np-pop-body");
    card.addEventListener("click", stop, false);
    card.addEventListener("touchstart", stop, false);
    card.querySelector(".np-pop-close").addEventListener("click", function (e) { e.stopPropagation(); close(); }, false);

    // Each pane gets its own latching key in the panel's DISPLAY group, before LOG.
    logKey = root.querySelector(".np-logkey");
    keysEl = logKey ? logKey.parentNode : null;

    for (var i = 0; i < panes.length; i++) place(panes[i]);
    var st = load();
    if (st.tab && find(st.tab)) active = st.tab;
    if (st.open && panes.length) open(active);
  }

  function place(p) {
    if (!card || p.el) return;
    p.el = document.createElement("div");
    p.el.className = "np-pane np-pane-" + p.name;
    p.tab = document.createElement("button");
    p.tab.type = "button";
    p.tab.className = "np-pop-tab";
    p.tab.textContent = (p.def.label || p.name).toUpperCase();
    p.tab.addEventListener("click", function (e) { e.stopPropagation(); open(p.name); }, false);
    // keep the switch and the bodies in order
    var before = null;
    for (var i = 0; i < panes.length; i++) {
      if (panes[i] !== p && panes[i].tab && (panes[i].def.order || 0) > (p.def.order || 0)) {
        if (!before || (panes[i].def.order || 0) < (before.def.order || 0)) before = panes[i];
      }
    }
    tabsEl.insertBefore(p.tab, before ? before.tab : null);
    bodyEl.appendChild(p.el);
    call(p, "mount", p.el);
    p.mounted = true;
    if (lastView) call(p, "track", lastView);
    tabsEl.className = "np-pop-tabs n" + tabsEl.children.length;
    placeKey(p);
  }

  function placeKey(p) {
    if (!keysEl || p.key) return;
    p.key = document.createElement("button");
    p.key.type = "button";
    p.key.className = "np-key np-panekey";
    p.key.innerHTML = "<i></i><span>" + NP.esc(p.def.label || p.name) + "</span>";
    p.key.addEventListener("click", function (e) {
      e.stopPropagation();
      if (isOpen && active === p.name) close(); else open(p.name);
    }, false);
    var before = logKey;
    for (var i = 0; i < panes.length; i++) {
      var q = panes[i];
      if (q !== p && q.key && (q.def.order || 0) > (p.def.order || 0) &&
          (before === logKey || (q.def.order || 0) < (find(before.getAttribute("data-pane")).def.order || 0))) before = q.key;
    }
    p.key.setAttribute("data-pane", p.name);
    keysEl.insertBefore(p.key, before);
  }

  function lightKeys() {
    for (var i = 0; i < panes.length; i++) {
      if (panes[i].key) panes[i].key.className = "np-key np-panekey" + (isOpen && panes[i].name === active ? " lit" : "");
    }
  }

  function first() {
    var best = null;
    for (var i = 0; i < panes.length; i++) if (!best || (panes[i].def.order || 0) < (best.def.order || 0)) best = panes[i];
    return best;
  }

  function open(name) {
    if (!card) return;
    var p = (name && find(name)) || find(active) || first();
    if (!p) return;
    var prev = isOpen ? find(active) : null;
    if (prev && prev !== p) call(prev, "hide");
    active = p.name;
    for (var i = 0; i < panes.length; i++) {
      var on = panes[i] === p;
      if (panes[i].el) panes[i].el.className = "np-pane np-pane-" + panes[i].name + (on ? " on" : "");
      if (panes[i].tab) panes[i].tab.className = "np-pop-tab" + (on ? " on" : "");
    }
    var wasOpen = isOpen;
    isOpen = true;
    card.className = "np-pop open" + (card.className.indexOf("has-now") >= 0 ? " has-now" : "");
    lightKeys();
    root.className = root.className.replace(/ pop-open/g, "") + " pop-open";
    if (!wasOpen || prev !== p) call(p, "show");
    save();
  }

  function close() {
    if (!card || !isOpen) return;
    isOpen = false;
    card.className = "np-pop" + (card.className.indexOf("has-now") >= 0 ? " has-now" : "");
    lightKeys();
    root.className = root.className.replace(/ pop-open/g, "");
    call(find(active), "hide");
    save();
  }

  function toggle() { if (isOpen) close(); else open(active); }

  function feed(s) {
    var t = s.track;
    var k = s.state + "|" + (t ? t.key + "|" + t.offset + "|" + t.syncAt : "") + "|" + s.playId + "|" + s.since;
    if (k === viewKey) return;
    viewKey = k;
    lastView = { state: s.state, track: t, since: s.since, playId: s.playId };
    // What's on, across the top of the card, so it isn't lost while the card covers it.
    if (card) {
      var on = t && t.title && (s.state === "playing" || s.state === "listening");
      card.querySelector(".np-pop-now .t").textContent = on ? t.title : "";
      card.querySelector(".np-pop-now .a").textContent = on ? t.artist || "" : "";
      card.className = card.className.replace(/ has-now/g, "") + (on ? " has-now" : "");
    }
    for (var i = 0; i < panes.length; i++) if (panes[i].mounted) call(panes[i], "track", lastView);
  }

  NP.Panes = {
    register: function (name, def) {
      if (find(name)) return;
      var p = { name: name, def: def || {}, el: null, tab: null, key: null, mounted: false };
      panes.push(p);
      place(p);
      if (card && isOpen === false && load().open && load().tab === name) open(name);
    },
    open: open,
    close: close,
    toggle: toggle,
    isOpen: function () { return isOpen; },
    active: function () { return isOpen ? active : null; }
  };

  // Watch the display without editing it.
  function hook() {
    if (!NP.Display || NP.Display.prototype.__panes) return;
    var P = NP.Display.prototype, orig = P.update, origRender = P.render;
    P.__panes = true;
    P.update = function (patch) {
      orig.call(this, patch);
      if (!card) build(this);
      feed(this.s);
    };
    // The class name is rebuilt on every render, so keep the pop-open flag on it.
    P.render = function (first) {
      origRender.call(this, first);
      if (isOpen && this.root === root && this.root.className.indexOf(" pop-open") < 0) this.root.className += " pop-open";
    };
  }
  hook();
})();
