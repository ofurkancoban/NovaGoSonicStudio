// HTML overlay: top bar, inspector, Tone Lab (AI) and library. The 3D scene lives in scene.js.
import * as core from "./core.js";
import { initScene } from "./scene.js";
import { audio, listInputs, startListening, stopListening, setSensitivity } from "./audio.js";
import { initPresets, openPresetTab, openSlotDialog } from "./presets.js";

const { state, link, ai, P, on, emit } = core;

const $ = (sel) => document.querySelector(sel);
const h = (tag, attrs = {}, ...children) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") el.className = v;
    else if (k === "style") el.style.cssText = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) el.setAttribute(k, v === true ? "" : v);
  }
  el.append(...children.flat().filter((c) => c != null));
  return el;
};

// ---------- Controls ----------

// Rotary knob with a value arc. Drag, scroll or arrow keys; Shift = fine; double click = reset.
function knob({ label, mod, key, index, reset }) {
  const { min, max } = core.limits(mod, key);
  const get = () => core.getParam(mod, key, index);
  const set = (v) => core.setParam(mod, key, v, index);
  const out = h("output", { class: "k-val" });
  const dial = h("div", { class: "k-dial", role: "slider", tabindex: "0", "aria-label": label, "aria-valuemin": min, "aria-valuemax": max },
    h("div", { class: "k-cap" }, h("i")));
  const wrap = h("div", { class: "knob" }, dial, h("span", { class: "k-label" }, label), out);
  const sync = () => {
    const v = get();
    const frac = (v - min) / (max - min);
    dial.style.setProperty("--a", `${-135 + 270 * frac}deg`);
    dial.style.setProperty("--fill", `${270 * frac}deg`);
    dial.setAttribute("aria-valuenow", v);
    out.textContent = core.fmtParam(mod, key, v);
  };
  let drag = null;
  dial.addEventListener("pointerdown", (e) => {
    dial.setPointerCapture(e.pointerId);
    drag = { x: e.clientX, y: e.clientY, v: get() };
    wrap.classList.add("active");
    dial.focus({ preventScroll: true });
    e.preventDefault();
  });
  dial.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const travel = (e.clientX - drag.x) - (e.clientY - drag.y);
    set(drag.v + (travel * (max - min) * (e.shiftKey ? 0.2 : 1)) / 200);
  });
  const end = () => {
    drag = null;
    wrap.classList.remove("active");
  };
  dial.addEventListener("pointerup", end);
  dial.addEventListener("pointercancel", end);
  dial.addEventListener("wheel", (e) => {
    e.preventDefault();
    const unit = e.shiftKey ? 1 : Math.max(1, Math.round((max - min) / 100));
    set(get() + (e.deltaY < 0 ? unit : -unit));
  }, { passive: false });
  dial.addEventListener("keydown", (e) => {
    const unit = e.shiftKey ? 1 : Math.max(1, Math.round((max - min) / 100));
    const big = Math.max(1, Math.round((max - min) / 10));
    const moves = { ArrowUp: unit, ArrowRight: unit, ArrowDown: -unit, ArrowLeft: -unit, PageUp: big, PageDown: -big };
    if (e.key in moves) set(get() + moves[e.key]);
    else if (e.key === "Home") set(min);
    else if (e.key === "End") set(max);
    else return;
    e.preventDefault();
  });
  if (reset != null) dial.addEventListener("dblclick", () => set(reset));
  sync();
  return { el: wrap, sync };
}

function fader({ label, mod, key, index, bipolar }) {
  const { min, max } = core.limits(mod, key);
  const get = () => core.getParam(mod, key, index);
  const out = h("output", { class: "k-val" });
  const input = h("input", { type: "range", min, max, step: 1, "aria-label": label });
  const sync = () => {
    input.value = get();
    out.textContent = core.fmtParam(mod, key, get()).replace(" dB", "");
  };
  input.addEventListener("input", () => core.setParam(mod, key, Number(input.value), index));
  if (bipolar) input.addEventListener("dblclick", () => core.setParam(mod, key, 0, index));
  input.addEventListener("wheel", (e) => {
    e.preventDefault();
    core.setParam(mod, key, get() + (e.deltaY < 0 ? 1 : -1), index);
  }, { passive: false });
  sync();
  return { el: h("div", { class: `fader${bipolar ? " bipolar" : ""}` }, out, h("div", { class: "f-slot" }, input), h("span", { class: "k-label" }, label)), sync };
}

