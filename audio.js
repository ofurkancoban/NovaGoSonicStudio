// Listens to a microphone or USB audio input and exposes a smoothed level and beat onsets.
// Used to animate the guitarist and the amps. Audio never leaves the browser.
import { emit } from "./core.js";

export const audio = {
  active: false,
  level: 0, // smoothed 0..1
  peak: 0, // fast 0..1
  beat: 0, // decays from 1 after each detected onset
  beats: 0, // onset counter
  deviceId: localStorage.getItem("enyahack.audioInput") || "",
  // 0..1: how quiet a signal still counts as playing. Higher = more sensitive.
  sensitivity: Number(localStorage.getItem("enyahack.audioSensitivity") || 0.7),
  error: "",
};

let ctx = null;
let stream = null;
let analyser = null;
let buf = null;
let slowAvg = 0;
let lastOnset = 0;
// Level tracking in dB: the room noise floor and the recent loudest playing, so quiet inputs
// (a soft strum, a low USB gain) still use the whole 0..1 range.
let floorDb = -70;
let topDb = -30;

export async function listInputs() {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  const all = await navigator.mediaDevices.enumerateDevices();
  return all.filter((d) => d.kind === "audioinput").map((d, i) => ({ id: d.deviceId, label: d.label || `Input ${i + 1}` }));
}

export async function startListening(deviceId = audio.deviceId) {
  stopListening();
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        // Raw signal: the guitar should not be "cleaned up" like a voice call.
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    });
    ctx = new AudioContext();
    const src = ctx.createMediaStreamSource(stream);
    analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    buf = new Float32Array(analyser.fftSize);
    src.connect(analyser);
    audio.active = true;
    audio.error = "";
    audio.deviceId = deviceId || stream.getAudioTracks()[0]?.getSettings().deviceId || "";
    localStorage.setItem("enyahack.audioInput", audio.deviceId);
  } catch (err) {
    audio.active = false;
    audio.error = err.name === "NotAllowedError" ? "Microphone permission was denied." : err.message;
  }
  emit("audio");
}

export function stopListening() {
  stream?.getTracks().forEach((t) => t.stop());
  ctx?.close();
  stream = null;
  ctx = null;
  analyser = null;
  audio.active = false;
  audio.level = 0;
  audio.peak = 0;
  emit("audio");
}

export function setSensitivity(v) {
  audio.sensitivity = Math.max(0, Math.min(1, v));
  localStorage.setItem("enyahack.audioSensitivity", String(audio.sensitivity));
}

// Called once per frame by the scene.
export function updateAudio(dt) {
  audio.beat = Math.max(0, audio.beat - dt * 3.5);
  if (!analyser) {
    audio.level += (0 - audio.level) * Math.min(1, dt * 4);
    return;
  }
  analyser.getFloatTimeDomainData(buf);
  let sum = 0;
  for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
  const db = 20 * Math.log10(Math.sqrt(sum / buf.length) + 1e-9);
  // Noise floor: falls quickly to the quietest level heard, creeps up slowly (so playing does not
  // drag it up). The sensitivity sets the gate: 1 opens at -72 dBFS, 0 only at -36 dBFS. In a
  // noisy room the gate rises to 6 dB above the floor, but at most 12 dB above that setting.
  floorDb += (db - floorDb) * Math.min(1, dt * (db < floorDb ? 4 : 0.05));
  const userGateDb = -72 + (1 - audio.sensitivity) * 36;
  const gateDb = Math.min(Math.max(userGateDb, floorDb + 6), userGateDb + 12);
  // Automatic range: the top follows the loudest recent playing at once and relaxes 3 dB a second,
  // but keeps at least 24 dB above the gate so noise is never blown up to full scale.
  topDb = db > topDb ? db : topDb - dt * 3;
  topDb = Math.max(topDb, gateDb + 24);
  const lv = Math.max(0, Math.min(1, (db - gateDb) / (topDb - gateDb)));
  audio.peak = lv > audio.peak ? lv : audio.peak + (lv - audio.peak) * Math.min(1, dt * 10);
  audio.level += (lv - audio.level) * Math.min(1, dt * (lv > audio.level ? 14 : 3));
  // Onset: a jump above the running average, at most ~11 per second.
  slowAvg += (lv - slowAvg) * Math.min(1, dt * 2.5);
  const now = performance.now();
  if (lv > 0.05 && lv > slowAvg * 1.35 + 0.03 && now - lastOnset > 90) {
    lastOnset = now;
    audio.beat = 1;
    audio.beats++;
  }
}
