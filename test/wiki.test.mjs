import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cleanName, artistNames, infobox, items, one, personnel, shape, findPage, fits } from "../lib/wiki.js";

const rumours = readFileSync(new URL("./fixtures/rumours.wikitext", import.meta.url), "utf8");

test("cleanName strips edition and version suffixes", () => {
  assert.equal(cleanName("Rumours (Super Deluxe)"), "Rumours");
  assert.equal(cleanName("Rumours (2004 Remaster) [Deluxe Edition]"), "Rumours");
  assert.equal(cleanName("Dreams - 2004 Remaster"), "Dreams");
  assert.equal(cleanName("Teardrop - Single"), "Teardrop");
  assert.equal(cleanName("Get Lucky (feat. Pharrell Williams) - Radio Edit"), "Get Lucky");
  assert.equal(cleanName("(I Can't Get No) Satisfaction"), "(I Can't Get No) Satisfaction");
  assert.equal(cleanName("Live Forever"), "Live Forever");
  assert.equal(cleanName("Hey Jude - Remastered 2015"), "Hey Jude");
});

test("artistNames keeps the full credit first", () => {
  assert.deepEqual(artistNames("Simon & Garfunkel"), ["Simon & Garfunkel", "Simon"]);
  assert.deepEqual(artistNames("Daft Punk feat. Pharrell Williams"), ["Daft Punk feat. Pharrell Williams", "Daft Punk"]);
  assert.deepEqual(artistNames("Fleetwood Mac"), ["Fleetwood Mac"]);
});

test("infobox fields come out as clean text", () => {
  const box = infobox(rumours);
  assert.equal(box._kind, "album");
  assert.deepEqual(items(box.genre), ["Pop rock", "soft rock"]);
  assert.deepEqual(items(box.producer), ["Fleetwood Mac", "Ken Caillat", "Richard Dashut"]);
  assert.deepEqual(items(box.label), ["Warner Bros."]);
  assert.equal(one(box.length), "39:03");
  assert.equal(items(box.studio)[0], "Criteria (Miami)");
  assert.equal(items(box.studio)[3], "Producer's Workshop");
});

test("personnel section", () => {
  const p = personnel(rumours);
  assert.deepEqual(p[0], { name: "Lindsey Buckingham", roles: ["guitars", "vocals", "percussion"] });
  assert.deepEqual(p.find((x) => x.name === "Christine McVie").roles, ["keyboards", "synthesizer", "vocals", "vibraphone"]);
  assert.deepEqual(p.find((x) => x.name === "Richard Dashut").roles, ["producers", "engineers"]);
  assert.ok(!p.find((x) => /Not a person/.test(x.name)));
});

test("shape album", () => {
  const s = shape("album", { title: "Rumours (album)", extract: "Rumours is the eleventh studio album by the British-American rock band Fleetwood Mac, released on 4 February 1977.", wikitext: rumours });
  assert.equal(s.date, "1977-02-04");
  assert.equal(s.recorded, "February–August 1976");
  assert.equal(s.paragraphs.length, 1);
  assert.equal(s.url, "https://en.wikipedia.org/wiki/Rumours_(album)");
});

test("fits rejects wrong kinds and disambiguation", () => {
  const a = ["Fleetwood Mac"];
  assert.ok(fits("album", { title: "Rumours (album)", description: "1977 studio album by Fleetwood Mac" }, a, "Rumours"));
  assert.ok(!fits("album", { title: "Rumors (disambiguation)", description: "Topics referred to by the same term", pageprops: { disambiguation: "" } }, a, "Rumours"));
  assert.ok(!fits("album", { title: "Dreams (Fleetwood Mac song)", description: "1977 single by Fleetwood Mac" }, a, "Dreams"));
  assert.ok(fits("song", { title: "Dreams (Fleetwood Mac song)", description: "1977 single by Fleetwood Mac" }, a, "Dreams"));
  assert.ok(!fits("song", { title: "Dream", description: "Phenomenon of the mind while sleeping" }, a, "Dreams"));
  assert.ok(fits("artist", { title: "Fleetwood Mac", description: "British and American rock band" }, a, "Fleetwood Mac"));
  assert.ok(!fits("album", { title: "Rumours", description: "1977 studio album by Someone Else" }, a, "Rumours"));
});

