// Device state, BLE transport, AI and tone memory. No rendering here:
// the 3D scene and the HTML panels both talk to this module and listen to its events.
import * as P from "./protocol.js";

export { P };

// ---------- State ----------

export const state = {
  amp: { on: false, type: 0, gain: 0, master: 0, bass: 0, middle: 0, treble: 0, presence: 0 },
  eq: { on: false, pregainDb: 0, bandsDb: [0, 0, 0, 0, 0] },
  mod: { on: false, type: 0, rate: 0, depth: 0 },
  gate: { on: false, threshold: 0, attack: 0, release: 0, hold: 0 },
  delay: { on: false, time: 0, level: 0, feedback: 0 },
  reverb: { on: false, level: 0, decay: 0 },
  timbre: { bank: 0, presets: [0, 0, 0, 0] },
  mix: Object.fromEntries(P.MIX_CHANNELS.map((c) => [c.key, 0])),
};

export const link = { connected: false, battery: null, deviceName: "", devInfo: "" };

// ---------- Events ----------

const bus = new EventTarget();
export const emit = (type, detail = {}) => bus.dispatchEvent(new CustomEvent(type, { detail }));
export const on = (type, fn) => bus.addEventListener(type, (e) => fn(e.detail));

// ---------- Device catalogue (shared by scene and panels) ----------

export const DEVICES = {
  timbre: { title: "Mode Selector", sub: "4 channel" },
  gate: { title: "Noise Gate", sub: "Silencer" },
  amp: { title: "Amplifier", sub: "Deluxe Clean / 100 Dist" },
  eq: { title: "Graphic EQ", sub: "5 band" },
  mod: { title: "Modulation", sub: "Chorus / Tremolo / Vibrato" },
  delay: { title: "Echo", sub: "Digital delay" },
  reverb: { title: "Hall", sub: "Reverb" },
  mix: { title: "Output Mixer", sub: "6 channel" },
};
export const DEVICE_ORDER = ["timbre", "gate", "amp", "eq", "mod", "delay", "reverb", "mix"];

// Knob parameters per device. Label may be a function of state.
export const KNOBS = {
  amp: [
    { key: "gain", label: () => (state.amp.type === 0 ? "Volume" : "Preamp") },
    { key: "bass", label: "Bass" },
    { key: "middle", label: "Middle" },
    { key: "treble", label: "Treble" },
    { key: "presence", label: "Presence", distOnly: true },
    { key: "master", label: "Master" },
  ],
  gate: [
    { key: "threshold", label: "Threshold" },
    { key: "attack", label: "Attack" },
    { key: "release", label: "Release" },
    { key: "hold", label: "Hold" },
  ],
  mod: [{ key: "rate", label: "Rate" }, { key: "depth", label: "Depth" }],
  delay: [
    { key: "time", label: "Time", unit: "ms" },
    { key: "level", label: "Level" },
    { key: "feedback", label: "Repeats" },
  ],
  reverb: [{ key: "level", label: "Level" }, { key: "decay", label: "Decay" }],
};
export const MIX_SHORT = { guitar: "GTR", otg: "USB", bt: "BT", box: "SPKR", ear: "PHONE", line: "LINE" };

export const labelOf = (p) => (typeof p.label === "function" ? p.label() : p.label);

export function limits(mod, key) {
  if (mod === "eq") return key === "pregainDb" ? { min: -6, max: 6 } : { min: -12, max: 12 };
  if (mod === "delay" && key === "time") return { min: 0, max: 600 };
  return { min: 0, max: 100 };
}

export function getParam(mod, key, index) {
  if (mod === "mix") return state.mix[key];
  if (mod === "eq" && key === "bandsDb") return state.eq.bandsDb[index];
  return state[mod][key];
}

export const fmtParam = (mod, key, v) => {
  if (mod === "eq") return `${v > 0 ? "+" : ""}${v} dB`;
  if (mod === "delay" && key === "time") return `${v} ms`;
  return String(v);
};

