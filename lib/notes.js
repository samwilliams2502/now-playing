// Liner notes, built from free sources, Wikipedia first:
//   Wikipedia (CC BY-SA): the album's, the song's and the artist's articles: intro text,
//     infobox (released, recorded, studio, label, producer, genre, length) and Personnel.
//   MusicBrainz (CC0): only when Wikipedia has no article for the album. Release year,
//     label, catalogue number, credits, and its link to a Wikipedia article if it has one.
// Runs in the Worker. Each album, song and artist is cached on its own in the Durable
// Object, so each costs a handful of requests once, ever.

import { cleanName, lookup, getPage, shape } from "./wiki.js";

const MB = "https://musicbrainz.org/ws/2";
const WD = "https://www.wikidata.org/w/api.php";

// MusicBrainz and Wikipedia both ask for a descriptive User-Agent. No personal details:
// set NOTES_CONTACT (a URL or address) as a Worker variable if you want to add one.
export function userAgent(env) {
  const contact = env && env.NOTES_CONTACT ? ` ( ${String(env.NOTES_CONTACT).slice(0, 120)} )` : "";
  return `NowPlayingRecordDisplay/1.0${contact}`;
}

export const NOTES_VERSION = 2;

export const cleanAlbum = cleanName;

const norm = (s) =>
    String(s || "")
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/&/g, " and ")
      .replace(/[^a-z0-9]+/g, " ")
      .trim();

export function albumKey(artist, album) {
  return norm(artist) + "|" + norm(cleanName(album));
}
export function songKey(artist, title) {
  return norm(artist) + "|" + norm(cleanName(title));
}
export function artistKey(artist) {
  return norm(artist);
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

const errText = (err) => String((err && err.message) || err);

// Copy what Wikipedia's album article gives into the card's fields.
function fromWiki(notes, w) {
  notes.wiki = { title: w.title, url: w.url, paragraphs: w.paragraphs };
  if (w.date) { notes.date = w.date; notes.year = w.date.slice(0, 4); }
  if (w.labels.length) notes.label = w.labels.join(" / ");
  if (w.producers.length) notes.producers = w.producers;
  if (w.studios.length) notes.studios = w.studios;
  if (w.personnel.length) notes.personnel = w.personnel;
  notes.genres = w.genres;
  notes.recorded = w.recorded;
  notes.length = w.length;
  notes.found = true;
}

// MusicBrainz, for albums Wikipedia doesn't have (or we couldn't match).
async function fromMusicBrainz(notes, name, artist, ua, fetchImpl) {
  const state = {};
  let wikiTitle = null, wikidata = null;
  const q = `releasegroup:${lucene(name)} AND artist:${lucene(artist)}`;
  const s = await mb("/release-group?limit=8&query=" + encodeURIComponent(q), ua, fetchImpl, state);
  const g = s && pickReleaseGroup(s["release-groups"], name, artist);
  if (!g) return null;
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
  // MusicBrainz often knows the album's Wikipedia article even when our own matching missed it.
  if (!wikiTitle && wikidata && /^Q\d+$/.test(wikidata)) {
    const d = await getJson(
      WD + "?action=wbgetentities&format=json&props=sitelinks&sitefilter=enwiki&ids=" + wikidata, ua, fetchImpl
    );
    const e = d && d.entities && d.entities[wikidata];
    if (e && e.sitelinks && e.sitelinks.enwiki) wikiTitle = e.sitelinks.enwiki.title;
  }
  return wikiTitle;
}

// The album part of the notes.
export async function buildAlbum({ artist, album }, env, fetchImpl = fetch) {
  const ua = userAgent(env);
  const name = cleanName(album);
  const notes = {
    v: NOTES_VERSION,
    found: false,
    artist,
    album: name,
    year: null,
    date: null,
    label: null,
    catno: null,
    recorded: null,
    length: null,
    genres: [],
    producers: [],
    engineers: [],
    studios: [],
    personnel: [],
    wiki: null,
    mb: null,
  };
  if (!name) return notes;

  try {
    const w = await lookup("album", name, artist, ua, fetchImpl);
    if (w) fromWiki(notes, w);
  } catch (err) {
    notes.wikiError = errText(err);
  }
  if (!notes.wiki) {
    try {
      const linked = await fromMusicBrainz(notes, name, artist, ua, fetchImpl);
      if (linked) {
        const page = await getPage(linked, ua, fetchImpl);
        if (page) {
          const w = shape("album", page);
          if (w.paragraphs.length) {
            // MusicBrainz credits stay; Wikipedia fills the story and any gaps.
            const keep = { label: notes.label, producers: notes.producers, studios: notes.studios, personnel: notes.personnel, date: notes.date, year: notes.year };
            fromWiki(notes, w);
            for (const k of Object.keys(keep)) {
              const v = keep[k];
              if (v && (!Array.isArray(v) || v.length)) notes[k] = v;
            }
          }
        }
      }
    } catch (err) {
      notes.mbError = errText(err);
    }
  }
  // A lookup that failed (rather than found nothing) shouldn't be cached for long.
  notes.partial = !notes.wiki && !!(notes.mbError || notes.wikiError);
  return notes;
}

// The song's and the artist's own articles. Null when Wikipedia has nothing that fits;
// { error } when the lookup failed.
export async function buildPart(kind, name, artist, env, fetchImpl = fetch) {
  try {
    const w = await lookup(kind, kind === "song" ? cleanName(name) : name, artist, userAgent(env), fetchImpl);
    return { v: NOTES_VERSION, found: !!w, page: w };
  } catch (err) {
    return { v: NOTES_VERSION, found: false, page: null, partial: true, error: errText(err) };
  }
}
