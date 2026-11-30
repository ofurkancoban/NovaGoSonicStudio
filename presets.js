// Preset browser: the 16 presets stored on the guitar, community presets, your Enya presets,
// a favorites setlist and local tones. Cloud data comes from server.py (/api/enya/*).
import * as core from "./core.js";

const { state, P, on } = core;
const $ = (sel, root = document) => root.querySelector(sel);
const h = (tag, attrs = {}, ...children) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") el.className = v;
    else if (k === "style") el.style.cssText = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) el.setAttribute(k, v === true ? "" : v);
  }
  el.append(...children.flat().filter((c) => c != null && c !== false));
  return el;
};

const BANK_COLORS = P.MODE_COLORS;
const LOCAL_COLOR = "#9fb3c8";
const TABS = [
  { key: "bank", label: "On Guitar" },
  { key: "fav", label: "★ Setlist" },
  { key: "community", label: "Community" },
  { key: "mine", label: "Mine" },
  { key: "local", label: "Local" },
];
const CLOUD_TABS = new Set(["community", "mine"]);
const SORTS = [
  { key: "custom", label: "My order" },
  { key: "name", label: "Name" },
  { key: "likes", label: "Most liked" },
  { key: "uses", label: "Most used" },
];
const FAV_KEY = "enyahack.favorites";

const ui = {
  status: { loggedIn: false, nickname: "" },
  tab: localStorage.getItem("enyahack.presetTab") || "bank",
  bank: 0,
  sort: localStorage.getItem("enyahack.presetSort") || "custom",
  query: "",
  items: [],
  bankItems: [],
  page: 0,
  pages: 0,
  total: 0,
  offline: false,
  busy: false,
  error: "",
  notice: "",
  activeKey: "",
  email: "",
  details: new Map(),
};

const keyOf = (it) => it.key || `${it.group}:${it.id}`;
const colorOf = (it) => (it.bank >= 0 ? BANK_COLORS[it.bank] : LOCAL_COLOR) || LOCAL_COLOR;

// ---------- Cloud calls ----------