// ---------- BLE transport ----------

const ENCODERS = {
  amp: () => P.encodeAmp(state.amp),
  eq: () => P.encodeEq(state.eq),
  mod: () => P.encodeMod(state.mod),
  gate: () => P.encodeNoiseGate(state.gate),
  delay: () => P.encodeDelay(state.delay),
  reverb: () => P.encodeReverb(state.reverb),
};
const CMD_TO_MODULE = {
  [P.CMD.AMP]: "amp", [P.CMD.EQ]: "eq", [P.CMD.MOD]: "mod", [P.CMD.NOISE_GATE]: "gate",
  [P.CMD.DELAY]: "delay", [P.CMD.REVERB]: "reverb", [P.CMD.TIMBRE]: "timbre",
};
const TONE_CMDS = [P.CMD.TIMBRE, P.CMD.AMP, P.CMD.EQ, P.CMD.MOD, P.CMD.NOISE_GATE, P.CMD.DELAY, P.CMD.REVERB];
export const TONE_MODULES = ["amp", "eq", "mod", "gate", "delay", "reverb"];

let device = null;
let writeChar = null;
const parser = new P.FrameParser();
const waiters = new Map();
let writeChain = Promise.resolve();
const lastLocalEdit = {};
let lastTimbreWrite = 0;

// Main Knob mode: "off" = the guitar's own 4 modes, "slots" = all 16 presets, "setlist" = the ★ setlist.
export const knob = {
  mode: ["slots", "setlist"].includes(localStorage.getItem("enyahack.knobMode")) ? localStorage.getItem("enyahack.knobMode") : "off",
  handler: null, // set by the preset browser: async () => true when it loaded the next preset
  busy: false,
  quietUntil: 0,
};

export function setKnobMode(mode) {
  knob.mode = ["slots", "setlist"].includes(mode) ? mode : "off";
  localStorage.setItem("enyahack.knobMode", knob.mode);
  log("info", `Main Knob: ${{ off: "guitar modes", slots: "next of 16 presets", setlist: "next in setlist" }[knob.mode]}`);
  emit("knob");
}

export function log(kind, payload) {
  const text = payload instanceof Uint8Array ? P.toHex(payload) : String(payload);
  emit("log", { kind, text, time: new Date() });
}

function write(bytes) {
  writeChain = writeChain.then(async () => {
    if (!writeChar) return;
    log("tx", bytes);
    try {
      if (writeChar.writeValueWithoutResponse) await writeChar.writeValueWithoutResponse(bytes);
      else await writeChar.writeValue(bytes);
    } catch (err) {
      log("err", `write failed: ${err.message}`);
    }
  });
  return writeChain;
}

function query(low, timeoutMs = 800) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      waiters.delete(low);
      resolve(null);
    }, timeoutMs);
    waiters.set(low, (frame) => {
      clearTimeout(timer);
      resolve(frame);
    });
    write(P.buildQuery(low));
  });
}

async function queryAll(cmds = P.QUERY_ORDER) {
  for (const low of cmds) await query(low);
}

function onNotify(event) {
  const chunk = new Uint8Array(event.target.value.buffer);
  for (const frame of parser.push(chunk)) {
    log(frame.valid ? "rx" : "err", frame.raw);
    if (!frame.valid) continue;
    const timbre = frame.low === P.CMD.TIMBRE;
    if (frame.high === P.HIGH.RESPONSE) {
      const w = waiters.get(frame.low);
      // A Main Knob press on the guitar arrives as an unrequested TIMBRE response (new mode, same slots).
      // The echo of our own TIMBRE write comes back the same way, right after we sent it.
      if (timbre && !w && Date.now() - lastTimbreWrite > 400) {
        onKnobPress(frame.data);
        continue;
      }
      applyResponse(frame.low, frame.data);
      if (w) {
        waiters.delete(frame.low);
        w(frame);
      }
    } else if (frame.high === P.HIGH.QUERY && timbre && Date.now() - lastTimbreWrite > 400) {
      onKnobPress(null);
    }
  }
}

