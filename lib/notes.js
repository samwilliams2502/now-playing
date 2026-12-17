// Liner notes for an album, built from free sources:
//   MusicBrainz (CC0): release year, label, catalogue number, producer, studio, personnel
//   Wikipedia (CC BY-SA): the intro of the album's article, 2-3 paragraphs
// Runs in the Worker. Results are cached per album in the Durable Object, so each album
// costs a handful of requests once, ever.

const MB = "https://musicbrainz.org/ws/2";
const WP = "https://en.wikipedia.org/w/api.php";
const WD = "https://www.wikidata.org/w/api.php";

// MusicBrainz and Wikipedia both ask for a descriptive User-Agent. No personal details:
// set NOTES_CONTACT (a URL or address) as a Worker variable if you want to add one.
export function userAgent(env) {
  const contact = env && env.NOTES_CONTACT ? ` ( ${String(env.NOTES_CONTACT).slice(0, 120)} )` : "";
  return `NowPlayingRecordDisplay/1.0${contact}`;
}

// "Rumours (Super Deluxe)" / "Teardrop - Single" -> the name the original was released under.
const EDITION = /\s*[([]([^)\]]*\b(remaster(ed)?|deluxe|edition|anniversary|expanded|version|mono|stereo|bonus|reissue|special|legacy|collector'?s|super)\b[^)\]]*)[)\]]\s*$/i;
export function cleanAlbum(album) {
  let a = String(album || "").trim();
  for (let i = 0; i < 3; i++) a = a.replace(EDITION, "").trim();
  a = a.replace(/\s+-\s+(single|ep)$/i, "").replace(/\s+-\s+\d{4}\s+remaster(ed)?$/i, "").trim();
  return a;
}

export function albumKey(artist, album) {
  const norm = (s) =>
    String(s || "")
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/&/g, " and ")
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  return norm(artist) + "|" + norm(cleanAlbum(album));
}

function lucene(s) {
  return '"' + String(s).replace(/[\\"]/g, "\\$&") + '"';
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// MusicBrainz allows about one request a second; space ours out and retry once on 503.
async function mb(path, ua, fetchImpl, state) {
  const wait = state.lastMb ? 1100 - (Date.now() - state.lastMb) : 0;
  if (wait > 0) await sleep(wait);
  for (let attempt = 0; attempt < 2; attempt++) {
    state.lastMb = Date.now();
    const res = await fetchImpl(MB + path + (path.includes("?") ? "&" : "?") + "fmt=json", {
      headers: { "User-Agent": ua, Accept: "application/json" },
    });
    if (res.status === 503 && attempt === 0) {
      await sleep(1500);
      continue;
    }
    if (res.status === 404) return null;
    if (!res.ok) throw new Error("musicbrainz " + res.status);
    return res.json();
  }
  throw new Error("musicbrainz busy");
}

async function getJson(url, ua, fetchImpl) {
  const res = await fetchImpl(url, { headers: { "User-Agent": ua, Accept: "application/json" } });
  if (!res.ok) throw new Error(new URL(url).hostname + " " + res.status);
  return res.json();
}

const simple = (s) => String(s || "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "");

function pickReleaseGroup(groups, album, artist) {
  const want = simple(album);
  const who = simple(artist);
  let best = null, bestScore = -1;
  for (const g of groups || []) {
    if ((g.score || 0) < 70) continue;
    const credit = (g["artist-credit"] || []).map((c) => c.name + (c.joinphrase || "")).join("");
    let s = g.score || 0;
    if (simple(g.title) === want) s += 30;
    if (simple(credit) === who || simple(credit).includes(who) || who.includes(simple(credit))) s += 20;
    else s -= 40;
    if (g["primary-type"] === "Album") s += 10;
    if ((g["secondary-types"] || []).length) s -= 15; // live, compilation, remix...
    if (s > bestScore) { best = g; bestScore = s; }
  }
  return bestScore >= 90 ? best : null;
}

// The original pressing usually carries the fullest credits: earliest official release.
function pickRelease(releases) {
  const list = (releases || []).filter((r) => r.status === "Official" || !r.status);
  list.sort((a, b) => (a.date || "9999").localeCompare(b.date || "9999"));
  return list[0] || (releases || [])[0] || null;
}

const ROLE = {
  producer: "Producer",
  engineer: "Engineer",
  recording: "Engineer",
  audio: "Engineer",
  mix: "Mixing",
  mastering: "Mastering",
  arranger: "Arranger",
  orchestrator: "Arranger",
  conductor: "Conductor",
  "instrument arranger": "Arranger",
  "vocal arranger": "Arranger",
};

function addTo(map, name, role) {
  if (!name) return;
  const e = map.get(name) || { name, roles: new Map(), n: 0 };
  e.n++;
  if (role) e.roles.set(role, (e.roles.get(role) || 0) + 1);
  map.set(name, e);
}

export function credits(release) {
  const producers = new Map(), engineers = new Map(), studios = new Map(), people = new Map();
  function rel(r) {
    const type = r.type;
    if (r["target-type"] === "place" && r.place) {
      if (type === "recorded at" || type === "recording location" || type === "mixed at" || type === "engineered at" || type === "produced at") {
        const p = r.place;
        const where = p.area && p.area.name && !p.name.includes(p.area.name) ? `${p.name}, ${p.area.name}` : p.name;
        addTo(studios, where, type === "mixed at" ? "mixed" : "recorded");
      }
      return;
    }
    if (r["target-type"] !== "artist" || !r.artist) return;
    const name = r.artist.name;
    const attrs = r.attributes || [];
    if (type === "producer") {
      if (attrs.includes("executive")) return;
      addTo(producers, name, attrs.includes("co") ? "co-producer" : "producer");
    } else if (ROLE[type] && ROLE[type] !== "Producer") {
      if (type === "mastering" || type === "mix" || type === "engineer" || type === "recording" || type === "audio") addTo(engineers, name, ROLE[type]);
      else addTo(people, name, ROLE[type].toLowerCase());
    } else if (type === "instrument") {
      const inst = attrs.filter((a) => !["additional", "guest", "solo", "minor"].includes(a));
      if (!inst.length) addTo(people, name, "instruments");
      for (const a of inst) addTo(people, name, a.replace(/\s*\([^)]*\)$/, ""));
    } else if (type === "vocal") {
      const v = attrs.filter((a) => !["additional", "guest", "solo", "minor"].includes(a));
      addTo(people, name, v[0] || "vocals");
    } else if (type === "performer" || type === "performing orchestra") {
      addTo(people, name, null);
    }
  }
  for (const r of release.relations || []) rel(r);
  for (const m of release.media || []) {
    for (const t of m.tracks || []) {
      for (const r of (t.recording && t.recording.relations) || []) rel(r);
    }
  }
  const names = (map, n) =>
    [...map.values()].sort((a, b) => b.n - a.n).slice(0, n).map((e) => e.name);
  const personnel = [...people.values()]
    .sort((a, b) => b.n - a.n)
    .slice(0, 16)
    .map((e) => ({
      name: e.name,
      roles: [...e.roles.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map((x) => x[0]),
    }));
  return {
    producers: names(producers, 4),
    engineers: names(engineers, 4),
    studios: names(studios, 3),
    personnel,
  };
}

function wikiTitleFromUrl(u) {
  const m = /^https?:\/\/en\.wikipedia\.org\/wiki\/(.+)$/.exec(u || "");
  return m ? decodeURIComponent(m[1]).replace(/_/g, " ") : null;
}

async function wikiIntro(title, ua, fetchImpl) {
  const url =
    WP + "?action=query&format=json&formatversion=2&redirects=1&prop=extracts|pageprops&exintro=1&explaintext=1&titles=" +
    encodeURIComponent(title);
  const d = await getJson(url, ua, fetchImpl);
  const page = d && d.query && d.query.pages && d.query.pages[0];
  if (!page || page.missing || !page.extract) return null;
  if (page.pageprops && "disambiguation" in page.pageprops) return null;
  return { title: page.title, extract: page.extract };
}

// Without a MusicBrainz link: search, and only accept an article that's clearly about this album.
async function wikiSearch(album, artist, ua, fetchImpl) {
  const q = `${album} ${artist} album`;
  const url = WP + "?action=query&format=json&formatversion=2&list=search&srlimit=5&srsearch=" + encodeURIComponent(q);
  const d = await getJson(url, ua, fetchImpl);
  const want = simple(album);
  for (const r of (d.query && d.query.search) || []) {
    const base = simple(r.title.replace(/\s*\([^)]*\)\s*$/, ""));
    if (base !== want) continue;
    const intro = await wikiIntro(r.title, ua, fetchImpl);
    if (intro && looksLikeAlbum(intro.extract, artist)) return intro;
  }
  return null;
}

function looksLikeAlbum(text, artist) {
  const head = simple(text.slice(0, 600));
  const who = simple(artist).replace(/^the/, "");
  return head.includes(who) && /\b(album|record|LP|EP|soundtrack)\b/i.test(text.slice(0, 600));
}

// Keep the first 2-3 paragraphs, under ~1400 characters.
export function paragraphs(extract) {
  const out = [];
  let len = 0;
  for (const p of String(extract || "").split(/\n+/)) {
    const t = p.trim();
    if (t.length < 40) continue; // stray headings or empty lines
    if (out.length >= 2 && len + t.length > 1400) break;
    out.push(t);
    len += t.length;
    if (out.length === 3) break;
  }
  return out;
}

export async function buildNotes({ artist, album, title }, env, fetchImpl = fetch) {
  const ua = userAgent(env);
  const state = {};
  const name = cleanAlbum(album);
  const notes = {
    v: 1,
    found: false,
    artist,
    album: name,
    year: null,
    date: null,
    label: null,
    catno: null,
    producers: [],
    engineers: [],
    studios: [],
    personnel: [],
    wiki: null,
    mb: null,
  };

  let wikiTitle = null, wikidata = null;
  try {
    const q = `releasegroup:${lucene(name)} AND artist:${lucene(artist)}`;
    const s = await mb("/release-group?limit=8&query=" + encodeURIComponent(q), ua, fetchImpl, state);
    const g = s && pickReleaseGroup(s["release-groups"], name, artist);
    if (g) {
      const rg = await mb(`/release-group/${g.id}?inc=url-rels+releases`, ua, fetchImpl, state);
      notes.mb = "https://musicbrainz.org/release-group/" + g.id;
      notes.album = (rg && rg.title) || g.title || name;
      notes.date = (rg && rg["first-release-date"]) || g["first-release-date"] || null;
      notes.year = notes.date ? notes.date.slice(0, 4) : null;
      for (const r of (rg && rg.relations) || []) {
        const u = r.url && r.url.resource;
        if (r.type === "wikipedia" && wikiTitleFromUrl(u)) wikiTitle = wikiTitleFromUrl(u);
        if (r.type === "wikidata" && u) wikidata = u.split("/").pop();
      }
      const pick = pickRelease(rg && rg.releases);
      if (pick) {
        const rel = await mb(
          `/release/${pick.id}?inc=labels+artist-rels+place-rels+recordings+recording-level-rels`,
          ua, fetchImpl, state
        );
        if (rel) {
          const li = (rel["label-info"] || []).find((x) => x.label && x.label.name) || null;
          if (li) {
            notes.label = li.label.name;
            notes.catno = li["catalog-number"] && li["catalog-number"] !== "[none]" ? li["catalog-number"] : null;
          }
          Object.assign(notes, credits(rel));
        }
      }
      notes.found = true;
    }
  } catch (err) {
    notes.mbError = String(err && err.message || err);
  }

  try {
    if (!wikiTitle && wikidata && /^Q\d+$/.test(wikidata)) {
      const d = await getJson(
        WD + "?action=wbgetentities&format=json&props=sitelinks&sitefilter=enwiki&ids=" + wikidata, ua, fetchImpl
      );
      const e = d && d.entities && d.entities[wikidata];
      if (e && e.sitelinks && e.sitelinks.enwiki) wikiTitle = e.sitelinks.enwiki.title;
    }
    let intro = wikiTitle ? await wikiIntro(wikiTitle, ua, fetchImpl) : null;
    if (!intro && !notes.mb) intro = await wikiSearch(name, artist, ua, fetchImpl);
    if (intro) {
      const ps = paragraphs(intro.extract);
      if (ps.length) {
        notes.wiki = {
          title: intro.title,
          url: "https://en.wikipedia.org/wiki/" + encodeURIComponent(intro.title.replace(/ /g, "_")),
          paragraphs: ps,
        };
        notes.found = true;
      }
    }
  } catch (err) {
    notes.wikiError = String(err && err.message || err);
  }
  // A lookup that failed (rather than found nothing) shouldn't be cached for long.
  notes.partial = !!(notes.mbError || notes.wikiError);
  return notes;
}