function segmented(options, current, onPick, cls = "") {
  return h("div", { class: `seg ${cls}`, role: "radiogroup" }, options.map((name, i) => h("button", {
    type: "button", role: "radio", "aria-checked": String(current === i), onclick: () => onPick(i),
  }, name)));
}

// ---------- Inspector ----------

let selected = "amp";
// Names printed on the 3D pedals, reused on the inspector's pedals.
const PEDAL_NAMES = { timbre: "Mode", gate: "Gate", amp: "Amp", eq: "EQ", mod: "Mod", delay: "Echo", reverb: "Hall", mix: "Mixer" };
let syncs = [];

function renderInspector() {
  syncs = [];
  const mod = selected;
  const info = core.DEVICES[mod];
  const body = h("div", { class: "insp-body" });
  const add = (c) => {
    syncs.push(c.sync);
    return c.el;
  };

  if ("on" in (state[mod] || {})) {
    const isOn = state[mod].on;
    body.append(h("button", {
      class: `power${isOn ? " on" : ""}`, type: "button", "aria-pressed": String(isOn),
      onclick: () => core.toggleOn(mod),
    }, h("span", { class: "led" }), mod === "amp" ? (isOn ? "AMP ON" : "STANDBY") : isOn ? "ON" : "BYPASS"));
  }

  if (mod === "amp") {
    body.append(h("p", { class: "insp-note" }, "Amp model (you can also click an amp in the room):"),
      segmented(P.AMP_TYPES, state.amp.type, (t) => core.setAmpType(t)));
  }
  if (mod === "mod") body.append(segmented(P.MOD_TYPES, state.mod.type, (t) => core.setModType(t)));

  if (core.KNOBS[mod]) {
    const grid = h("div", { class: "knob-grid" });
    for (const p of core.KNOBS[mod]) {
      if (p.distOnly && state.amp.type === 0) continue;
      grid.append(add(knob({ label: core.labelOf(p), mod, key: p.key })));
    }
    body.append(grid);
  }
  if (mod === "eq") {
    body.append(h("div", { class: "fader-row" },
      add(fader({ label: "LEVEL", mod: "eq", key: "pregainDb", bipolar: true })),
      P.EQ_BANDS.map((b, i) => add(fader({ label: b, mod: "eq", key: "bandsDb", index: i, bipolar: true })))),
    h("p", { class: "insp-note" }, "Double click a fader to reset it to 0 dB."));
  }
  if (mod === "mix") {
    body.append(h("div", { class: "fader-row" }, P.MIX_CHANNELS.map((c) => add(fader({ label: core.MIX_SHORT[c.key], mod: "mix", key: c.key })))));
  }
  if (mod === "timbre") {
    body.append(
      h("div", { class: "mode-grid" }, P.MODES.map((m, i) => h("button", {
        type: "button", class: `mode-btn${state.timbre.bank === i ? " active" : ""}`, onclick: () => core.selectMode(i),
      }, h("span", { class: "led" }), h("b", {}, m), h("small", {}, `preset ${state.timbre.presets[i] ?? 0}`)))),
      h("p", { class: "insp-note" }, "Each mode stores its own tone. Every edit you make applies to the active mode."));
  }

  // The body is drawn as the module's own stompbox (or amp head), with its name silkscreened on it.
  body.append(h("div", { class: "pedal-name" },
    h("b", {}, mod === "amp" ? P.AMP_TYPES[state.amp.type] : PEDAL_NAMES[mod] ?? info.title), h("small", {}, info.sub)));
  $("#inspector").dataset.mod = mod;
  $("#inspector").replaceChildren(
    h("div", { class: "insp-tabs" }, core.DEVICE_ORDER.map((m) => h("button", {
      type: "button", class: m === mod ? "active" : "", "data-mod": m, onclick: () => emit("select", { mod: m }),
    }, h("span", {}, PEDAL_NAMES[m] ?? core.DEVICES[m].title)))),
    h("header", { class: "insp-head" },
      h("div", {}, h("h2", {}, mod === "amp" ? P.AMP_TYPES[state.amp.type] : info.title), h("small", {}, info.sub))),
    // Drawer pull on the rack's left edge: slides the rack away (the Rack key brings it back).
    h("button", { class: "rack-pull", type: "button", title: "Hide the rack", "aria-label": "Hide the rack", onclick: () => setRack(false) }, h("span", {})),
    body,
  );
}