// Debug helper: feed raw bytes as if the guitar had sent them (window.enyahack.core.injectRx).
export function injectRx(bytes) {
  onNotify({ target: { value: { buffer: Uint8Array.from(bytes).buffer } } });
}

function onKnobPress(data) {
  const now = Date.now();
  if (knob.mode !== "off" && knob.handler) {
    // Our state still holds the preset we were on; the handler steps from there.
    if (knob.busy || now < knob.quietUntil) {
      log("info", "Main Knob: extra notification ignored (same press)");
      return;
    }
    knob.busy = true;
    knob.quietUntil = now + 300;
    log("info", "Main Knob pressed: next preset");
    Promise.resolve(knob.handler()).then((handled) => {
      if (!handled) followGuitarMode(data);
    }).catch((err) => {
      log("err", `knob step failed: ${err.message}`);
      followGuitarMode(data);
    }).finally(() => {
      knob.busy = false;
      knob.quietUntil = Math.max(knob.quietUntil, Date.now() + 250);
    });
    return;
  }
  followGuitarMode(data);
}

// Normal behaviour: the guitar switched to its next mode, so take its mode and read that mode's tone.
function followGuitarMode(data) {
  if (data) applyResponse(P.CMD.TIMBRE, data);
  dropAi();
  log("info", `mode changed on the guitar -> ${P.MODES[state.timbre.bank] ?? "?"}, re-reading tone`);
  setTimeout(() => writeChar && queryAll(TONE_CMDS.slice(1)), 150);
}

function applyResponse(low, data) {
  const value = P.decode(low, data);
  const mod = CMD_TO_MODULE[low];
  if (low === P.CMD.AMP && !(value.type in P.AMP_TYPES)) {
    // The guitar reports an amp type the app has no model for (for example left over from an earlier test):
    // keep the raw value for reference and show the nearest known amp so the UI stays consistent.
    log("info", `Guitar reports amp type ${value.type}, shown as ${P.AMP_TYPES[1]}`);
    value.rawType = value.type;
    value.type = 1;
  }
  if (mod) {
    if (Date.now() - (lastLocalEdit[mod] || 0) < 600) return;
    if (mod === "timbre" && value.bank !== state.timbre.bank) dropAi();
    state[mod] = value;
    emit("change", { mod, structural: true });
    return;
  }
  const ch = P.MIX_CHANNELS.find((c) => c.cmd === low);
  if (ch) {
    if (Date.now() - (lastLocalEdit[`mix_${ch.key}`] || 0) < 600) return;
    state.mix[ch.key] = value.level;
    emit("change", { mod: "mix" });
  } else if (low === P.CMD.CHARGE) {
    link.battery = value.battery;
    emit("link");
  } else if (low === P.CMD.DEVICE_INFO) {
    link.devInfo = value.raw;
    emit("link");
  }
}

function setStatus(text, kind) {
  emit("status", { text, kind });
}

export async function connect() {
  if (!navigator.bluetooth) {
    setStatus("No Web Bluetooth. Open in Chrome via localhost.", "error");
    return;
  }
  try {
    setStatus("Pick the guitar in the Chrome dialog...", "busy");
    device = await navigator.bluetooth.requestDevice({
      filters: [{ namePrefix: P.DEVICE_NAME_PREFIX }],
      optionalServices: [P.SERVICE_UUID],
    });
    device.addEventListener("gattserverdisconnected", onDisconnected);
    setStatus(`Linking ${device.name}...`, "busy");
    const server = await device.gatt.connect();
    const service = await server.getPrimaryService(P.SERVICE_UUID);
    writeChar = await service.getCharacteristic(P.WRITE_UUID);
    const notifyChar = await service.getCharacteristic(P.NOTIFY_UUID);
    notifyChar.addEventListener("characteristicvaluechanged", onNotify);
    await notifyChar.startNotifications();
    link.connected = true;
    link.deviceName = device.name;
    emit("link");
    setStatus("Reading settings...", "busy");
    await queryAll();
    setStatus(`On air: ${device.name}`, "ok");
    startBatteryPoll();
  } catch (err) {
    setStatus(`Link failed: ${err.message}`, "error");
    writeChar = null;
    link.connected = false;
    emit("link");
  }
}

