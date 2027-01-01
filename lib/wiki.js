// Wikipedia lookups for the liner notes: the album, the song and the artist.
// Free, no key: the MediaWiki Action API on en.wikipedia.org (text is CC BY-SA 4.0).
//
// Matching, cheapest first:
//   1. One request asks for the likely article titles at once, e.g. for an album
//      "Rumours (Fleetwood Mac album)", "Rumours (album)", "Rumours". Redirects are followed,
//      disambiguation pages are skipped, and a page only counts if its short description
//      ("1977 studio album by Fleetwood Mac") says it's the right kind of thing by this artist.
//   2. If none fits, one full-text search with the same check on each result.
// Then one request fetches the chosen page's intro (plain text) and wikitext, which gives
// the infobox (released, studio, label, producer, genre...) and the Personnel section.

export const WP = "https://en.wikipedia.org/w/api.php";

export const simple = (s) =>
  String(s || "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/&/g, "and").replace(/[^a-z0-9]+/g, "");

// Words that mark a reissue/edition/version suffix rather than part of the real name.
const EXTRA =
  "remaster(?:ed)?|deluxe|edition|anniversary|expanded|version|mono|stereo|bonus|reissue|special|legacy|collector'?s|super|" +
  "mix|remix(?:ed)?|edit|live|demo|acoustic|single|radio|explicit|clean|feat\\.?|ft\\.?|featuring|with|from|taken from|mtv|unplugged|instrumental|re-?recorded|taylor'?s";
const PAREN = new RegExp("\\s*[(\\[]([^)\\]]*\\b(" + EXTRA + ")\\b[^)\\]]*)[)\\]]\\s*$", "i");
const DASH = new RegExp("\\s+[-\u2013\u2014]\\s+[^-\u2013\u2014]*\\b(" + EXTRA + ")\\b[^-\u2013\u2014]*$", "i");

// "Rumours (Super Deluxe)" / "Rumours - 2004 Remaster" / "Teardrop - Single" -> the original name.
export function cleanName(s) {
  let a = String(s || "").trim();
  for (let i = 0; i < 4; i++) {
    const b = a.replace(PAREN, "").replace(DASH, "").replace(/\s+-\s+(single|ep)$/i, "").trim();
    if (b === a || !b) break;
    a = b;
  }
  return a;
}

// "Daft Punk feat. Pharrell Williams" -> ["Daft Punk feat. Pharrell Williams", "Daft Punk"].
// The full name goes first so "Simon & Garfunkel" or "Earth, Wind & Fire" still match.
export function artistNames(artist) {
  const full = String(artist || "").trim();
  const out = [full];
  const first = full.split(/\s*(?:,|&|\+|\/|;|\bx\b|\band\b|\bfeat\.?|\bft\.?|\bfeaturing\b|\bwith\b|\bvs\.?)\s*/i)[0].trim();
  if (first && first !== full) out.push(first);
  return out;
}

async function api(params, ua, fetchImpl) {
  const qs = Object.entries({ action: "query", format: "json", formatversion: "2", ...params })
    .map(([k, v]) => k + "=" + encodeURIComponent(v))
    .join("&");
  const res = await fetchImpl(WP + "?" + qs, { headers: { "User-Agent": ua, Accept: "application/json" } });
  if (!res.ok) throw new Error("wikipedia " + res.status);
  return res.json();
}

// What a page's short description must look like for each kind of lookup.
const KIND = {
  album: /\b(album|EP|extended play|soundtrack|compilation|mixtape|LP|record)\b/i,
  song: /\b(song|single|instrumental|composition|track|anthem|ballad)\b/i,
  artist: /\b(band|singer|musician|rapper|group|duo|trio|quartet|DJ|disc jockey|producer|songwriter|composer|orchestra|ensemble|guitarist|pianist|vocalist|drummer|bassist|keyboardist|saxophonist|trumpeter|act|collective|artist|entertainer|performer|conductor|choir|project)\b/i,
};
const NOT = {
  album: /\b(song|single)\b(?!.*\balbum\b)/i,
  song: /\b(album|EP)\s+by\b/i,
  artist: /\b(album|song|single|discography|film|novel|episode)\b/i,
};

function byArtist(desc, artists) {
  const d = simple(desc);
  return artists.some((a) => {
    const s = simple(a).replace(/^the/, "");
    return s.length >= 2 && d.includes(s);
  });
}

// Is this page the album / song / artist we want?
export function fits(kind, page, artists, name) {
  if (!page || page.missing || page.invalid) return false;
  if (page.pageprops && "disambiguation" in page.pageprops) return false;
  const desc = page.description || "";
  if (/disambiguation|topics referred to/i.test(desc)) return false;
  if (/^list of|discography$/i.test(page.title)) return false;
  if (kind === "artist") {
    if (!KIND.artist.test(desc) || NOT.artist.test(desc)) return false;
    return artists.some((a) => simple(a) === simple(page.title.replace(/\s*\([^)]*\)$/, "")));
  }
  if (!KIND[kind].test(desc) || NOT[kind].test(desc)) return false;
  // The title (minus any "(… album)" part) must be the name we're after.
  const base = simple(page.title.replace(/\s*\([^)]*\)$/, ""));
  const want = simple(name);
  if (!base || !(base === want || (want.length > 6 && (base.startsWith(want) || want.startsWith(base)) && Math.min(base.length, want.length) / Math.max(base.length, want.length) > 0.7))) return false;
  // "1977 studio album by Fleetwood Mac". Songs written by one act and covered by another
  // still describe the original, so a song also passes if the article title names the artist.
  if (byArtist(desc, artists)) return true;
  return kind === "song" && byArtist(page.title, artists);
}