on("select", ({ mod }) => {
  if (!mod || !core.DEVICES[mod]) return;
  selected = mod;
  setRack(true); // picking a device (also in the room) brings the rack back
  renderInspector();
});

// The pedal rack on the right can be closed for a wider studio view.
function setRack(open) {
  document.body.classList.toggle("rack-closed", !open);
  $("#rack-toggle")?.classList.toggle("active", open);
  localStorage.setItem("enyahack.rack", open ? "open" : "closed");
}
// Mode change cue: a short mechanical click and a flash of the mode colour round the screen edge,
// so a mode change (from the app or the guitar's Main Knob) is noticed without looking at the guitar.
const cue = { on: localStorage.getItem("enyahack.modeCue") !== "off", bank: state.timbre.bank, ctx: null };
function playClick() {
  try {
    cue.ctx ??= new AudioContext();
    if (cue.ctx.state === "suspended") cue.ctx.resume();
    const c = cue.ctx;
    const t = c.currentTime;
    // Filtered noise burst plus a short high tick: like a footswitch.
    const len = Math.floor(c.sampleRate * 0.03);
    const buf = c.createBuffer(1, len, c.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.exp(-i / (len * 0.12));
    const noise = c.createBufferSource();
    noise.buffer = buf;
    const bp = c.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.value = 3200;
    bp.Q.value = 1.2;
    const tick = c.createOscillator();
    tick.frequency.value = 1800;
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.25, t + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.05);
    noise.connect(bp).connect(g);
    tick.connect(g);
    g.connect(c.destination);
    noise.start(t);
    tick.start(t);
    tick.stop(t + 0.05);
  } catch { /* no audio output: the flash still shows */ }
}
function flashEdge(bank) {
  let el = $("#mode-flash");
  if (!el) {
    el = h("div", { id: "mode-flash", "aria-hidden": "true" });
    document.body.append(el);
  }
  el.style.setProperty("--fc", P.MODE_COLORS[bank] || "#ffffff");
  el.classList.remove("go");
  void el.offsetWidth; // restart the animation
  el.classList.add("go");
}
on("change", ({ mod }) => {
  if (mod !== "timbre" || state.timbre.bank === cue.bank) return;
  cue.bank = state.timbre.bank;
  if (!cue.on) return;
  playClick();
  flashEdge(cue.bank);
});

on("change", ({ mod, structural, key }) => {
  if (mod === "timbre") renderModeBar();
  if (mod !== selected) return;
  if (structural || key === "on") renderInspector();
  else syncs.forEach((s) => s());
});

// ---------- Top bar ----------

function renderModeBar() {
  $("#modebar").replaceChildren(...P.MODES.map((m, i) => h("button", {
    type: "button", class: state.timbre.bank === i ? "active" : "", title: `Switch to ${m} mode`,
    onclick: () => core.selectMode(i),
  }, m)));
  $("#ai-target").textContent = P.MODES[state.timbre.bank] ?? "?";
}

on("status", ({ text, kind }) => {
  const el = $("#status");
  el.textContent = text;
  el.dataset.kind = kind;
});
on("link", () => {
  const btn = $("#connect");
  btn.classList.toggle("on", link.connected);
  btn.querySelector("span.txt").textContent = link.connected ? "Disconnect" : "Connect";
  $("#refresh").disabled = !link.connected;
  const b = link.battery;
  $("#battery").textContent = b == null ? "--" : `${b}%`;
  $("#battery").style.setProperty("--pct", b ?? 0);
  $("#battery").classList.toggle("low", b != null && b <= 20);
  $("#devinfo").textContent = link.devInfo || "-";
  autoListen();
});

// Listen turns on by itself when the guitar connects, and off again on disconnect if it was
// turned on that way. Turning it off by hand while connected is respected until the next connect.
let wasConnected = false;
let autoListening = false;
function autoListen() {
  if (link.connected && !wasConnected && !audio.active) {
    autoListening = true;
    startListening($("#audio-input").value);
  } else if (!link.connected && wasConnected && autoListening && audio.active) {
    stopListening();
  }
  if (!link.connected) autoListening = false;
  wasConnected = link.connected;
}