// The answer Wikipedia gave (2026-12-17) for the candidate titles of Rumours / Dreams.
const LIVE = {"batchcomplete":true,"query":{"redirects":[{"from":"Dreams (song)","to":"Dreams (disambiguation)","tofragment":"Songs"},{"from":"Fleetwood Mac (band)","to":"Fleetwood Mac"},{"from":"Dreams","to":"Dream"},{"from":"Rumours","to":"Rumors (disambiguation)"},{"from":"Rumours (Fleetwood Mac album)","to":"Rumours (album)"}],"pages":[{"pageid":11787,"ns":0,"title":"Fleetwood Mac","description":"British and American rock band"},{"pageid":44785,"ns":0,"title":"Dream","description":"Phenomenon of the mind while sleeping"},{"pageid":179293,"ns":0,"title":"Rumours (album)","description":"1977 studio album by Fleetwood Mac"},{"pageid":2980080,"ns":0,"title":"Dreams (Fleetwood Mac song)","description":"1977 single by Fleetwood Mac"},{"pageid":6147864,"ns":0,"title":"Dreams (disambiguation)","description":"Topics referred to by the same term","pageprops":{"disambiguation":""}},{"pageid":68973301,"ns":0,"title":"Rumors (disambiguation)","description":"Topics referred to by the same term","pageprops":{"disambiguation":""}}]}};
const SEARCH = {"query":{"pages":[{"title":"Denial-of-service attack","index":5,"description":"Type of cyber-attack"},{"title":"Massive Attack","index":4,"description":"English trip hop group"},{"title":"Teardrop (song)","index":1,"description":"1998 single by Massive Attack"},{"title":"Angel (Massive Attack song)","index":2,"description":"1998 single by Massive Attack"}]}};

function fakeFetch(answers) {
  const calls = [];
  const f = async (url) => {
    calls.push(decodeURIComponent(url));
    const body = /generator=search/.test(url) ? answers.search : answers.titles;
    return { ok: true, status: 200, json: async () => body };
  };
  f.calls = calls;
  return f;
}

test("findPage picks the album, song and artist from one titles request", async () => {
  const f = fakeFetch({ titles: LIVE });
  assert.equal(await findPage("album", "Rumours", "Fleetwood Mac", "t", f), "Rumours (album)");
  assert.equal(await findPage("song", "Dreams", "Fleetwood Mac", "t", f), "Dreams (Fleetwood Mac song)");
  assert.equal(await findPage("artist", "Fleetwood Mac", "Fleetwood Mac", "t", f), "Fleetwood Mac");
  assert.equal(f.calls.length, 3);
});

test("findPage falls back to search", async () => {
  const f = fakeFetch({ titles: { query: { pages: [] } }, search: SEARCH });
  assert.equal(await findPage("song", "Teardrop", "Massive Attack", "t", f), "Teardrop (song)");
  assert.ok(/gsrsearch=Teardrop Massive Attack song/.test(f.calls[1]));
});

test("wikiCase lowers short words except at the ends", async () => {
  const { wikiCase } = await import("../lib/wiki.js");
  assert.equal(wikiCase("Here Comes The Sun"), "Here Comes the Sun");
  assert.equal(wikiCase("The Dark Side Of The Moon"), "The Dark Side of the Moon");
  assert.equal(wikiCase("Let It Be"), "Let It Be");
});

test("song and artist infoboxes", () => {
  const read = (f) => readFileSync(new URL("./fixtures/" + f, import.meta.url), "utf8");
  const t = shape("song", { title: "Teardrop (song)", extract: "", wikitext: read("teardrop.wikitext") });
  assert.equal(t.date, "1998-04-27");
  assert.deepEqual(t.writers, ["Robert Del Naja", "Elizabeth Fraser", "Grantley Marshall", "Andrew Vowles"]);
  assert.deepEqual(t.producers, ["Neil Davidge", "Massive Attack"]);
  assert.equal(t.bside, "Euro Zero Zero");
  assert.equal(t.length, "5:31");
  const d = shape("song", { title: "Dreams (Fleetwood Mac song)", extract: "", wikitext: read("dreams.wikitext") });
  assert.equal(d.date, "1977-03-24");
  assert.deepEqual(d.writers, ["Stevie Nicks"]);
  assert.deepEqual(d.producers, ["Fleetwood Mac", "Ken Caillat", "Richard Dashut"]);
  assert.deepEqual(d.genres, ["Soft rock"]);
  assert.equal(d.bside, "Songbird");
  const m = shape("artist", { title: "Massive Attack", extract: "", wikitext: read("massive-attack.wikitext") });
  assert.equal(m.origin, "Bristol, England");
  assert.equal(m.years, "1988–present");
  assert.deepEqual(m.genres, ["Trip hop", "electronic"]);
  assert.deepEqual(m.members, ["3D", "Daddy G"]);
});