async function api(path, opts) {
  const res = await fetch(path, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

const postJson = (path, body) => api(path, {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
});

async function refreshStatus() {
  try {
    ui.status = await api("/api/enya/status");
  } catch {
    ui.status = { loggedIn: false, nickname: "" };
  }
}

async function signIn(email, password) {
  ui.busy = true;
  ui.error = "";
  render();
  try {
    ui.status = await postJson("/api/enya/login", { email, password });
    ui.busy = false;
    core.refreshQuota();
    await load(true);
  } catch (err) {
    ui.error = err.message;
  } finally {
    ui.busy = false;
    render();
  }
}

async function signOut() {
  ui.status = await postJson("/api/enya/logout", {}).catch(() => ({ loggedIn: false }));
  core.refreshQuota();
  await load(true);
}

async function loadBanks() {
  const res = await api("/api/enya/banks");
  ui.bankItems = res.items;
  ui.offline = !!res.offline;
  return res.items;
}

// ---------- Local data: favorites (setlist) and local tones ----------

const loadFavs = () => JSON.parse(localStorage.getItem(FAV_KEY) || "[]");
const saveFavs = (list) => localStorage.setItem(FAV_KEY, JSON.stringify(list));
const isFav = (it) => loadFavs().some((f) => f.key === (it.srcKey || keyOf(it)));

function localItems() {
  return core.localTones().map(({ name, tone }) => ({
    key: `local:${name}`, id: name, group: "local", name, author: "this computer", bank: -1, slot: null,
    style: core.chainSummary(tone).split(" · ").slice(0, 2).join(" · "), likes: 0, uses: 0, thumb: "", tone,
  }));
}

function favItems() {
  return loadFavs().map((f) => ({ ...f, group: "fav", srcKey: f.key, key: `fav:${f.key}` }));
}

async function toggleFav(it) {
  const k = it.srcKey || keyOf(it);
  const list = loadFavs();
  const i = list.findIndex((f) => f.key === k);
  if (i >= 0) {
    list.splice(i, 1);
  } else {
    // Keep the full settings with the favorite, so the setlist also works offline.
    const tone = await toneOf(it);
    if (!tone) return;
    const { group, id, name, author, bank, slot, style, likes, uses, thumb, img } = it;
    list.push({ key: k, srcGroup: group, cloudId: group === "local" ? "" : id, id, name, author, bank, slot, style, likes, uses, thumb, img, tone });
  }
  saveFavs(list);
  if (ui.tab === "fav") ui.items = favItems();
  render();
}

// ---------- Loading lists ----------

async function load(reset = false) {
  if (ui.busy && !reset) return;
  ui.error = "";
  if (reset) {
    ui.items = [];
    ui.page = 0;
    ui.pages = 0;
  }
  if (ui.tab === "fav" || ui.tab === "local") {
    ui.items = ui.tab === "fav" ? favItems() : localItems();
    ui.page = ui.pages = 1;
    render();
    return;
  }
  ui.busy = true;
  render();
  try {
    if (ui.tab === "bank") {
      ui.items = await loadBanks();
      ui.page = ui.pages = 1;
    } else if (ui.status.loggedIn) {
      const next = ui.page + 1;
      const q = new URLSearchParams({ bank: ui.bank, page: next, q: ui.query });
      const res = await api(`/api/enya/${ui.tab}?${q}`);
      const seen = new Set(ui.items.map(keyOf));
      ui.items.push(...res.items.filter((i) => !seen.has(keyOf(i))));
      ui.page = res.page || next;
      ui.pages = res.pages || ui.page;
      ui.total = res.total || ui.items.length;
    }
  } catch (err) {
    ui.error = err.message;
  } finally {
    ui.busy = false;
    render();
  }
}

function setTab(key) {
  ui.tab = key;
  localStorage.setItem("enyahack.presetTab", key);
  load(true);
}

// ---------- Ordering ----------

const orderKey = () => `enyahack.order.${ui.tab}.${CLOUD_TABS.has(ui.tab) ? ui.bank : "all"}`;
const loadOrder = () => JSON.parse(localStorage.getItem(orderKey()) || "[]");
const saveOrder = (keys) => localStorage.setItem(orderKey(), JSON.stringify(keys));

function visible() {
  let list = ui.items.slice();
  if (ui.tab === "bank") list.sort((a, b) => a.bank - b.bank || (a.slot ?? 0) - (b.slot ?? 0));
  if (ui.sort === "name") list.sort((a, b) => a.name.localeCompare(b.name));
  else if (ui.sort === "likes") list.sort((a, b) => b.likes - a.likes);
  else if (ui.sort === "uses") list.sort((a, b) => b.uses - a.uses);
  else {
    const order = loadOrder();
    const rank = new Map(order.map((k, i) => [k, i]));
    list = list
      .map((it, i) => ({ it, r: rank.has(keyOf(it)) ? rank.get(keyOf(it)) : order.length + i }))
      .sort((a, b) => a.r - b.r)
      .map((x) => x.it);
  }
  return list;
}

function moveItem(dragKey, targetKey, after) {
  const keys = visible().map(keyOf).filter((k) => k !== dragKey);
  let at = keys.indexOf(targetKey);
  if (at < 0) return;
  if (after) at += 1;
  keys.splice(at, 0, dragKey);
  saveOrder(keys);
  if (ui.sort !== "custom") setSort("custom");
  else render();
}

function setSort(key) {
  ui.sort = key;
  localStorage.setItem("enyahack.presetSort", key);
  render();
}

// ---------- Tones ----------

async function toneOf(it) {
  if (it.tone) return it.tone;
  let vo = it.vo || ui.details.get(it.id);
  if (!vo && it.id) {
    try {
      const d = await api(`/api/enya/detail?id=${encodeURIComponent(it.id)}`);
      vo = d.vo;
      if (vo) ui.details.set(it.id, vo);
    } catch (err) {
      ui.error = `${it.name}: ${err.message}`;
    }
  }
  const tone = P.fromEnya(vo);
  if (!tone && !ui.error) ui.error = `${it.name}: this preset has no effect settings to load.`;
  return tone;
}

function isActive(it) {
  if (it.group === "bank") return state.timbre.bank === it.bank && state.timbre.presets[it.bank] === it.slot;
  return ui.activeKey === keyOf(it);
}

async function apply(it) {
  ui.error = "";
  const tone = await toneOf(it);
  if (!tone) return render();
  ui.activeKey = keyOf(it);
  if (it.group === "bank") core.loadCloudTone(tone, { bank: it.bank, slot: it.slot, name: it.name });
  else core.loadCloudTone(tone, { name: it.name });
  render();
}

function step(dir) {
  const list = visible();
  if (!list.length) return;
  let i = list.findIndex(isActive);
  i = i < 0 ? (dir > 0 ? 0 : list.length - 1) : (i + dir + list.length) % list.length;
  apply(list[i]);
  requestAnimationFrame(() => $(`.pb-card[data-key="${CSS.escape(keyOf(list[i]))}"]`)?.scrollIntoView({ block: "nearest" }));
}

// ---------- Main Knob: step through 16 presets or the setlist from the guitar ----------

function customOrder(list, key) {
  const order = JSON.parse(localStorage.getItem(key) || "[]");
  const rank = new Map(order.map((k, i) => [k, i]));
  return list
    .map((it, i) => ({ it, r: rank.has(keyOf(it)) ? rank.get(keyOf(it)) : order.length + i }))
    .sort((a, b) => a.r - b.r)
    .map((x) => x.it);
}

async function knobList(source = core.knob.mode) {
  if (source === "setlist") return customOrder(favItems(), "enyahack.order.fav.all");
  if (!ui.bankItems.length) await loadBanks();
  const canonical = ui.bankItems.slice().sort((a, b) => a.bank - b.bank || (a.slot ?? 0) - (b.slot ?? 0));
  return customOrder(canonical, "enyahack.order.bank.all");
}

// Where an item lives on the guitar, if it is one of the 16 slots.
const slotOf = (it) => (it.group === "bank" || it.srcGroup === "bank") && it.slot != null ? { bank: it.bank, slot: it.slot } : null;

let knobLast = "";
async function knobStep() {
  const list = await knobList();
  if (!list.length) {
    ui.notice = core.knob.mode === "setlist" ? "Main Knob: the setlist is empty, star some presets first." : "Main Knob: no guitar presets loaded.";
    render();
    return false;
  }
  const t = state.timbre;
  // Where are we now: the preset the guitar is on (if it is in the list), else the last knob step.
  let i = list.findIndex((it) => { const s = slotOf(it); return s && s.bank === t.bank && s.slot === t.presets[t.bank]; });
  if (core.knob.mode === "setlist" || i < 0) {
    const j = list.findIndex((it) => keyOf(it) === knobLast);
    if (j >= 0) i = j;
  }
  return playItem(list, list[(i + 1) % list.length], "Main Knob");
}

// Loads one item of a performance list: its own mode and slot if it is a guitar slot, else the active mode.
async function playItem(list, next, via) {
  const t = state.timbre;
  const tone = await toneOf(next);
  if (!tone) return false;
  const target = slotOf(next) || { bank: t.bank, slot: t.presets[t.bank] };
  core.loadCloudTone(tone, { bank: target.bank, slot: target.slot, name: next.name, force: true });
  knobLast = keyOf(next);
  ui.activeKey = keyOf(next);
  const pos = list.indexOf(next) + 1;
  ui.notice = `${via} → ${next.name}  (${pos}/${list.length}, ${P.MODES[target.bank]})`;
  core.log("info", ui.notice);
  toast(pos, next.name, target.bank, via);
  render();
  return true;
}

// Number keys: 1..9 and 0 = presets 1..10, Shift + digit = 11..20, from the same list the Main Knob uses
// (the ★ setlist when the knob is set to it, otherwise the 16 guitar presets in your order).
async function jumpTo(n) {
  const source = core.knob.mode === "setlist" ? "setlist" : "slots";
  const list = await knobList(source);
  const item = list[n - 1];
  if (!item) {
    toast(n, `no preset ${n} in the ${source === "setlist" ? "setlist" : "16 presets"}`, -1, "Key");
    return;
  }
  await playItem(list, item, `Key ${n}`);
}

let toastTimer = 0;
function toast(n, name, bank, via) {
  let el = $("#pb-toast");
  if (!el) {
    el = h("div", { id: "pb-toast", role: "status", "aria-live": "polite" });
    document.body.append(el);
  }
  el.style.setProperty("--bc", P.MODE_COLORS[bank] || "#9fb3c8");
  el.replaceChildren(h("i", {}, String(n)), h("span", {}, h("b", {}, name), h("small", {}, `${bank >= 0 ? P.MODES[bank] : ""}${bank >= 0 ? " · " : ""}${via}`)));
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 1800);
}

function knobControl() {
  const modes = [["off", "Guitar"], ["slots", "16 presets"], ["setlist", "★ Setlist"]];
  return h("div", { class: "pb-knob", title: "What a press on the guitar's Main Knob does while the app is connected" },
    h("span", {}, "Main Knob"),
    modes.map(([k, label]) => h("button", {
      type: "button", class: core.knob.mode === k ? "active" : "",
      onclick: () => { core.setKnobMode(k); knobLast = ""; },
    }, label)));
}

// ---------- Writing to a guitar slot ----------

// One slot picker for the whole app (preset cards and AI suggestions). Two steps on purpose:
// pick a slot, then confirm, so nothing is overwritten by a stray click.
const picker = { item: null, pick: null, cloud: true, busy: false, error: "" };

export async function openSlotDialog(it) {
  Object.assign(picker, { item: it, pick: null, busy: false, error: "" });
  const cloudId = it.cloudId || (["bank", "community", "mine", "fav"].includes(it.group) ? it.id : "");
  picker.cloud = ui.status.loggedIn && !!cloudId;
  renderPicker();
  if (!ui.bankItems.length) {
    try {
      await refreshStatus();
      await loadBanks();
    } catch { /* names just show as "empty" */ }
    renderPicker();
  }
}

function closePicker() {
  picker.item = null;
  renderPicker();
}

async function writeToSlot() {
  const it = picker.item;
  if (!it || !picker.pick) return;
  const { bank, slot } = picker.pick;
  picker.busy = true;
  picker.error = "";
  renderPicker();
  const done = [];
  try {
    const tone = await toneOf(it);
    if (!tone) throw new Error(ui.error || "this tone has no settings");
    if (core.isConnected()) {
      core.writeSlot(tone, bank, slot, it.name, { keepAi: it.group === "ai" });
      ui.activeKey = keyOf(it);
      done.push("guitar");
    }
    const cloudId = it.cloudId || (it.group !== "local" && it.group !== "ai" ? it.id : "");
    if (picker.cloud && cloudId) {
      const deviceId = await core.readDeviceId();
      const res = await postJson("/api/enya/slot", { deviceId, bank, slot, id: cloudId, name: it.name, img: it.img || "" });
      ui.bankItems = res.items;
      if (ui.tab === "bank") ui.items = res.items;
      done.push("Enya account");
    }
    if (!done.length) throw new Error("Connect the guitar first.");
    const msg = `"${it.name}" is now ${P.MODES[bank]} preset ${slot + 1} (${done.join(" + ")})`;
    ui.notice = msg;
    core.log("info", msg);
    picker.item = null;
    render();
  } catch (err) {
    picker.error = err.message;
  } finally {
    picker.busy = false;
    renderPicker();
  }
}

function renderPicker() {
  let host = $("#slot-picker");
  if (!host) {
    host = h("div", { id: "slot-picker" });
    document.body.append(host);
  }
  const it = picker.item;
  if (!it) {
    host.replaceChildren();
    return;
  }
  const connected = core.isConnected();
  const cloudId = it.cloudId || (it.group !== "local" && it.group !== "ai" ? it.id : "");
  const canCloud = ui.status.loggedIn && !!cloudId;
  const at = (b, s) => ui.bankItems.find((x) => x.bank === b && x.slot === s);
  const pick = picker.pick;
  const target = pick ? at(pick.bank, pick.slot) : null;
  const tone = it.tone || P.fromEnya(it.vo);
  const source = { ai: it.source ? `${it.source} suggestion` : "AI suggestion", local: "local tone", community: "community preset", mine: "your Enya preset", bank: "guitar preset", fav: "setlist" }[it.group] || "preset";

  const grid = h("div", { class: "sp-grid" }, P.MODES.map((m, b) => h("div", { class: "sp-col", style: `--bc:${P.MODE_COLORS[b]}` },
    h("div", { class: "sp-head" }, h("i", {}), h("b", {}, m)),
    [0, 1, 2, 3].map((s) => {
      const cur = at(b, s);
      const playing = state.timbre.bank === b && state.timbre.presets[b] === s;
      const chosen = pick && pick.bank === b && pick.slot === s;
      return h("button", {
        type: "button", class: `sp-slot${chosen ? " chosen" : ""}${playing ? " playing" : ""}`, disabled: picker.busy,
        "aria-pressed": chosen ? "true" : "false",
        onclick: () => { picker.pick = { bank: b, slot: s }; picker.error = ""; renderPicker(); },
      },
      h("span", { class: `sp-thumb${chosen ? " new" : ""}` }, chosen
        ? (it.thumb ? h("img", { src: it.thumb, alt: "" }) : h("em", {}, "NEW"))
        : cur?.thumb ? h("img", { src: cur.thumb, alt: "" }) : h("em", {}, String(s + 1))),
      h("span", { class: "sp-txt" },
        h("small", {}, `Preset ${s + 1}${playing ? " · active" : ""}`),
        h("b", {}, chosen ? it.name : cur?.name || "empty"),
        chosen && cur ? h("s", {}, cur.name) : null));
    }))));

  const cloudBox = h("input", { type: "checkbox", checked: picker.cloud && canCloud, disabled: !canCloud || picker.busy,
    onchange: (e) => { picker.cloud = e.target.checked; renderPicker(); } });
  const confirmText = !pick ? "Pick a slot above"
    : `Write to ${P.MODES[pick.bank]} · preset ${pick.slot + 1}${target ? ` (replaces "${target.name}")` : ""}`;
  const canWrite = !!pick && !picker.busy && (connected || (picker.cloud && canCloud));

  host.replaceChildren(h("div", { class: "sp-modal", onclick: (e) => { if (e.target.classList.contains("sp-modal")) closePicker(); } },
    h("div", { class: "sp-dialog", role: "dialog", "aria-label": "Assign to a guitar preset" },
      h("header", {},
        h("div", {},
          h("small", {}, `Assign ${source} to a guitar preset`),
          h("h3", {}, it.name),
          tone ? h("p", { class: "sp-chain" }, core.chainSummary(tone)) : null),
        h("button", { class: "ghost", type: "button", onclick: closePicker }, "✕")),
      h("ol", { class: "sp-steps" },
        h("li", { class: pick ? "done" : "now" }, "Choose the mode and preset number"),
        h("li", { class: pick ? "now" : "" }, "Confirm: the guitar switches there and stores the sound")),
      grid,
      !connected ? h("p", { class: "sp-warn" }, canCloud
        ? "Guitar not connected: only your Enya account will be updated. Connect to write it to the guitar too."
        : "Guitar not connected: connect it first to write this tone.") : null,
      h("label", { class: "pb-check" }, cloudBox, canCloud
        ? " Also update my Enya account, so the Enya app shows it in this slot"
        : it.group === "ai" || it.group === "local"
          ? " Enya account: not available for AI and local tones (they only exist here), they go to the guitar"
          : " Enya account: sign in from Presets to update it too"),
      picker.error ? h("p", { class: "ai-error" }, picker.error) : null,
      h("div", { class: "sp-actions" },
        h("button", { class: "btn", type: "button", onclick: closePicker }, "Cancel"),
        h("button", { class: "btn primary", type: "button", disabled: !canWrite, onclick: writeToSlot },
          picker.busy ? "Writing..." : confirmText)))));
}

// ---------- Rendering ----------

function thumb(it) {
  if (it.thumb) return h("img", { src: it.thumb, alt: "", loading: "lazy", draggable: "false" });
  const initials = it.name.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
  return h("span", { class: "pb-ph" }, initials || "?");
}

function card(it) {
  const fav = isFav(it);
  const el = h("div", {
    class: `pb-card${isActive(it) ? " active" : ""}`,
    role: "button", tabindex: "0",
    "data-key": keyOf(it),
    draggable: "true",
    style: `--bc:${colorOf(it)}`,
    title: it.group === "bank" ? `Load ${P.MODES[it.bank]} preset ${(it.slot ?? 0) + 1}` : "Load into the active mode",
    onclick: () => apply(it),
    onkeydown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); apply(it); } },
  },
  h("span", { class: "pb-thumb" }, thumb(it),
    it.group === "bank" ? h("em", { class: "pb-slot" }, `${(it.slot ?? 0) + 1}`) : null,
    h("span", { class: "pb-acts" },
      h("button", { type: "button", class: `pb-act${fav ? " on" : ""}`, title: fav ? "Remove from setlist" : "Add to setlist",
        onclick: (e) => { e.stopPropagation(); toggleFav(it); } }, fav ? "★" : "☆"),
      h("button", { type: "button", class: "pb-act", title: "Write to a guitar slot",
        onclick: (e) => { e.stopPropagation(); openSlotDialog(it); } }, "⇩"),
      it.group === "local" ? h("button", { type: "button", class: "pb-act", title: "Delete this local tone",
        onclick: (e) => { e.stopPropagation(); core.deletePreset(it.name); load(true); } }, "✕") : null)),
  h("span", { class: "pb-meta" },
    h("b", {}, it.name),
    h("small", {}, [it.author, it.style].filter(Boolean).join(" · ") || P.MODES[it.bank] || ""),
    CLOUD_TABS.has(it.group) && (it.likes || it.uses) ? h("small", { class: "pb-stats" }, `♥ ${it.likes}  ▶ ${it.uses}`) : null));
  el.addEventListener("dragstart", (e) => {
    e.dataTransfer.setData("text/plain", keyOf(it));
    e.dataTransfer.effectAllowed = "move";
    el.classList.add("dragging");
  });
  el.addEventListener("dragend", () => el.classList.remove("dragging"));
  el.addEventListener("dragover", (e) => {
    e.preventDefault();
    const r = el.getBoundingClientRect();
    el.classList.toggle("drop-before", e.clientX < r.left + r.width / 2);
    el.classList.toggle("drop-after", e.clientX >= r.left + r.width / 2);
  });
  el.addEventListener("dragleave", () => el.classList.remove("drop-before", "drop-after"));
  el.addEventListener("drop", (e) => {
    e.preventDefault();
    const after = el.classList.contains("drop-after");
    el.classList.remove("drop-before", "drop-after");
    const k = e.dataTransfer.getData("text/plain");
    if (k && k !== keyOf(it)) moveItem(k, keyOf(it), after);
  });
  return el;
}