export function disconnect() {
  if (device?.gatt?.connected) device.gatt.disconnect();
  else onDisconnected();
}

function onDisconnected() {
  writeChar = null;
  link.connected = false;
  link.battery = null;
  emit("link");
  setStatus("Not connected", "idle");
  stopBatteryPoll();
}

export const refresh = () => writeChar && queryAll();

let batteryTimer = null;
function startBatteryPoll() {
  stopBatteryPoll();
  batteryTimer = setInterval(() => writeChar && query(P.CMD.CHARGE), 60000);
}
function stopBatteryPoll() {
  clearInterval(batteryTimer);
}

// ---------- Setters (local edits) ----------

const sendTimers = {};
function scheduleSend(key, buildFn, delay = 70) {
  lastLocalEdit[key] = Date.now();
  clearTimeout(sendTimers[key]);
  sendTimers[key] = setTimeout(() => write(buildFn()), delay);
}

export function setParam(mod, key, value, index) {
  const { min, max } = limits(mod, key);
  const v = Math.max(min, Math.min(max, Math.round(value)));
  if (getParam(mod, key, index) === v) return;
  if (mod === "mix") {
    state.mix[key] = v;
    const cmd = P.MIX_CHANNELS.find((c) => c.key === key).cmd;
    scheduleSend(`mix_${key}`, () => P.encodeMix(cmd, state.mix[key]));
  } else {
    if (mod === "eq" && key === "bandsDb") state.eq.bandsDb[index] = v;
    else state[mod][key] = v;
    scheduleSend(mod, ENCODERS[mod]);
  }
  emit("change", { mod, key, index, local: true });
}

export function toggleOn(mod) {
  state[mod].on = !state[mod].on;
  scheduleSend(mod, ENCODERS[mod], 0);
  emit("change", { mod, key: "on", local: true });
}

export function setAmpType(t) {
  if (state.amp.type === t) return;
  state.amp.type = t;
  scheduleSend("amp", ENCODERS.amp, 0);
  emit("change", { mod: "amp", key: "type", structural: true, local: true });
}

export function setModType(t) {
  if (state.mod.type === t) return;
  state.mod.type = t;
  scheduleSend("mod", ENCODERS.mod, 0);
  emit("change", { mod: "mod", key: "type", structural: true, local: true });
}

// Switches the guitar mode. Each mode has its own tone, so the effect chain is read again.
export function selectMode(b) {
  const t = state.timbre;
  if (t.bank === b) return;
  dropAi();
  t.bank = b;
  lastLocalEdit.timbre = Date.now();
  lastTimbreWrite = Date.now();
  write(P.encodeTimbre(t));
  emit("change", { mod: "timbre", structural: true, local: true });
  log("info", `mode -> ${P.MODES[b]}`);
  setTimeout(() => writeChar && queryAll(TONE_CMDS.slice(1)), 400);
}

export function currentTone() {
  return structuredClone(Object.fromEntries(TONE_MODULES.map((m) => [m, state[m]])));
}

function sendTone(tone) {
  for (const mod of TONE_MODULES) {
    state[mod] = structuredClone(tone[mod]);
    lastLocalEdit[mod] = Date.now();
    write(ENCODERS[mod]());
    emit("change", { mod, structural: true, local: true });
  }
}

