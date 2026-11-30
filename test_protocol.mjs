// Offline checks of protocol.js against frames captured from the real guitar.
import assert from "node:assert/strict";
import * as P from "./protocol.js";

const hex = (s) => s.split(" ").map((x) => parseInt(x, 16));

// Queries must match what scan.py sent and the guitar answered.
assert.equal(P.toHex(P.buildQuery(P.CMD.DEVICE_INFO)), "AA 55 05 10 10 DA 55 AA");
assert.equal(P.toHex(P.buildQuery(P.CMD.AMP)), "AA 55 05 10 06 E4 55 AA");

// Captured responses, fed in odd-sized chunks to exercise the stream parser.
const captured = [
  "AA 55 0D 20 06 01 01 28 50 30 2A 46 00 B2 55 AA",
  "AA 55 0C 20 07 01 04 0B 0D 0D 0D 0F 86 55 AA",
  "AA 55 09 20 08 00 02 19 23 90 55 AA",
  "AA 55 0A 20 0A 00 01 40 0C 14 6A 55 AA",
  "AA 55 06 20 11 4C 7C 55 AA",
];
const stream = captured.flatMap(hex);
const parser = new P.FrameParser();
const frames = [];
for (let i = 0; i < stream.length; i += 7) frames.push(...parser.push(stream.slice(i, i + 7)));
assert.equal(frames.length, captured.length);
assert.ok(frames.every((f) => f.valid && f.high === 0x20));

const amp = P.decode(frames[0].low, frames[0].data);
assert.deepEqual(amp, { on: true, type: 1, gain: 40, master: 80, bass: 48, middle: 42, treble: 70, presence: 0 });
const eq = P.decode(frames[1].low, frames[1].data);
assert.deepEqual(eq, { on: true, pregainDb: 2, bandsDb: [-1, 1, 1, 1, 3] });
assert.deepEqual(P.decode(frames[2].low, frames[2].data), { on: false, type: 2, rate: 25, depth: 35 });
assert.deepEqual(P.decode(frames[3].low, frames[3].data), { on: false, time: 320, level: 12, feedback: 20 });
assert.deepEqual(P.decode(frames[4].low, frames[4].data), { battery: 76 });

// Round trip: re-encoding the decoded state must reproduce the device's own payloads.
assert.deepEqual(Array.from(P.encodeAmp(amp)).slice(5, -3), hex("01 01 28 50 30 2A 46 00"));
assert.deepEqual(Array.from(P.encodeEq(eq)).slice(5, -3), hex("01 04 0B 0D 0D 0D 0F"));
assert.deepEqual(Array.from(P.encodeDelay({ on: false, time: 320, level: 12, feedback: 20 })).slice(5, -3), hex("00 01 40 0C 14"));

// Clean amp has no presence byte.
assert.equal(P.toHex(P.encodeAmp({ on: true, type: 0, gain: 50, master: 50, bass: 50, middle: 50, treble: 50, presence: 99 })),
  "AA 55 0C 00 06 01 00 32 32 32 32 32 F2 55 AA");

// AI tone sanitizing: clamps out-of-range values and keeps current values for missing fields.
const current = {
  amp, eq,
  mod: { on: false, type: 2, rate: 25, depth: 35 },
  gate: { on: false, threshold: 50, attack: 30, release: 25, hold: 0 },
  delay: { on: false, time: 320, level: 12, feedback: 20 },
  reverb: { on: true, level: 25, decay: 35 },
};
const s = P.sanitizeTone({
  amp: { type: 5, gain: 150, treble: "60" },
  eq: { bandsDb: [20, -30, 2.6] },
  delay: { on: "true", time: 9999 },
  reverb: null,
}, current);
assert.equal(s.amp.type, 1);
assert.equal(s.amp.gain, 100);
assert.equal(s.amp.treble, 60);
assert.equal(s.amp.master, 80);
assert.deepEqual(s.eq.bandsDb, [12, -12, 3, 1, 3]);
assert.equal(s.delay.on, true);
assert.equal(s.delay.time, 600);
assert.deepEqual(s.reverb, current.reverb);
assert.deepEqual(P.sanitizeTone("garbage", current).mod, current.mod);

console.log("all protocol checks passed");