// Wikipedia titles keep short words lower case ("Here Comes the Sun"); Shazam often doesn't.
const MINOR = /^(a|an|the|and|but|or|nor|for|so|yet|of|in|on|at|to|by|up|as|from|with|into|onto|over|off|out)$/i;
export function wikiCase(name) {
  return String(name).split(" ").map((w, i, all) => (i > 0 && i < all.length - 1 && MINOR.test(w) ? w.toLowerCase() : w)).join(" ");
}

function candidates(kind, name, artists) {
  const out = [];
  const add = (t) => { if (t && !out.includes(t)) out.push(t); };
  if (kind !== "artist" && wikiCase(name) !== name) {
    for (const t of candidates(kind, wikiCase(name), artists)) add(t);
  }
  if (kind === "album") {
    for (const a of artists) add(`${name} (${a} album)`);
    add(`${name} (album)`);
    for (const a of artists) add(`${name} (${a} EP)`);
    add(`${name} (EP)`);
    add(`${name} (soundtrack)`);
    add(name);
  } else if (kind === "song") {
    for (const a of artists) add(`${name} (${a} song)`);
    add(`${name} (song)`);
    add(name);
  } else {
    for (const a of artists) {
      add(a);
      for (const s of ["band", "musician", "singer", "rapper", "group", "DJ", "producer", "duo", "composer", "artist"]) add(`${a} (${s})`);
    }
  }
  return out.slice(0, 50);
}

// Map each requested title to the page it ends up at (normalised, then redirected).
function resolveMap(q) {
  const norm = new Map((q.normalized || []).map((n) => [n.from, n.to]));
  const redir = new Map((q.redirects || []).map((r) => [r.from, r]));
  const pages = new Map((q.pages || []).map((p) => [p.title, p]));
  return (t) => {
    const n = norm.get(t) || t;
    const r = redir.get(n);
    // A redirect into a section ("Album" -> "Artist#Discography") isn't an article about it.
    if (r && r.tofragment) return null;
    return pages.get(r ? r.to : n) || null;
  };
}

export async function findPage(kind, name, artist, ua, fetchImpl) {
  if (!name) return null;
  const artists = artistNames(artist);
  const titles = candidates(kind, name, artists);
  const d = await api({ redirects: "1", prop: "description|pageprops", ppprop: "disambiguation", titles: titles.join("|") }, ua, fetchImpl);
  const at = resolveMap((d && d.query) || {});
  for (const t of titles) {
    const p = at(t);
    if (fits(kind, p, artists, name)) return p.title;
  }
  const word = kind === "artist" ? "" : kind === "album" ? " album" : " song";
  const s = await api(
    {
      redirects: "1",
      prop: "description|pageprops",
      ppprop: "disambiguation",
      generator: "search",
      gsrlimit: "8",
      gsrsearch: (kind === "artist" ? artists[0] : `${name} ${artists[artists.length - 1]}`) + word,
    },
    ua, fetchImpl
  );
  const hits = ((s && s.query && s.query.pages) || []).slice().sort((a, b) => (a.index || 0) - (b.index || 0));
  for (const p of hits) if (fits(kind, p, artists, name)) return p.title;
  return null;
}