// Loads a cloud preset like the Enya app does: optionally pick the mode and preset slot first,
// then write the full effect chain into the active mode.
export function loadCloudTone(tone, { bank = null, slot = null, name = "", force = false, keepAi = false } = {}) {
  const t = state.timbre;
  const clean = P.sanitizeTone(tone, state);
  if (keepAi && ai.session) {
    // Assigning an AI suggestion: keep the cards so others can go to other slots too.
    ai.session.base = clean;
    ai.session.trying = null;
    emit("ai");
  } else {
    dropAi();
  }
  // A/B: A is the tone you had before you started auditioning, B is the one just loaded.
  if (!ab.a) ab.a = { tone: currentTone(), name: "before" };
  ab.b = { tone: clean, name };
  ab.showing = "b";
  emit("ab");
  const slotChange = bank != null && slot != null && (force || t.bank !== bank || t.presets[bank] !== slot);
  const modeChange = bank != null && t.bank !== bank;
  if (modeChange || slotChange) {
    if (bank != null) t.bank = bank;
    if (slot != null) t.presets[t.bank] = slot;
    lastLocalEdit.timbre = Date.now();
    lastTimbreWrite = Date.now();
    write(P.encodeTimbre(t));
    emit("change", { mod: "timbre", structural: true, local: true });
    // Give the guitar a moment to switch before the chain is written on top.
    setTimeout(() => sendTone(clean), 250);
  } else {
    sendTone(clean);
  }
  log("info", `loaded preset "${name}"${bank != null ? ` into ${P.MODES[t.bank]}` : ""}`);
}

// ---------- A/B compare ----------

export const ab = { a: null, b: null, showing: "b" };

export function toggleAB() {
  if (!ab.a || !ab.b) return;
  ab.showing = ab.showing === "b" ? "a" : "b";
  sendTone(ab[ab.showing].tone);
  log("info", `A/B: ${ab.showing.toUpperCase()} (${ab[ab.showing].name})`);
  emit("ab");
}

// Keeps whatever is playing now and ends the comparison.
export function endAB() {
  ab.a = ab.b = null;
  ab.showing = "b";
  emit("ab");
}

// ---------- Guitar slots ----------

// Hex id of the guitar from the ACTIVE reply (status byte, then the id bytes), as the Enya app reads it.
export async function readDeviceId() {
  if (!writeChar) return "";
  const f = await query(P.CMD.ACTIVE, 1200);
  if (!f || f.data.length < 2) return "";
  return Array.from(f.data.slice(1), (b) => b.toString(16).padStart(2, "0")).join("");
}

export const isConnected = () => !!writeChar;

// Writes a tone into one of the 16 slots: selects mode and slot on the guitar, then the chain.
export function writeSlot(tone, bank, slot, name = "", { keepAi = false } = {}) {
  loadCloudTone(tone, { bank, slot, name, force: true, keepAi });
  log("info", `wrote "${name}" to ${P.MODES[bank]} slot ${slot + 1}`);
}

// ---------- Tone memory (browser storage) ----------

const STORE_KEY = "enyahack.presets";
const loadPresets = () => JSON.parse(localStorage.getItem(STORE_KEY) || "{}");
export const presetNames = () => Object.keys(loadPresets()).sort();
export const localTones = () => Object.entries(loadPresets()).map(([name, tone]) => ({ name, tone }));

export function saveLocalTone(name, tone) {
  const n = String(name || "").trim().slice(0, 40);
  if (!n) return "";
  const presets = loadPresets();
  presets[n] = structuredClone(tone);
  localStorage.setItem(STORE_KEY, JSON.stringify(presets));
  emit("presets");
  return n;
}

export function savePreset(name) {
  const n = name.trim().slice(0, 40);
  if (!n) return;
  const presets = loadPresets();
  presets[n] = currentTone();
  localStorage.setItem(STORE_KEY, JSON.stringify(presets));
  emit("presets");
  log("info", `saved tone "${n}"`);
}