function loginForm() {
  const email = h("input", { type: "email", placeholder: "Enya account email", autocomplete: "username", required: true, value: ui.email || "" });
  const pass = h("input", { type: "password", placeholder: "Password", autocomplete: "current-password", required: true });
  return h("form", {
    class: "pb-login",
    onsubmit: (e) => {
      e.preventDefault();
      const p = pass.value;
      pass.value = "";
      ui.email = email.value;
      signIn(email.value, p);
    },
  },
  h("p", { class: "muted" }, "Sign in with your Enya Music account. This is an unofficial fan project: your password passes through this site's server on its way to Enya and is never stored or logged. The sign in is remembered in this browser until you sign out."),
  h("div", { class: "pb-row" }, email, pass, h("button", { class: "btn primary", type: "submit", disabled: ui.busy }, ui.busy ? "..." : "Sign in")));
}

function abBar() {
  const ab = core.ab;
  if (!ab.a || !ab.b) return null;
  return h("div", { class: "pb-ab" },
    h("button", { type: "button", class: `pb-abkey${ab.showing === "a" ? " on" : ""}`, title: "Toggle A/B  (B key)", onclick: core.toggleAB },
      h("i", {}, "A"), h("span", {}, "before")),
    h("button", { type: "button", class: `pb-abkey${ab.showing === "b" ? " on" : ""}`, title: "Toggle A/B  (B key)", onclick: core.toggleAB },
      h("i", {}, "B"), h("span", {}, ab.b.name || "new")),
    h("button", { type: "button", class: "ghost", title: "Keep what is playing and end the comparison", onclick: () => { core.endAB(); render(); } }, "Keep"));
}