// ---------- Tone Lab ----------

function renderHistory() {
  const box = $("#ai-history");
  $("#ai-history-toggle").textContent = ai.history.length ? `History (${ai.history.length})` : "History";
  $("#ai-history-toggle").classList.toggle("active", !box.hidden);
  if (box.hidden) return;
  const when = (t) => {
    const d = new Date(t);
    const today = new Date().toDateString() === d.toDateString();
    return today ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : d.toLocaleDateString([], { day: "2-digit", month: "short" });
  };
  box.replaceChildren(
    h("div", { class: "ah-head" }, h("b", {}, "Earlier generations"),
      ai.history.length ? h("button", { class: "ghost", type: "button", onclick: () => {
        if (confirmClear.armed) { core.clearHistory(); confirmClear.armed = false; } else { confirmClear.armed = true; renderHistory(); setTimeout(() => { confirmClear.armed = false; renderHistory(); }, 3000); }
      } }, confirmClear.armed ? "Click again to clear all" : "Clear all") : null),
    ai.history.length ? h("ul", {}, ai.history.map((e) => h("li", { class: ai.session?.historyId === e.id ? "on" : "" },
      h("button", { type: "button", class: "ah-open", onclick: () => { core.openHistory(e.id); } },
        h("span", { class: "ah-mode", style: `--bc:${P.MODE_COLORS[e.mode] || "#9fb3c8"}` }, P.MODES[e.mode] || ""),
        h("span", { class: "ah-prompt" }, e.prompt),
        h("span", { class: "ah-names" }, e.alts.map((a) => a.name).join(" · ")),
        h("span", { class: "ah-when" }, when(e.at))),
      h("button", { type: "button", class: "ah-del", title: "Delete from history", onclick: () => core.deleteHistory(e.id) }, "✕"))))
      : h("p", { class: "muted" }, "Nothing yet. Every generation lands here with its prompt and cards."));
}
const confirmClear = { armed: false };

function renderAi() {
  renderHistory();
  const btn = $("#ai-go");
  btn.disabled = ai.busy;
  btn.textContent = ai.busy ? "Thinking..." : "Generate tones";
  $("#tonelab").dataset.engine = ai.engine;
  $("#ai-error").textContent = ai.error;
  $("#ai-error").hidden = !ai.error;
  $("#ai-note").textContent = ai.note;
  $("#ai-note").hidden = !ai.note || !!ai.error;
  $("#ai-quota").textContent = core.quotaText();
  const s = ai.session;
  $("#ai-result").hidden = !s;
  $("#tonelab").classList.toggle("has-result", !!s);
  if (!s) return;
  $("#ai-cards").replaceChildren(...s.alts.map((alt, i) => {
    const playing = s.trying === i;
    const diff = core.diffLines(s.base, alt.tone);
    return h("article", { class: `alt${playing ? " playing" : ""}` },
      h("header", {}, h("span", { class: "alt-num" }, String.fromCharCode(65 + i)), h("h3", {}, alt.name),
        alt.source ? h("span", { class: `alt-src${alt.source === "Enya AI" ? " enya" : ""}` }, alt.source) : null),
      h("p", { class: "alt-explain" }, alt.explanation),
      h("p", { class: "alt-chain" }, core.chainSummary(alt.tone)),
      h("details", {}, h("summary", {}, `${diff.length} changes`), h("ul", {}, diff.map((d) => h("li", {}, d)))),
      h("div", { class: "alt-actions" },
        h("button", { type: "button", class: `btn${playing ? " playing" : ""}`, onclick: () => core.tryAlt(i) }, playing ? "▶ Playing" : "Try"),
        h("button", { type: "button", class: "btn primary", onclick: () => core.keepAlt(i) }, "Keep"),
        h("button", { type: "button", class: "btn primary alt-assign", title: "Choose which guitar preset (mode and number) gets this tone",
          onclick: () => openSlotDialog({ group: "ai", id: "", name: alt.name, tone: alt.tone, source: alt.source || "AI suggestion" }) }, "⇩ Assign to preset…"),
        h("button", { type: "button", class: "btn", title: "Save this tone to your local presets (Presets > Local)",
          onclick: (e) => { core.saveLocalTone(alt.name, alt.tone); e.target.textContent = "Saved"; e.target.disabled = true; } }, "Save")));
  }));
  const hi = ai.history.findIndex((x) => x.id === s.historyId);
  $("#ai-prompt-shown").textContent = s.prompt ? `“${s.prompt}”` : "";
  $("#ai-hpos").textContent = hi >= 0 ? `${hi + 1} / ${ai.history.length}` : "";
  $("#ai-newer").disabled = hi <= 0;
  $("#ai-older").disabled = hi < 0 || hi >= ai.history.length - 1;
  $("#ai-revert").disabled = s.trying == null;
  $("#ai-model-used").textContent = `for ${P.MODES[state.timbre.bank] ?? "?"} mode`;
}
on("ai", (d) => {
  renderAi();
});