export function applyPreset(name) {
  const p = loadPresets()[name];
  if (!p) return;
  sendTone(P.sanitizeTone(p, state));
  log("info", `applied tone "${name}"`);
}

export function deletePreset(name) {
  const presets = loadPresets();
  delete presets[name];
  localStorage.setItem(STORE_KEY, JSON.stringify(presets));
  emit("presets");
}

// ---------- AI (our model through server.py, or Enya AI) ----------

// { base, alts: [{tone, name, explanation}], trying: index|null, model } or null
export const ai = {
  session: null, busy: false, error: "", note: "",
  // Our AI quota of the signed in user: { limit, left, resetIn (s) } plus when it was read.
  quota: null,
  // "ours" = our AI through server.py, "enya" = Enya Music's own AI assistant.
  engine: "both", // Tone Lab always asks both AIs; setEngine stays for debugging
  enyaConversation: "",
};

export function setEngine(engine) {
  ai.engine = ["enya", "both"].includes(engine) ? engine : "ours";
  ai.error = "";
  emit("ai");
}

// Enya AI: one free text answer plus up to three tone cards carrying the full effect chain.
async function generateEnya(prompt, base) {
  const res = await fetch("/api/enya/ai", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt, conversationId: ai.enyaConversation, language: (navigator.language || "en").slice(0, 2) }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(body.error || res.statusText);
  ai.enyaConversation = body.conversationId || ai.enyaConversation;
  const alts = (body.tones || []).map((t, i) => ({
    tone: P.sanitizeTone(P.fromEnya(t.vo), base),
    name: String(t.name || `Enya tone ${i + 1}`).slice(0, 40),
    explanation: i === 0 ? String(body.text || "") : "",
    source: "Enya AI",
  }));
  if (!alts.length) throw new Error(body.text ? `Enya AI answered without a tone: ${body.text}` : "Enya AI returned no tone");
  return { alts, model: "Enya AI", note: body.text || "" };
}

// Tone Lab (both AIs) is only for people signed in with an Enya account; server.py enforces it too.
async function signedIn() {
  try {
    const res = await fetch("/api/enya/status");
    const body = res.ok ? await res.json() : {};
    setQuota(body.ai || null);
    return body.loggedIn === true;
  } catch {
    return false;
  }
}

function setQuota(q) {
  ai.quota = q ? { ...q, at: Date.now() } : null;
  emit("ai");
}
// Reads the quota again (after signing in or out).
export const refreshQuota = () => signedIn();

// Seconds until Our AI is free again, counted from when the quota was read.
const quotaWait = () => (ai.quota ? Math.max(0, ai.quota.resetIn - (Date.now() - ai.quota.at) / 1000) : 0);
const oursLimited = () => !!ai.quota && ai.quota.left <= 0 && quotaWait() > 0;
const minutes = (s) => (s < 5400 ? `${Math.max(1, Math.round(s / 60))} min` : `${Math.round(s / 3600)} h`);
export function quotaText() {
  if (!ai.quota) return "";
  if (oursLimited()) return `Our AI free again in ${minutes(quotaWait())}`;
  const left = ai.quota.left <= 0 ? ai.quota.limit : ai.quota.left;
  return `Our AI: ${left}/${ai.quota.limit} left this hour`;
}
export const SIGN_IN_FOR_AI = "Sign in with your Enya account (Presets, top right) to use Tone Lab.";

async function generateOurs(prompt, base) {
  const res = await fetch("/api/tone", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt, current: base, mode: P.MODES[state.timbre.bank] ?? "" }),
  });
  const body = await res.json();
  if (body.ai) setQuota(body.ai);
  if (!res.ok) throw new Error(body.error || res.statusText);
  const alts = (Array.isArray(body.alternatives) ? body.alternatives : []).slice(0, 3).map((a, i) => ({
    tone: P.sanitizeTone(a, base),
    name: String(a?.name || `Tone ${String.fromCharCode(65 + i)}`).slice(0, 40),
    explanation: String(a?.explanation || ""),
    source: "Our AI",
  }));
  if (!alts.length) throw new Error("no alternatives in the reply");
  return { alts, model: "Our AI" };
}