function localTools() {
  const name = h("input", { class: "pb-search", placeholder: "Name the current tone", maxlength: "40" });
  return h("form", { class: "pb-tools", onsubmit: (e) => {
    e.preventDefault();
    if (core.saveLocalTone(name.value, core.currentTone())) load(true);
  } }, name, h("button", { class: "btn", type: "submit" }, "Save current"));
}

function render() {
  const root = $("#presets");
  if (!root || root.hidden) return;
  const focusSearch = document.activeElement?.classList.contains("pb-search");
  const scroll = $(".pb-body", root)?.scrollTop || 0;
  const needsLogin = !ui.status.loggedIn && (CLOUD_TABS.has(ui.tab) || (ui.tab === "bank" && !ui.items.length && !ui.busy));
  const list = visible();

  const head = h("header", {},
    h("h2", {}, "Preset Browser", h("small", {}, ui.status.loggedIn ? `Enya cloud · ${ui.status.nickname || "signed in"}${ui.offline ? " · offline copy" : ""}` : ui.offline ? "offline copy" : "Enya cloud")),
    h("div", { class: "pb-actions" },
      ui.status.loggedIn ? h("button", { class: "ghost", type: "button", onclick: signOut }, "Sign out") : null,
      h("button", { class: "ghost", type: "button", onclick: () => toggle(false) }, "Close")));

  const tabs = h("nav", { class: "pb-tabs" }, TABS.map((t) => h("button", {
    type: "button", class: ui.tab === t.key ? "active" : "", onclick: () => setTab(t.key),
  }, t.label)));

  const banks = CLOUD_TABS.has(ui.tab) ? h("nav", { class: "pb-banks" }, P.MODES.map((m, i) => h("button", {
    type: "button", class: ui.bank === i ? "active" : "", style: `--bc:${BANK_COLORS[i]}`,
    onclick: () => { ui.bank = i; load(true); },
  }, m))) : null;

  let searchTimer = 0;
  const search = CLOUD_TABS.has(ui.tab) ? h("input", {
    class: "pb-search", type: "search", placeholder: "Search name...", value: ui.query,
    oninput: (e) => {
      clearTimeout(searchTimer);
      const v = e.target.value;
      searchTimer = setTimeout(() => { ui.query = v; load(true); }, 400);
    },
  }) : h("span", { class: "pb-spacer" });

  const tools = h("div", { class: "pb-tools" },
    h("button", { class: "btn", type: "button", title: "Previous preset  [", onclick: () => step(-1), disabled: !list.length }, "◀ Prev"),
    h("button", { class: "btn", type: "button", title: "Next preset  ]", onclick: () => step(1), disabled: !list.length }, "Next ▶"),
    search,
    abBar(),
    h("select", { class: "pb-sort", onchange: (e) => setSort(e.target.value) },
      SORTS.map((s) => h("option", { value: s.key, selected: ui.sort === s.key }, s.label))),
    ui.sort === "custom" ? h("button", { class: "ghost", type: "button", title: "Forget my order for this list", onclick: () => { localStorage.removeItem(orderKey()); render(); } }, "Reset") : null);

  let body;
  if (needsLogin) body = loginForm();
  else if (ui.tab === "bank" && !(ui.sort === "custom" && loadOrder().length)) {
    body = h("div", { class: "pb-banks-grid" }, P.MODES.map((m, i) => h("section", { class: "pb-bank", style: `--bc:${BANK_COLORS[i]}` },
      h("h3", {}, m, state.timbre.bank === i ? h("em", {}, "active") : null),
      h("div", { class: "pb-grid" }, list.filter((it) => it.bank === i).map(card)))));
  } else {
    const empty = {
      fav: "Your setlist is empty. Star presets (☆) in any tab; drag them here into playing order and step through with [ and ].",
      local: "No local tones yet. Save the current tone above, or press Save on an AI suggestion.",
    }[ui.tab] || "No presets here.";
    body = h("div", {},
      h("div", { class: `pb-grid${ui.tab === "fav" ? " setlist" : ""}` }, list.map(card)),
      !list.length && !ui.busy ? h("p", { class: "muted" }, empty) : null,
      CLOUD_TABS.has(ui.tab) && ui.page < ui.pages ? h("button", { class: "btn pb-more", type: "button", onclick: () => load(), disabled: ui.busy }, ui.busy ? "Loading..." : `Load more (${ui.items.length} of ${ui.total})`) : null);
  }

  root.replaceChildren(...[head, knobControl(), tabs, banks, tools,
    ui.tab === "local" ? localTools() : null,
    ui.error ? h("p", { class: "ai-error" }, ui.error) : null,
    ui.notice ? h("p", { class: "pb-notice" }, ui.notice) : null,
    ui.busy && !ui.items.length ? h("p", { class: "muted" }, "Loading...") : null,
    h("div", { class: "pb-body" }, body),
  ].filter(Boolean));
  $(".pb-body", root).scrollTop = scroll;
  if (focusSearch) {
    const el = $(".pb-search", root);
    el?.focus();
    el?.setSelectionRange?.(el.value.length, el.value.length);
  }
}