// ---------- wikitext ----------

// Strip refs and comments, which can hold anything (including pipes and braces).
function strip(w) {
  return String(w || "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<ref[^>]*\/>/gi, "")
    .replace(/<ref[^>]*>[\s\S]*?<\/ref>/gi, "");
}

// Index just past the template that opens at i ("{{"), or -1.
function templateEnd(w, i) {
  let depth = 0;
  for (let j = i; j < w.length - 1; j++) {
    if (w[j] === "{" && w[j + 1] === "{") { depth++; j++; }
    else if (w[j] === "}" && w[j + 1] === "}") { depth--; j++; if (depth === 0) return j + 1; }
  }
  return -1;
}

// Split on "|" that aren't inside {{ }} or [[ ]].
function splitTop(s) {
  const out = [];
  let depth = 0, link = 0, cur = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i], n = s[i + 1];
    if (c === "{" && n === "{") { depth++; cur += "{{"; i++; continue; }
    if (c === "}" && n === "}") { depth--; cur += "}}"; i++; continue; }
    if (c === "[" && n === "[") { link++; cur += "[["; i++; continue; }
    if (c === "]" && n === "]") { link--; cur += "]]"; i++; continue; }
    if (c === "|" && depth === 0 && link === 0) { out.push(cur); cur = ""; continue; }
    cur += c;
  }
  out.push(cur);
  return out;
}