// ---------- Library ----------

on("log", ({ kind, text, time }) => {
  const el = $("#log");
  el.prepend(h("div", { class: `log-${kind}` }, `${time.toLocaleTimeString()}  ${kind.toUpperCase().padEnd(4)} ${text}`));
  while (el.childElementCount > 300) el.lastChild.remove();
});

// ---------- Boot ----------

on("loading", ({ loaded, total }) => {
  const pct = total ? Math.round((loaded / total) * 100) : 0;
  $("#ld-fill").style.width = `${pct}%`;
  $("#ld-text").textContent = `Loading the studio ${pct}%`;
});
on("ready", () => {
  $("#ld-fill").style.width = "100%";
  $("#loader").classList.add("done");
  setTimeout(() => $("#loader").remove(), 700);
});
const scene = initScene($("#stage"));
window.enyahack = { core, audio, scene }; // handy for debugging from the console

initPresets();
$("#connect").addEventListener("click", () => (link.connected ? core.disconnect() : core.connect()));
$("#refresh").addEventListener("click", core.refresh);
document.querySelectorAll("[data-view]").forEach((b) => b.addEventListener("click", () => scene.flyTo(b.dataset.view)));
$("#ai-form").addEventListener("submit", (e) => {
  e.preventDefault();
  core.generate($("#ai-prompt").value);
});
$("#ai-prompt").addEventListener("keydown", (e) => {
  // Enter sends the prompt, Shift + Enter adds a new line (IME composition is left alone).
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    $("#ai-form").requestSubmit();
  }
});
$("#ai-revert").addEventListener("click", core.revertAi);
$("#ai-history-toggle").addEventListener("click", () => { $("#ai-history").toggleAttribute("hidden"); $("#tonelab").classList.remove("collapsed"); renderHistory(); });
$("#ai-newer").addEventListener("click", () => core.stepHistory(-1));
$("#ai-older").addEventListener("click", () => core.stepHistory(1));
$("#ai-close").addEventListener("click", core.closeAi);
$("#tonelab-toggle").addEventListener("click", () => $("#tonelab").classList.toggle("collapsed"));
$("#rack-toggle").addEventListener("click", () => setRack(document.body.classList.contains("rack-closed")));
setRack(localStorage.getItem("enyahack.rack") !== "closed");
const syncLibraryKey = () => $("#library-toggle").classList.toggle("active", !$("#library").hidden);
$("#library-toggle").addEventListener("click", () => { $("#library").toggleAttribute("hidden"); syncLibraryKey(); });
$("#library-close").addEventListener("click", () => { $("#library").setAttribute("hidden", ""); syncLibraryKey(); });
$("#open-local").addEventListener("click", () => openPresetTab("local"));
$("#clear-log").addEventListener("click", () => $("#log").replaceChildren());
// ---------- Audio input ----------