export async function toggle(open = $("#presets").hidden) {
  const root = $("#presets");
  root.hidden = !open;
  document.body.classList.toggle("presets-open", open);
  $("#presets-toggle")?.classList.toggle("active", open);
  if (!open) return;
  await refreshStatus();
  if (!ui.items.length) await load(true);
  else render();
}

export function openPresetTab(tab) {
  ui.tab = tab;
  localStorage.setItem("enyahack.presetTab", tab);
  ui.items = [];
  toggle(true);
}

export function initPresets() {
  $("#presets-toggle")?.addEventListener("click", () => toggle());
  document.addEventListener("keydown", (e) => {
    if ($("#presets").hidden || e.target?.closest?.("input, textarea, select") || e.metaKey || e.ctrlKey) return;
    if (e.key === "]") step(1);
    else if (e.key === "[") step(-1);
    else if (e.key === "b" || e.key === "B") core.toggleAB();
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && picker.item) closePicker(); });
  document.addEventListener("keydown", (e) => {
    const m = /^Digit(\d)$/.exec(e.code);
    if (!m || e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
    if (e.target?.closest?.("input, textarea, select, [contenteditable]") || picker.item) return;
    e.preventDefault();
    const d = Number(m[1]);
    jumpTo((d === 0 ? 10 : d) + (e.shiftKey ? 10 : 0));
  });
  on("change", (d) => { if (d?.mod === "timbre") { render(); if (picker.item) renderPicker(); } });
  on("ab", render);
  on("knob", () => { render(); if (core.knob.mode !== "off") knobList().catch(() => {}); });
  if (core.knob.mode !== "off") setTimeout(() => knobList().catch(() => {}), 1500); // warm up so the first press is instant
  core.knob.handler = knobStep;
  on("presets", () => { if (ui.tab === "local") { ui.items = localItems(); render(); } });
}