export function infobox(wikitext) {
  const w = strip(wikitext);
  const m = /\{\{\s*Infobox[ _](album|song|single|musical artist|person)\b/i.exec(w);
  if (!m) return null;
  const end = templateEnd(w, m.index);
  if (end < 0) return null;
  const parts = splitTop(w.slice(m.index + 2, end - 2));
  const box = { _kind: m[1].toLowerCase() };
  for (const p of parts.slice(1)) {
    const eq = p.indexOf("=");
    if (eq < 0) continue;
    const k = p.slice(0, eq).trim().toLowerCase().replace(/\s+/g, "_");
    const v = p.slice(eq + 1).trim();
    if (k && v) box[k] = v;
  }
  return box;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const pad = (n) => (String(n).length < 2 ? "0" + n : String(n));

// Turn one template into text (or list items separated by "\n").
function template(inner) {
  const parts = splitTop(inner);
  const name = parts[0].trim().toLowerCase().replace(/_/g, " ");
  const pos = parts.slice(1).filter((p) => !/^\s*[\w-]+\s*=/.test(p)).map((p) => p.trim());
  const named = {};
  for (const p of parts.slice(1)) {
    const m = /^\s*([\w-]+)\s*=([\s\S]*)$/.exec(p);
    if (m) named[m[1].toLowerCase()] = m[2].trim();
  }
  if (/^(start date|release date|film date|start date and age|birth date|dts)$/.test(name)) {
    const [y, mo, da] = pos.map((x) => parseInt(x, 10));
    if (!y) return pos[0] || "";
    return mo ? (da ? `${y}-${pad(mo)}-${pad(da)}` : `${y}-${pad(mo)}`) : String(y);
  }
  if (name === "duration") {
    if (named.m || named.s || named.h) {
      const h = parseInt(named.h || 0, 10), m = parseInt(named.m || 0, 10), s = parseInt(named.s || 0, 10);
      return (h ? h + ":" + pad(m) : m) + ":" + pad(s);
    }
    return pos.join(":");
  }
  if (/^(hlist|flatlist|plainlist|ubl|unbulleted list|plain list|flat list|bulleted list|nowrap|nobold|small|lang)$/.test(name)) {
    const items = name === "lang" ? pos.slice(1) : pos;
    return "\n" + items.join("\n") + "\n";
  }
  if (name === "'" || name === "'s") return "'";
  if (name === "ndash" || name === "snd") return " – ";
  if (name === "nbsp") return " ";
  if (/^(abbr|sic)$/.test(name)) return pos[0] || "";
  return ""; // citations, flags and anything else unknown
}

// Wikitext -> plain text. Lists (bullets, <br>, hlist...) come out one item per line.
export function plain(v) {
  let s = strip(v);
  for (let guard = 0; guard < 50; guard++) {
    // Innermost template first.
    const m = /\{\{((?:(?!\{\{|\}\})[\s\S])*)\}\}/.exec(s);
    if (!m) break;
    s = s.slice(0, m.index) + template(m[1]) + s.slice(m.index + m[0].length);
  }
  return s
    .replace(/\[\[(?:File|Image):[^\]]*\]\]/gi, "")
    .replace(/\[\[[^\]|]*\|([^\]]*)\]\]/g, "$1")
    .replace(/\[\[([^\]]*)\]\]/g, "$1")
    .replace(/\[https?:\/\/\S+\s([^\]]*)\]/g, "$1")
    .replace(/\[https?:\/\/[^\]]*\]/g, "")
    .replace(/'{2,}/g, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&ndash;/g, "–")
    .replace(/^[ \t]*[*#:;]+[ \t]*/gm, "\n")
    .replace(/[ \t]+/g, " ")
    .trim();
}

export function items(v, max = 6) {
  return plain(v)
    .split(/\n|\s*•\s*|\s*·\s*/)
    .map((x) => x.replace(/^[\s,;]+|[\s,;]+$/g, ""))
    .filter((x) => x && x.length < 90 && !/[{}[\]|=]/.test(x))
    .filter((x, i, a) => a.indexOf(x) === i)
    .slice(0, max);
}

export function one(v) {
  const x = items(v, 3).join(", ");
  return x && x.length < 120 ? x : null;
}

function isoish(v) {
  const p = plain(v).split("\n").map((x) => x.trim()).filter(Boolean)[0] || "";
  if (/^\d{4}(-\d{2}(-\d{2})?)?$/.test(p)) return p;
  // "4 February 1977" / "February 4, 1977" / "February 1977"
  const m = /(?:(\d{1,2})\s+)?(January|February|March|April|May|June|July|August|September|October|November|December)\s*(\d{1,2})?,?\s+(\d{4})/i.exec(p);
  if (m) {
    const mo = MONTHS.findIndex((x) => x.toLowerCase() === m[2].toLowerCase()) + 1;
    const da = m[1] || m[3];
    return `${m[4]}-${pad(mo)}` + (da ? "-" + pad(da) : "");
  }
  const y = /\b(1[89]\d\d|20\d\d)\b/.exec(p);
  return y ? y[1] : null;
}

// The Personnel / Credits section as [{ name, roles }]. Handles the usual shapes:
//   * [[Lindsey Buckingham]] – guitars, vocals
//   * Ken Caillat – production, engineering
//   * Lead vocals: Stevie Nicks   (role first, rarer)
export function personnel(wikitext, max = 18) {
  const w = strip(wikitext);
  const head = /^(==+)\s*(Personnel|Credits and personnel|Credits|Musicians|Personnel and credits|Track credits)\s*\1\s*$/im.exec(w);
  if (!head) return [];
  const level = head[1].length;
  const rest = w.slice(head.index + head[0].length);
  const stop = new RegExp("^={2," + level + "}[^=].*?={2," + level + "}\\s*$", "m").exec(rest);
  const body = stop ? rest.slice(0, stop.index) : rest;
  const out = new Map();
  for (const line of body.split("\n")) {
    if (!/^\s*\*/.test(line)) continue;
    const text = plain(line.replace(/^\s*\*+/, "")).replace(/\n/g, " ").trim();
    if (!text) continue;
    let name, roles;
    const m = /^(.+?)\s+[–—-]\s+(.+)$/.exec(text) || /^(.+?)\s*:\s+(.+)$/.exec(text);
    if (!m) { name = text; roles = []; }
    else if (/:/.test(text) && !/[–—]/.test(text)) { roles = [m[1]]; name = m[2]; }
    else { name = m[1]; roles = m[2].replace(/\s*\([^)]*\)/g, "").split(/\s*[,;]\s*|\s+and\s+/); }
    roles = roles.map((r) => r.replace(/\s*\(.*?\)/g, "").replace(/\.$/, "").trim()).filter((r) => r && r.length < 50);
    // "Ken Caillat; Richard Dashut – producers"
    for (let who of name.split(/\s*;\s*/)) {
      who = who.replace(/\s*\(.*?\)\s*$/, "").trim();
      if (!who || who.length > 60) continue;
      const e = out.get(who) || { name: who, roles: [] };
      for (const r of roles) if (!e.roles.includes(r) && e.roles.length < 5) e.roles.push(r);
      out.set(who, e);
    }
    if (out.size >= max) break;
  }
  return [...out.values()];
}

// Keep the first few paragraphs of the intro, under a length budget.
export function paragraphs(extract, maxParas = 3, budget = 1400) {
  const out = [];
  let len = 0;
  for (const p of String(extract || "").split(/\n+/)) {
    const t = p.trim();
    if (t.length < 40) continue; // stray headings or empty lines
    if (out.length >= 1 && len + t.length > budget) break;
    out.push(t);
    len += t.length;
    if (out.length === maxParas) break;
  }
  return out;
}

export function pageUrl(title) {
  return "https://en.wikipedia.org/wiki/" + encodeURIComponent(title.replace(/ /g, "_"));
}

// The intro and wikitext of one page.
export async function getPage(title, ua, fetchImpl) {
  const d = await api(
    { redirects: "1", prop: "extracts|revisions", exintro: "1", explaintext: "1", rvprop: "content", rvslots: "main", titles: title },
    ua, fetchImpl
  );
  const p = d && d.query && d.query.pages && d.query.pages[0];
  if (!p || p.missing) return null;
  const rev = p.revisions && p.revisions[0];
  const wikitext = (rev && rev.slots && rev.slots.main && rev.slots.main.content) || (rev && rev.content) || "";
  return { title: p.title, extract: p.extract || "", wikitext };
}

// Shape one page into what the card shows.
export function shape(kind, page) {
  const box = infobox(page.wikitext) || {};
  const base = {
    title: page.title,
    url: pageUrl(page.title),
    paragraphs: paragraphs(page.extract, kind === "album" ? 3 : 2, kind === "album" ? 1400 : 900),
  };
  if (kind === "album") {
    return {
      ...base,
      date: box.released ? isoish(box.released) : null,
      recorded: box.recorded ? one(box.recorded) : null,
      studios: box.studio ? items(box.studio, 4) : [],
      genres: box.genre ? items(box.genre, 4) : [],
      length: box.length ? one(box.length) : null,
      labels: box.label ? items(box.label, 3) : [],
      producers: box.producer ? items(box.producer, 5) : [],
      personnel: personnel(page.wikitext),
    };
  }
  if (kind === "song") {
    return {
      ...base,
      album: box.album ? one(box.album) : null,
      date: box.released ? isoish(box.released) : null,
      writers: items(box.writer || box.writers || box.songwriter || box.songwriters || box.composer || "", 5),
      producers: box.producer ? items(box.producer, 4) : [],
      genres: box.genre ? items(box.genre, 3) : [],
      bside: box.b_side || box["b-side"] ? one(box.b_side || box["b-side"]) : null,
      length: box.length ? one(box.length) : null,
    };
  }
  return {
    ...base,
    origin: box.origin ? one(box.origin) : box.birth_place ? one(box.birth_place) : null,
    genres: box.genre ? items(box.genre, 4) : [],
    years: box.years_active ? one(box.years_active) : null,
    members: box.current_members ? items(box.current_members, 6) : box.members ? items(box.members, 6) : [],
  };
}

// Look one thing up: returns the shaped page, or null if Wikipedia has nothing that fits.
export async function lookup(kind, name, artist, ua, fetchImpl) {
  const title = await findPage(kind, name, artist, ua, fetchImpl);
  if (!title) return null;
  const page = await getPage(title, ua, fetchImpl);
  if (!page) return null;
  const s = shape(kind, page);
  return s.paragraphs.length ? s : null;
}
