// Enya NOVA Go Sonic BLE protocol (reverse engineered from Enya Music 4.4.0).
//
// Frame: AA 55 | LEN | HIGH | LOW | DATA... | CHK | 55 AA
//   LEN  = DATA.length + 5
//   HIGH = 0x00 set, 0x10 query (or device notify), 0x20 response
//   CHK  = 0xFF - ((LEN + HIGH + LOW + sum(DATA)) % 256)
// Total frame size = LEN + 3 bytes.

export const SERVICE_UUID = "0000ab11-0000-1000-8000-00805f9b34fb";
export const WRITE_UUID = "0000ab12-0000-1000-8000-00805f9b34fb";
export const NOTIFY_UUID = "0000ab13-0000-1000-8000-00805f9b34fb";
export const DEVICE_NAME_PREFIX = "NOVA Go Sonic";

export const HIGH = { SET: 0x00, QUERY: 0x10, RESPONSE: 0x20 };

export const CMD = {
  MIX_GUITAR: 0x00,
  MIX_OTG: 0x01,
  MIX_BT: 0x02,
  MIX_BOX: 0x03,
  MIX_EAR: 0x04,
  MIX_LINE: 0x05,
  AMP: 0x06,
  EQ: 0x07,
  MOD: 0x08,
  NOISE_GATE: 0x09,
  DELAY: 0x0a,
  REVERB: 0x0b,
  TIMBRE: 0x0c,
  RECOVERY: 0x0d,
  AUTO_SHUTDOWN: 0x0e,
  ACTIVE: 0x0f,
  DEVICE_INFO: 0x10,
  CHARGE: 0x11,
};

// The four guitar modes (the TIMBRE "bank" byte). Each mode stores its own preset and effect chain.
export const MODES = ["Clean", "Overdrive", "Distortion", "High Gain"];
// LED colour the guitar shows for each mode (ring around the control knob).
export const MODE_COLORS = ["#22ff5e", "#2f6bff", "#14e6ff", "#ff2bdc"];
export const MODE_SHORT = ["CLN", "OD", "DST", "HI-G"];

export const AMP_TYPES = ["Deluxe Clean", "100 Dist"];
export const MOD_TYPES = ["Chorus", "Tremolo", "Vibrato"];
export const EQ_BANDS = ["80", "240", "750", "2.2k", "6.6k"];

export const MIX_CHANNELS = [
  { cmd: CMD.MIX_GUITAR, key: "guitar", label: "Guitar" },
  { cmd: CMD.MIX_OTG, key: "otg", label: "OTG / USB" },
  { cmd: CMD.MIX_BT, key: "bt", label: "Bluetooth" },
  { cmd: CMD.MIX_BOX, key: "box", label: "Speaker" },
  { cmd: CMD.MIX_EAR, key: "ear", label: "Headphone" },
  { cmd: CMD.MIX_LINE, key: "line", label: "Line Out" },
];

// Commands read on connect, in this order.
export const QUERY_ORDER = [
  CMD.DEVICE_INFO, CMD.CHARGE, CMD.AMP, CMD.EQ, CMD.MOD, CMD.NOISE_GATE,
  CMD.DELAY, CMD.REVERB, CMD.TIMBRE, ...MIX_CHANNELS.map((c) => c.cmd),
  CMD.AUTO_SHUTDOWN,
];

const clampByte = (v, min = 0, max = 100) => Math.max(min, Math.min(max, Math.round(v))) & 0xff;

export function buildFrame(high, low, data = []) {
  const body = [data.length + 5, high, low, ...data];
  const sum = body.reduce((a, b) => a + b, 0);
  return new Uint8Array([0xaa, 0x55, ...body, 0xff - (sum % 256), 0x55, 0xaa]);
}

export const buildQuery = (low) => buildFrame(HIGH.QUERY, low);

export function toHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0").toUpperCase()).join(" ");
}

// Streaming parser: feed notification chunks, get complete validated frames back.
export class FrameParser {
  constructor() {
    this.buf = [];
  }