export async function generate(prompt) {
  if (!prompt.trim() || ai.busy) return;
  ai.busy = true;
  ai.error = "";
  ai.note = "";
  emit("ai");
  if (!(await signedIn())) {
    ai.busy = false;
    ai.error = SIGN_IN_FOR_AI;
    emit("ai");
    return;
  }
  if (ai.session?.trying != null) sendTone(ai.session.base);
  const base = currentTone();
  try {
    const jobs = [];
    // Our AI has an hourly limit per user; when it is used up only Enya AI is asked.
    const skipOurs = oursLimited();
    if (ai.engine !== "enya" && !skipOurs) jobs.push(generateOurs(prompt, base));
    if (ai.engine !== "ours") jobs.push(generateEnya(prompt, base));
    const results = await Promise.allSettled(jobs);
    const ok = results.filter((r) => r.status === "fulfilled").map((r) => r.value);
    const failed = results.filter((r) => r.status === "rejected").map((r) => r.reason?.message || String(r.reason));
    const limitHit = skipOurs || oursLimited();
    if (limitHit) {
      ai.note = `Our AI: ${ai.quota.limit} tones per hour used up, free again in ${minutes(quotaWait())}. These come from Enya AI.`;
      // The limit message is a note, not an error.
      for (let i = failed.length - 1; i >= 0; i--) if (/per hour used up/.test(failed[i])) failed.splice(i, 1);
    }
    if (!ok.length) throw new Error(failed.join(" | ") || "no AI answered");
    const alts = ok.flatMap((r) => r.alts);
    const entry = addHistory(prompt, alts, ok.map((r) => r.model).join(" + "));
    ai.session = { base, alts, trying: null, model: entry.model, historyId: entry.id, prompt };
    if (failed.length) ai.error = `One AI did not answer: ${failed.join(" | ")}`;
    log("info", `AI: ${alts.length} tone(s) from ${ai.session.model}`);
  } catch (err) {
    ai.error = `AI request failed: ${err.message}`;
  } finally {
    ai.busy = false;
    emit("ai");
  }
}

export function tryAlt(i) {
  const s = ai.session;
  if (!s) return;
  sendTone(s.alts[i].tone);
  s.trying = i;
  log("info", `trying AI tone ${String.fromCharCode(65 + i)} "${s.alts[i].name}"`);
  emit("ai");
}

export function keepAlt(i) {
  const s = ai.session;
  if (!s) return;
  if (s.trying !== i) sendTone(s.alts[i].tone);
  log("info", `kept AI tone "${s.alts[i].name}"${writeChar ? "" : " (UI only, not connected)"}`);
  const name = s.alts[i].name;
  ai.session = null;
  emit("ai", { kept: name });
}

export function revertAi() {
  const s = ai.session;
  if (!s || s.trying == null) return;
  sendTone(s.base);
  s.trying = null;
  log("info", "reverted to the tone before AI");
  emit("ai");
}

// ---------- Tone Lab history: every generation with its prompt and cards ----------

const HISTORY_KEY = "enyahack.aiHistory";
const HISTORY_MAX = 60;
ai.history = (() => {
  try {
    const h = JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]");
    // Entries saved by older versions named the model; keep only which AI answered.
    return Array.isArray(h) ? h.map((e) => ({ ...e, model: [...new Set((e.alts || []).map((a) => a.source).filter(Boolean))].join(" + ") })) : [];
  } catch {
    return [];
  }
})();
const saveHistory = () => {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(ai.history));
  } catch { /* storage full: keep it in memory */ }
};

