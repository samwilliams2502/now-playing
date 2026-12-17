// Gap detector: turns a stream of mic levels into "a track started" / "the side ended".
//
// Vinyl through a room mic never goes truly silent (surface noise, the room), so a gap
// is a big drop below the recent music level, not an absolute threshold. Levels are
// in dBFS. Everything is in seconds of audio, so it can be tested off-line.
//
// States: "idle" (needle up / nothing), "playing", "gap" (quiet, waiting to see if it's
// a track gap or the end of the side).
// Events (returned from push()): "start" (music began after idle), "track" (music
// resumed after a gap: probably a new track), "gap" (quiet started), "stop" (side over).

export function Detector(opts) {
  const o = Object.assign(
    {
      gapDb: 11,        // a gap is this far below the music level...
      gapSec: 1.1,      // ...for at least this long
      resumeDb: 9,      // music is back when within this of the music level
      resumeSec: 0.4,
      startDb: 10,      // from idle: this far above the noise floor...
      startSec: 1.5,    // ...for this long
      minAbsDb: -72,    // and above this, whatever the floor says
      busyDb: 2.2,      // or: level wobbling like music (std dev, dB)...
      busySec: 4,       // ...for this long, above minAbsDb (music already on at switch-on)
      idleSec: 22,      // quiet this long = side over / needle up
      minTrackSec: 25,  // ignore "gaps" this soon after a track started
    },
    opts || {}
  );
  this.o = o;
  this.state = "idle";
  this.level = -90;  // smoothed level
  this.floor = -70;  // noise floor estimate
  this.music = -30;  // recent music level
  this.t = 0;        // audio clock, seconds
  this.since = 0;    // when the current state began
  this.cand = 0;     // how long the candidate condition has held
  this.trackStart = 0;
  this.hist = [];    // recent block levels (dB), for the "sounds like music" test
  this.wobble = 0;
}

Detector.prototype.push = function (rms, dt) {
  const o = this.o;
  const db = 20 * Math.log10(rms + 1e-9);
  this.t += dt;
  // Fast attack, slower release, like a real meter: about 0.3 s.
  const a = 1 - Math.exp(-dt / (db > this.level ? 0.12 : 0.3));
  this.level += (db - this.level) * a;
  const L = this.level;
  let ev = null;

  // Short-term wobble of the level: music moves around, room tone and hum don't.
  this.hist.push(db);
  if (this.hist.length > Math.round(3 / dt)) this.hist.shift();
  let m = 0;
  for (let i = 0; i < this.hist.length; i++) m += this.hist[i];
  m /= this.hist.length;
  let v = 0;
  for (let i = 0; i < this.hist.length; i++) v += (this.hist[i] - m) * (this.hist[i] - m);
  this.wobble = Math.sqrt(v / this.hist.length);

  if (this.state === "idle") {
    // Learn the background: follow quiet moments down fast, rise only very slowly,
    // so music that was already playing at switch-on isn't learned as "background".
    if (this.t < 0.6 || L < this.floor) this.floor += (L - this.floor) * (1 - Math.exp(-dt / 0.6));
    else this.floor += (L - this.floor) * (1 - Math.exp(-dt / 45));
    const loud = L > Math.max(this.floor + o.startDb, o.minAbsDb);
    const busy = this.hist.length * dt > 2.5 && this.wobble > o.busyDb && L > o.minAbsDb;
    this.cand = loud ? this.cand + dt : busy ? this.cand + dt * (o.startSec / o.busySec) : 0;
    if (this.cand >= o.startSec) {
      this.music = L;
      this._go("playing");
      this.trackStart = this.t - this.cand;
      ev = "start";
    }
  } else if (this.state === "playing") {
    // Floor: follow quiet moments down quickly, creep up slowly.
    if (L < this.floor) this.floor += (L - this.floor) * (1 - Math.exp(-dt / 0.5));
    else this.floor += Math.min(0.03 * dt, L - this.floor);
    const quietLine = Math.max(this.music - o.gapDb, this.floor + 3);
    const quiet = L < quietLine && this.t - this.trackStart > o.minTrackSec;
    if (!quiet) this.music += (L - this.music) * (1 - Math.exp(-dt / 8));
    this.cand = quiet ? this.cand + dt : 0;
    if (this.cand >= o.gapSec) {
      this._go("gap");
      ev = "gap";
    }
  } else if (this.state === "gap") {
    if (L < this.floor) this.floor += (L - this.floor) * (1 - Math.exp(-dt / 1));
    // Back if near the music level, or clearly above the gap's noise (a quiet intro).
    const back = L > Math.max(o.minAbsDb, Math.min(this.music - o.resumeDb, this.floor + 10));
    this.cand = back ? this.cand + dt : 0;
    if (this.cand >= o.resumeSec) {
      this._go("playing");
      this.trackStart = this.t - this.cand;
      ev = "track";
    } else if (this.t - this.since >= o.idleSec) {
      this._go("idle");
      ev = "stop";
    }
  }
  return ev;
};

// Treat it as playing now (the record was tapped to identify).
Detector.prototype.force = function () {
  if (this.state === "playing") return;
  this.music = Math.max(this.level, this.floor + 6);
  this._go("playing");
  this.trackStart = this.t;
};

Detector.prototype._go = function (s) {
  this.state = s;
  this.since = this.t;
  this.cand = 0;
};

// Snapshot for the debug overlay.
Detector.prototype.debug = function () {
  return {
    state: this.state,
    wobble: this.wobble,
    level: this.level,
    floor: this.floor,
    music: this.music,
    inState: this.t - this.since,
  };
};