  push(chunk) {
    this.buf.push(...chunk);
    const frames = [];
    for (;;) {
      const start = this.buf.findIndex((b, i) => b === 0xaa && this.buf[i + 1] === 0x55);
      if (start < 0) {
        this.buf = this.buf.length && this.buf[this.buf.length - 1] === 0xaa ? [0xaa] : [];
        break;
      }
      if (start > 0) this.buf = this.buf.slice(start);
      if (this.buf.length < 3) break;
      const len = this.buf[2];
      const total = len + 3;
      if (len < 5) {
        this.buf = this.buf.slice(2);
        continue;
      }
      if (this.buf.length < total) break;
      const raw = this.buf.slice(0, total);
      this.buf = this.buf.slice(total);
      const body = raw.slice(2, total - 3);
      const chk = raw[total - 3];
      const valid = 0xff - (body.reduce((a, b) => a + b, 0) % 256) === chk
        && raw[total - 2] === 0x55 && raw[total - 1] === 0xaa;
      frames.push({ raw: new Uint8Array(raw), high: body[1], low: body[2], data: body.slice(3), valid });
    }
    return frames;
  }
}

// ---------- Decoders: response DATA bytes -> plain objects ----------

export function decode(low, d) {
  switch (low) {
    case CMD.AMP:
      return {
        on: d[0] === 1, type: d[1], gain: d[2], master: d[3], bass: d[4],
        middle: d[5], treble: d[6], presence: d.length > 7 ? d[7] : 0,
      };
    case CMD.EQ:
      // Pregain raw 0..12 is inverted: dB = 6 - raw. Bands raw 0..24: dB = raw - 12.
      return { on: d[0] === 1, pregainDb: 6 - d[1], bandsDb: d.slice(2, 7).map((v) => v - 12) };
    case CMD.MOD:
      return { on: d[0] === 1, type: d[1], rate: d[2], depth: d[3] };
    case CMD.NOISE_GATE:
      return { on: d[0] === 1, threshold: d[1], attack: d[2], release: d[3], hold: d[4] };
    case CMD.DELAY:
      return { on: d[0] === 1, time: (d[1] << 8) | d[2], level: d[3], feedback: d[4] };
    case CMD.REVERB:
      return { on: d[0] === 1, level: d[1], decay: d[2] };
    case CMD.TIMBRE:
      return { bank: d[0], presets: d.slice(1, 5) };
    case CMD.CHARGE:
      return { battery: d[0] };
    case CMD.DEVICE_INFO:
      return { raw: toHex(d) };
    case CMD.AUTO_SHUTDOWN:
      return { value: d[0] };
    default:
      if (low <= CMD.MIX_LINE) return { level: d[0] };
      return { raw: toHex(d) };
  }
}

// ---------- Encoders: plain objects -> SET frames ----------

export function encodeAmp(a) {
  const data = [a.on ? 1 : 0, a.type & 0xff, clampByte(a.gain), clampByte(a.master),
    clampByte(a.bass), clampByte(a.middle), clampByte(a.treble)];
  // Presence only exists on the Dist amp (type != 0), matching the app.
  if (a.type !== 0) data.push(clampByte(a.presence));
  return buildFrame(HIGH.SET, CMD.AMP, data);
}

export function encodeEq(e) {
  const pregainRaw = clampByte(6 - e.pregainDb, 0, 12);
  const bands = e.bandsDb.map((db) => clampByte(db + 12, 0, 24));
  return buildFrame(HIGH.SET, CMD.EQ, [e.on ? 1 : 0, pregainRaw, ...bands]);
}

export function encodeMod(m) {
  return buildFrame(HIGH.SET, CMD.MOD, [m.on ? 1 : 0, clampByte(m.type, 0, 2), clampByte(m.rate), clampByte(m.depth)]);
}

export function encodeNoiseGate(n) {
  return buildFrame(HIGH.SET, CMD.NOISE_GATE, [n.on ? 1 : 0, clampByte(n.threshold),
    clampByte(n.attack), clampByte(n.release), clampByte(n.hold)]);
}

export function encodeDelay(dl) {
  const t = Math.max(0, Math.min(600, Math.round(dl.time)));
  return buildFrame(HIGH.SET, CMD.DELAY, [dl.on ? 1 : 0, (t >> 8) & 0xff, t & 0xff,
    clampByte(dl.level), clampByte(dl.feedback)]);
}

export function encodeReverb(r) {
  return buildFrame(HIGH.SET, CMD.REVERB, [r.on ? 1 : 0, clampByte(r.level), clampByte(r.decay)]);
}

export function encodeTimbre(t) {
  return buildFrame(HIGH.SET, CMD.TIMBRE, [clampByte(t.bank, 0, 3), ...t.presets.map((p) => p & 0xff)]);
}

// ---------- AI tone sanitizing ----------