function addHistory(prompt, alts, model) {
  const entry = {
    id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    at: Date.now(), prompt: prompt.trim().slice(0, 1000), mode: state.timbre.bank, model,
    alts: alts.map(({ tone, name, explanation, source }) => ({ tone, name, explanation, source })),
  };
  ai.history.unshift(entry);
  ai.history.length = Math.min(ai.history.length, HISTORY_MAX);
  saveHistory();
  return entry;
}

// Brings an older generation back as the current suggestions (nothing is sent until you Try or Keep).
export function openHistory(id) {
  const e = ai.history.find((x) => x.id === id);
  if (!e || ai.busy) return;
  if (ai.session?.trying != null) sendTone(ai.session.base);
  ai.session = {
    base: currentTone(), alts: e.alts.map((a) => ({ ...a, tone: P.sanitizeTone(a.tone, state) })),
    trying: null, model: e.model, historyId: e.id, prompt: e.prompt,
  };
  ai.error = "";
  emit("ai");
}

// Step through history from the one on screen: dir +1 = older, -1 = newer.
export function stepHistory(dir) {
  if (!ai.history.length) return;
  const i = ai.history.findIndex((x) => x.id === ai.session?.historyId);
  const j = i < 0 ? 0 : Math.max(0, Math.min(ai.history.length - 1, i + dir));
  openHistory(ai.history[j].id);
}

export function deleteHistory(id) {
  ai.history = ai.history.filter((x) => x.id !== id);
  saveHistory();
  emit("ai");
}

export function clearHistory() {
  ai.history = [];
  saveHistory();
  emit("ai");
}

export function closeAi() {
  if (ai.session?.trying != null) sendTone(ai.session.base);
  ai.session = null;
  emit("ai");
}

// On a mode change the base tone belongs to the old mode, so it is not sent back.
function dropAi() {
  if (!ai.session) return;
  ai.session = null;
  emit("ai");
}

export function diffLines(base, tone) {
  const LABELS = {
    amp: { on: "On", type: "Type", gain: "Gain", master: "Master", bass: "Bass", middle: "Middle", treble: "Treble", presence: "Presence" },
    eq: { on: "On", pregainDb: "Level dB", bandsDb: "Bands dB" },
    mod: { on: "On", type: "Type", rate: "Rate", depth: "Depth" },
    gate: { on: "On", threshold: "Threshold", attack: "Attack", release: "Release", hold: "Hold" },
    delay: { on: "On", time: "Time ms", level: "Level", feedback: "Repeats" },
    reverb: { on: "On", level: "Level", decay: "Decay" },
  };
  const fmt = (mod, key, v) => {
    if (key === "on") return v ? "on" : "off";
    if (key === "type" && mod === "amp") return P.AMP_TYPES[v];
    if (key === "type" && mod === "mod") return P.MOD_TYPES[v];
    if (Array.isArray(v)) return v.join("/");
    return v;
  };
  const out = [];
  for (const mod of TONE_MODULES) {
    for (const [key, label] of Object.entries(LABELS[mod])) {
      const a = base[mod][key];
      const b = tone[mod][key];
      if (JSON.stringify(a) !== JSON.stringify(b)) out.push(`${mod.toUpperCase()} ${label}: ${fmt(mod, key, a)} → ${fmt(mod, key, b)}`);
    }
  }
  return out;
}

export function chainSummary(t) {
  const parts = [`${P.AMP_TYPES[t.amp.type]}${t.amp.on ? "" : " (off)"}`];
  if (t.gate.on) parts.push("Gate");
  if (t.eq.on) parts.push("EQ");
  if (t.mod.on) parts.push(P.MOD_TYPES[t.mod.type]);
  if (t.delay.on) parts.push(`Delay ${t.delay.time}ms`);
  if (t.reverb.on) parts.push(`Reverb ${t.reverb.level}`);
  return parts.join(" · ");
}