async function refreshInputs() {
  const inputs = await listInputs();
  const sel = $("#audio-input");
  sel.replaceChildren(h("option", { value: "" }, "Default input"), ...inputs.map((d) => h("option", { value: d.id }, d.label)));
  sel.value = inputs.some((d) => d.id === audio.deviceId) ? audio.deviceId : "";
}
on("audio", () => {
  $("#listen").classList.toggle("on", audio.active);
  $("#listen .txt").textContent = audio.active ? "Listening" : "Listen";
  $("#audio-error").textContent = audio.error;
  $("#audio-error").hidden = !audio.error;
  if (audio.active) refreshInputs(); // labels become available after permission
});
$("#listen").addEventListener("click", () => (audio.active ? stopListening() : startListening($("#audio-input").value)));
$("#audio-input").addEventListener("change", (e) => audio.active && startListening(e.target.value));
$("#audio-sensitivity").value = audio.sensitivity;
$("#audio-sensitivity").addEventListener("input", (e) => setSensitivity(Number(e.target.value)));
(function meter() {
  $("#meter-fill").style.width = `${Math.round(audio.peak * 100)}%`;
  $("#listen").style.setProperty("--peak", audio.peak.toFixed(3)); // VU needle
  requestAnimationFrame(meter);
})();
refreshInputs();
$("#guitar-skin").value = scene.guitarSkin();
$("#guitar-skin").addEventListener("change", (e) => scene.setGuitarSkin(e.target.value));
$("#mode-light").checked = scene.modeLighting();
$("#mode-light").addEventListener("change", (e) => scene.setModeLighting(e.target.checked));
// Photo mode: hide the interface, depth of field on the chosen subject, save a PNG.
function setPhotoMode(on) {
  document.body.classList.toggle("photo", on);
  $("#photo-bar").hidden = !on;
  if (on) $("#library").setAttribute("hidden", "");
  scene.setPhoto(on);
}
$("#photo-open").addEventListener("click", () => setPhotoMode(true));
$("#photo-exit").addEventListener("click", () => setPhotoMode(false));
$("#photo-subject").addEventListener("change", (e) => scene.setPhotoOptions({ subject: e.target.value }));
$("#photo-blur").addEventListener("input", (e) => scene.setPhotoOptions({ blur: Number(e.target.value) }));
$("#photo-shoot").addEventListener("click", async () => {
  const bar = $("#photo-bar");
  bar.style.visibility = "hidden";
  const url = await scene.capturePhoto();
  bar.style.visibility = "";
  const a = document.createElement("a");
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  a.download = `nova-go-sonic-studio-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.png`;
  a.href = url;
  a.click();
});
document.addEventListener("keydown", (e) => {
  if (e.code !== "KeyP" || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.target?.closest?.("input, textarea, select, [contenteditable]")) return;
  setPhotoMode(!document.body.classList.contains("photo"));
});
// ---------- Battery saver ----------
$("#power-saver").value = scene.power().setting;
$("#power-saver").addEventListener("change", (e) => scene.setPowerSaver(e.target.value));
const powerNote = ({ saver, onBattery }) => {
  $("#power-note").textContent = saver
    ? "Battery saver is on: 24 fps when still, no ambient occlusion, slightly lower resolution."
    : onBattery ? "On battery." : "Plugged in: full quality.";
};
on("power", powerNote);
powerNote(scene.power());

// ---------- Shortcuts dialog (?) ----------
const keysDialog = $("#keys-dialog");
const openKeys = (open) => {
  keysDialog.hidden = !open;
  if (open) keysDialog.querySelector("[data-close]").focus();
};
$("#help-keys").addEventListener("click", () => openKeys(true));
keysDialog.addEventListener("click", (e) => {
  if (e.target === keysDialog || e.target.closest("[data-close]")) openKeys(false);
});
document.addEventListener("keydown", (e) => {
  if (e.target?.closest?.("input, textarea, select, [contenteditable]")) return;
  if (e.key === "?") openKeys(keysDialog.hidden);
  else if (e.key === "Escape" && !keysDialog.hidden) openKeys(false);
});