const num = (v, min, max, fallback) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : fallback;
};
const bool = (v, fallback) => (typeof v === "boolean" ? v : v === 1 || v === "1" || v === "true" ? true
  : v === 0 || v === "0" || v === "false" ? false : fallback);

// Merges an untrusted AI tone into the current state, clamping every value to its legal range.
export function sanitizeTone(tone, current) {
  const t = tone && typeof tone === "object" ? tone : {};
  const pick = (mod) => (t[mod] && typeof t[mod] === "object" ? t[mod] : {});
  const c = current;
  const amp = pick("amp");
  const eq = pick("eq");
  const mod = pick("mod");
  const gate = pick("gate");
  const delay = pick("delay");
  const reverb = pick("reverb");
  const bands = Array.isArray(eq.bandsDb) ? eq.bandsDb : [];
  return {
    amp: {
      on: bool(amp.on, c.amp.on), type: num(amp.type, 0, 1, c.amp.type),
      gain: num(amp.gain, 0, 100, c.amp.gain), master: num(amp.master, 0, 100, c.amp.master),
      bass: num(amp.bass, 0, 100, c.amp.bass), middle: num(amp.middle, 0, 100, c.amp.middle),
      treble: num(amp.treble, 0, 100, c.amp.treble), presence: num(amp.presence, 0, 100, c.amp.presence),
    },
    eq: {
      on: bool(eq.on, c.eq.on), pregainDb: num(eq.pregainDb, -6, 6, c.eq.pregainDb),
      bandsDb: c.eq.bandsDb.map((d, i) => num(bands[i], -12, 12, d)),
    },
    mod: {
      on: bool(mod.on, c.mod.on), type: num(mod.type, 0, 2, c.mod.type),
      rate: num(mod.rate, 0, 100, c.mod.rate), depth: num(mod.depth, 0, 100, c.mod.depth),
    },
    gate: {
      on: bool(gate.on, c.gate.on), threshold: num(gate.threshold, 0, 100, c.gate.threshold),
      attack: num(gate.attack, 0, 100, c.gate.attack), release: num(gate.release, 0, 100, c.gate.release),
      hold: num(gate.hold, 0, 100, c.gate.hold),
    },
    delay: {
      on: bool(delay.on, c.delay.on), time: num(delay.time, 0, 600, c.delay.time),
      level: num(delay.level, 0, 100, c.delay.level), feedback: num(delay.feedback, 0, 100, c.delay.feedback),
    },
    reverb: {
      on: bool(reverb.on, c.reverb.on), level: num(reverb.level, 0, 100, c.reverb.level),
      decay: num(reverb.decay, 0, 100, c.reverb.decay),
    },
  };
}

// Enya cloud preset (NovaGoSonicVO) -> tone. Cloud values are the raw BLE bytes the app sends.
export function fromEnya(vo) {
  if (!vo || typeof vo !== "object") return null;
  const o = (x) => (x && typeof x === "object" ? x : {});
  const n = (v, d = 0) => (Number.isFinite(Number(v)) && v !== null ? Number(v) : d);
  const on = (x) => n(x.toneSwitch) === 1;
  const amp = o(vo.loudspeakerBox), eq = o(vo.eq), fx = o(vo.fx), gate = o(vo.noiseReduction);
  const delay = o(vo.delay), reverb = o(vo.reverb);
  const type = n(amp.type);
  return {
    amp: {
      on: on(amp), type, gain: type === 0 ? n(amp.volume) : n(amp.preamp, n(amp.volume)),
      master: n(amp.master), bass: n(amp.bass), middle: n(amp.middle), treble: n(amp.treble), presence: n(amp.presence),
    },
    eq: { on: on(eq), pregainDb: 6 - n(eq.pregain, 6), bandsDb: ["80", "240", "750", "2200", "6600"].map((k) => n(eq[k], 12) - 12) },
    mod: { on: on(fx), type: n(fx.type), rate: n(fx.rate), depth: n(fx.depth) },
    gate: { on: on(gate), threshold: n(gate.threshold), attack: n(gate.attack), release: n(gate.release), hold: n(gate.hold) },
    delay: { on: on(delay), time: n(delay.time), level: n(delay.level), feedback: n(delay.feedback) },
    reverb: { on: on(reverb), level: n(reverb.level), decay: n(reverb.decay) },
  };
}

export function encodeMix(cmd, level) {
  return buildFrame(HIGH.SET, cmd, [clampByte(level)]);
}