// ---------- First run tour ----------
// Each step flies the camera to a part of the studio: [title, text, camera position, look target].
const TOUR = [
  ["Welcome to the studio", "An unofficial fan project for the Enya NOVA Go Sonic: a personal project, made just for fun and not made or endorsed by Enya Music. Press Next for a short walk through the studio.",
    [0.3, 1.45, 2.9], [0.0, 1.2, -1.6]],
  ["Your guitarist", "Connect the guitar (top left). When it connects, the player picks the guitar up; when it disconnects, it goes back on the stand. Press G to do that by hand. Listen makes the player move with what you play.",
    [0.95, 1.45, 0.75], [-0.05, 1.1, -1.75]],
  ["Modes and light", "The four mode keys at the top match the guitar's LED colours. The neon, the LED strips, the wall lights and the record frames all follow the active mode.",
    [0.0, 1.55, 0.6], [0.0, 2.15, -2.75]],
  ["Amps", "Click an amp to switch to it, drag its knobs up and down (Shift for fine steps). The panel on the right shows every control of the selected device.",
    null, null, "amps"],
  ["Pedalboard", "Every effect on the guitar is a pedal here: click a footswitch to turn it on or off, drag a knob to change it.",
    null, null, "board"],
  ["Presets", "Presets opens every preset: on the guitar, community, yours and local. Keys 1 to 0 jump to preset 1 to 10. In Presets › On Guitar the Main Knob can step through all 16 presets or your ★ setlist.",
    [0.3, 1.45, 2.9], [0.0, 1.2, -1.6]],
  ["Tone Lab", "Describe a sound and press Enter: our AI and Enya AI both suggest tones. It needs your Enya sign in (Presets). Our AI gives 5 tones per hour, Enya AI keeps answering after that.",
    [0.9, 1.35, 0.05], [1.75, 1.05, -1.35]],
  ["Guitar wall", "An SG style, a V style and a grand auditorium acoustic hang on the slat wall, next to the amp stack.",
    [-0.25, 1.55, -1.05], [-0.55, 1.4, -2.75]],
  ["Drums and keys", "The back corner holds the drum kit and the keys.",
    null, null, "drums"],
  ["Lounge", "The lounge corner: sofa, record cabinet and the record wall above it.",
    [-0.2, 1.75, -0.35], [2.9, 1.25, 1.2]],
  ["Look around", "Drag to orbit, double click to zoom to a device, WASD to walk. P opens photo mode, ? lists all shortcuts, Library holds the settings and the tour.",
    [0.3, 1.45, 2.9], [0.0, 1.2, -1.6]],
];
let tourStep = -1;
function showTour(i) {
  tourStep = i;
  const el = $("#tour");
  if (i < 0 || i >= TOUR.length) {
    if (!el.hidden) scene.flyTo("overview");
    el.hidden = true;
    localStorage.setItem("enyahack.tourDone", "1");
    return;
  }
  el.hidden = false;
  $("#tour-step").textContent = `${i + 1} / ${TOUR.length}`;
  const [title, text, pos, target, view] = TOUR[i];
  $("#tour-title").textContent = title;
  $("#tour-text").textContent = text;
  if (view) scene.flyTo(view);
  else if (pos) scene.fly(pos, target, 1.6);
  $("#tour-next").textContent = i === TOUR.length - 1 ? "Done" : "Next";
  $("#tour-next").focus();
}
$("#tour-next").addEventListener("click", () => showTour(tourStep + 1));
$("#tour-skip").addEventListener("click", () => showTour(-1));
$("#help-tour").addEventListener("click", () => {
  $("#library").setAttribute("hidden", "");
  showTour(0);
});
on("ready", () => {
  if (!localStorage.getItem("enyahack.tourDone")) setTimeout(() => showTour(0), 900);
});

// ---------- Settings backup ----------
$("#backup-export").addEventListener("click", () => {
  const data = {};
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k.startsWith("enyahack.")) data[k] = localStorage.getItem(k);
  }
  const blob = new Blob([JSON.stringify({ app: "nova-go-sonic-studio", version: 1, saved: new Date().toISOString(), data }, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `nova-go-sonic-settings-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
});
$("#backup-import").addEventListener("click", () => $("#backup-file").click());
$("#backup-file").addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  e.target.value = "";
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    if (parsed?.app !== "nova-go-sonic-studio" || typeof parsed.data !== "object") throw new Error("not a settings file from this app");
    let n = 0;
    for (const [k, v] of Object.entries(parsed.data)) {
      if (!k.startsWith("enyahack.") || typeof v !== "string") continue;
      localStorage.setItem(k, v);
      n++;
    }
    core.log("info", `Imported ${n} settings, reloading`);
    location.reload();
  } catch (err) {
    core.log("err", `Import failed: ${err.message}`);
    alertBox(`Import failed: ${err.message}`);
  }
});
function alertBox(text) {
  const n = $("#power-note");
  n.textContent = text;
}

$("#mode-cue").checked = cue.on;
$("#mode-cue").addEventListener("change", (e) => {
  cue.on = e.target.checked;
  localStorage.setItem("enyahack.modeCue", cue.on ? "on" : "off");
});

renderModeBar();
renderAi();
emit("link");
emit("status", navigator.bluetooth
  ? { text: "Not connected", kind: "idle" }
  : { text: "No Web Bluetooth: open in Chrome via localhost", kind: "error" });
