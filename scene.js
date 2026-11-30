// 3D studio: amps, pedalboard, desk mixer and guitar, all bound to core.js state.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { HDRLoader } from "three/addons/loaders/HDRLoader.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { GTAOPass } from "three/addons/postprocessing/GTAOPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { BokehPass } from "three/addons/postprocessing/BokehPass.js";
import { audio, updateAudio } from "./audio.js";
import { createGuitarist } from "./avatar.js";
import { buildStudio, ROOM, useModel } from "./studio.js";
import { buildDecor } from "./decor.js";
import { CableWorld, makeAnchor, plug, boxCollider, capsuleCollider } from "./rope.js";
import {
  state, link, ai, on, emit, setParam, getParam, toggleOn, setAmpType, setModType, selectMode,
  limits, fmtParam, labelOf, KNOBS, DEVICES, MIX_SHORT, P,
} from "./core.js";

const SILK = "Futura, 'Avenir Next Condensed', 'Avenir Next', 'Helvetica Neue', sans-serif";
const MONO = "'SF Mono', Menlo, monospace";

// ---------- Canvas texture helpers ----------

function canvasTex(w, h, draw, { repeat, srgb = true } = {}) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const g = c.getContext("2d");
  draw(g, w, h);
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  if (repeat) {
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(repeat[0], repeat[1]);
  }
  t.userData.redraw = (fn) => {
    g.clearRect(0, 0, w, h);
    fn(g, w, h);
    t.needsUpdate = true;
  };
  return t;
}

function speckle(g, w, h, count, alpha = 0.08, light = true) {
  for (let i = 0; i < count; i++) {
    const v = Math.random();
    g.fillStyle = light && v > 0.5 ? `rgba(255,255,255,${alpha * Math.random()})` : `rgba(0,0,0,${alpha * Math.random() * 1.5})`;
    g.fillRect(Math.random() * w, Math.random() * h, 1 + Math.random() * 2, 1 + Math.random() * 2);
  }
}

const rand = (a, b) => a + Math.random() * (b - a);

const TEX = {
  parquet: () => canvasTex(1024, 1024, (g, w, h) => {
    const rowH = 64;
    for (let y = 0; y < h; y += rowH) {
      let x = -rand(0, 300);
      while (x < w) {
        const len = rand(220, 420);
        const l = rand(16, 26);
        g.fillStyle = `hsl(${rand(22, 30)}, ${rand(35, 48)}%, ${l}%)`;
        g.fillRect(x, y, len, rowH);
        g.strokeStyle = `hsla(20, 40%, ${l - 8}%, .35)`;
        for (let k = 0; k < 7; k++) {
          g.beginPath();
          const yy = y + rand(4, rowH - 4);
          g.moveTo(x, yy);
          for (let s = 0; s <= len; s += 20) g.lineTo(x + s, yy + Math.sin(s / rand(30, 60)) * 2);
          g.lineWidth = rand(0.5, 1.5);
          g.stroke();
        }
        g.fillStyle = "rgba(0,0,0,.55)";
        g.fillRect(x, y, 2, rowH);
        x += len;
      }
      g.fillStyle = "rgba(0,0,0,.6)";
      g.fillRect(0, y, w, 2);
    }
    speckle(g, w, h, 20000, 0.06);
  }, { repeat: [5, 5] }),

  wall: () => canvasTex(512, 512, (g, w, h) => {
    g.fillStyle = "#26272b";
    g.fillRect(0, 0, w, h);
    speckle(g, w, h, 30000, 0.05);
  }, { repeat: [6, 3] }),

  foam: (base) => canvasTex(256, 256, (g, w, h) => {
    const n = 4;
    const s = w / n;
    const [r, gg, b] = base;
    const shade = (k) => `rgb(${r * k | 0},${gg * k | 0},${b * k | 0})`;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        const x = i * s;
        const y = j * s;
        const cx = x + s / 2;
        const cy = y + s / 2;
        const tri = (pts, k) => {
          g.fillStyle = shade(k);
          g.beginPath();
          g.moveTo(...pts[0]);
          g.lineTo(...pts[1]);
          g.lineTo(...pts[2]);
          g.fill();
        };
        tri([[x, y], [x + s, y], [cx, cy]], 1.35);
        tri([[x, y], [x, y + s], [cx, cy]], 1.0);
        tri([[x + s, y], [x + s, y + s], [cx, cy]], 0.7);
        tri([[x, y + s], [x + s, y + s], [cx, cy]], 0.5);
      }
    }
    speckle(g, w, h, 6000, 0.12);
  }),

  tolex: () => canvasTex(512, 512, (g, w, h) => {
    g.fillStyle = "#121212";
    g.fillRect(0, 0, w, h);
    for (let i = 0; i < 9000; i++) {
      g.fillStyle = `rgba(255,255,255,${rand(0, 0.06)})`;
      g.beginPath();
      g.arc(rand(0, w), rand(0, h), rand(0.5, 2.2), 0, Math.PI * 2);
      g.fill();
    }
  }, { repeat: [2, 2] }),

  silverGrill: () => canvasTex(512, 512, (g, w, h) => {
    g.fillStyle = "#8f8a82";
    g.fillRect(0, 0, w, h);
    for (let y = 0; y < h; y += 4) {
      g.fillStyle = y % 8 ? "rgba(255,255,255,.18)" : "rgba(0,0,0,.25)";
      g.fillRect(0, y, w, 2);
    }
    for (let x = 0; x < w; x += 4) {
      g.fillStyle = x % 8 ? "rgba(0,0,0,.18)" : "rgba(255,255,255,.12)";
      g.fillRect(x, 0, 2, h);
    }
    speckle(g, w, h, 8000, 0.25);
  }),

  basketGrill: () => canvasTex(512, 512, (g, w, h) => {
    g.fillStyle = "#1a1814";
    g.fillRect(0, 0, w, h);
    const b = 16;
    for (let y = 0; y < h; y += b) {
      for (let x = 0; x < w; x += b) {
        const horiz = ((x + y) / b) % 2 === 0;
        for (let k = 2; k < b; k += 4) {
          g.fillStyle = "rgba(120,108,86,.55)";
          if (horiz) g.fillRect(x + 1, y + k, b - 2, 2);
          else g.fillRect(x + k, y + 1, 2, b - 2);
        }
      }
    }
    g.strokeStyle = "#c9a45a";
    g.lineWidth = 10;
    g.strokeRect(5, 5, w - 10, h - 10);
    speckle(g, w, h, 6000, 0.2);
  }),

  carbon: () => canvasTex(128, 128, (g, w, h) => {
    const s = 16;
    for (let y = 0; y < h; y += s) {
      for (let x = 0; x < w; x += s) {
        const alt = ((x / s + y / s) % 2) === 0;
        const grad = alt ? g.createLinearGradient(x, y, x + s, y) : g.createLinearGradient(x, y, x, y + s);
        grad.addColorStop(0, "#0d0e10");
        grad.addColorStop(0.5, "#34373c");
        grad.addColorStop(1, "#0d0e10");
        g.fillStyle = grad;
        g.fillRect(x, y, s, s);
      }
    }
  }, { repeat: [14, 14] }),

  rug: () => canvasTex(1024, 768, (g, w, h) => {
    g.fillStyle = "#4a1416";
    g.fillRect(0, 0, w, h);
    g.strokeStyle = "#c79a52";
    g.lineWidth = 10;
    g.strokeRect(30, 30, w - 60, h - 60);
    g.lineWidth = 4;
    g.strokeRect(56, 56, w - 112, h - 112);
    g.fillStyle = "#2a0b0c";
    g.fillRect(70, 70, w - 140, h - 140);
    for (let y = 120; y < h - 100; y += 90) {
      for (let x = 120; x < w - 100; x += 90) {
        g.save();
        g.translate(x, y);
        g.rotate(Math.PI / 4);
        g.strokeStyle = "rgba(199,154,82,.55)";
        g.lineWidth = 3;
        g.strokeRect(-22, -22, 44, 44);
        g.fillStyle = "rgba(120,30,30,.8)";
        g.fillRect(-10, -10, 20, 20);
        g.restore();
      }
    }
    speckle(g, w, h, 40000, 0.1);
  }),

  speaker: () => canvasTex(256, 384, (g, w, h) => {
    g.fillStyle = "#151515";
    g.fillRect(0, 0, w, h);
    const ring = (cx, cy, r) => {
      const gr = g.createRadialGradient(cx, cy, r * 0.1, cx, cy, r);
      gr.addColorStop(0, "#3a3a3a");
      gr.addColorStop(0.35, "#0b0b0b");
      gr.addColorStop(0.85, "#262626");
      gr.addColorStop(0.92, "#9a9a9a");
      gr.addColorStop(1, "#111");
      g.fillStyle = gr;
      g.beginPath();
      g.arc(cx, cy, r, 0, Math.PI * 2);
      g.fill();
    };
    ring(w / 2, 90, 46);
    ring(w / 2, 250, 100);
    g.fillStyle = "#ddd";
    g.font = `700 16px ${SILK}`;
    g.textAlign = "center";
    g.fillText("EH-8 MONITOR", w / 2, h - 16);
  }),
};

// Panel texture with labels placed at local x positions (meters) of a panel of width pw.
function panelTex({ pw, ph, bg, ink, labels = [], extra, px = 1024 }) {
  const W = px;
  const H = Math.round((px * ph) / pw);
  return canvasTex(W, H, (g) => {
    if (typeof bg === "function") bg(g, W, H);
    else {
      g.fillStyle = bg;
      g.fillRect(0, 0, W, H);
    }
    g.fillStyle = ink;
    g.textAlign = "center";
    for (const l of labels) {
      g.font = l.font || `700 ${Math.round(H * 0.125)}px ${SILK}`;
      g.fillText(l.text, (l.x / pw + 0.5) * W, (l.y ?? 0.88) * H);
    }
    extra?.(g, W, H);
  });
}

// ---------- Scene ----------

export function initScene(container) {
  // ---------- First load ----------
  // Stand-in boxes (until their models arrive) and the avatar's bind pose must never be seen, so the
  // studio stays behind the loading screen until every file is in, the avatar and guitar are built
  // and a few frames have rendered (shaders compiled).
  const boot = { files: 0, filesDone: 0, guitarist: false, guitar: false, ready: false, stableSince: 0, frames: 0 };
  THREE.DefaultLoadingManager.onStart = (url, loaded, total) => { boot.files = total; boot.filesDone = loaded; };
  THREE.DefaultLoadingManager.onProgress = (url, loaded, total) => {
    boot.files = total;
    boot.filesDone = loaded;
    if (!boot.ready) emit("loading", { loaded, total });
  };
  const bootStart = performance.now();
  const bootTimer = setInterval(() => {
    const now = performance.now();
    const filesIdle = boot.filesDone >= boot.files;
    const done = filesIdle && boot.guitarist && boot.guitar && boot.frames > 3;
    if (done && !boot.stableSince) boot.stableSince = now;
    if (!done) boot.stableSince = 0;
    // Ready once everything stayed loaded for a moment (late requests reset it); give up waiting after 30 s.
    if ((boot.stableSince && now - boot.stableSince > 450) || now - bootStart > 30000) {
      clearInterval(bootTimer);
      boot.ready = true;
      instanceStatics();
      emit("ready", { slow: !done });
    }
  }, 150);

  // Static props that appear several times (acoustic panels, diffusers, bass traps, plants, desk
  // monitors) are drawn as one instanced mesh per model instead of one draw call per copy. Each copy
  // keeps its own tint through the instance colour. Runs once, after everything has loaded.
  function instanceStatics() {
    const groups = new Map();
    scene.updateMatrixWorld(true);
    scene.traverse((o) => {
      if (!o.isMesh || o.isInstancedMesh || o.isSkinnedMesh || !o.visible || Array.isArray(o.material)) return;
      let p = o;
      let url = null;
      while (p) {
        if (p.userData.interact) return; // clickable things stay separate
        if (p.userData.modelUrl) url = p.userData.modelUrl;
        p = p.parent;
      }
      if (!url) return;
      const m = o.material;
      const key = `${o.geometry.uuid}|${m.map?.uuid}|${m.side}|${m.type}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(o);
    });
    let merged = 0;
    for (const list of groups.values()) {
      if (list.length < 2) continue;
      const src = list[0];
      const mat = src.material.clone();
      mat.color.set(0xffffff);
      const inst = new THREE.InstancedMesh(src.geometry, mat, list.length);
      list.forEach((o, i) => {
        inst.setMatrixAt(i, o.matrixWorld);
        inst.setColorAt(i, o.material.color);
        o.visible = false;
      });
      inst.instanceMatrix.needsUpdate = true;
      if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
      inst.castShadow = src.castShadow;
      inst.receiveShadow = src.receiveShadow;
      inst.frustumCulled = false; // spread round the room: the per-instance bounds are not tracked
      inst.name = "instanced";
      scene.add(inst);
      merged += list.length - 1;
    }
    shadowsDirty = true;
    return merged;
  }

  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
  // Capped at 1.5: on a retina screen that is about 44 % fewer pixels than 2, and hard to tell apart.
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
  renderer.setSize(container.clientWidth, container.clientHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  container.append(renderer.domElement);
  const canvas = renderer.domElement;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0b0b0d);
  scene.fog = new THREE.Fog(0x0b0b0d, 6, 12);
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.28;
  new HDRLoader().loadAsync("assets/ph/studio_2k.hdr").then((hdr) => {
    hdr.mapping = THREE.EquirectangularReflectionMapping;
    scene.environment = pmrem.fromEquirectangular(hdr).texture;
    scene.environmentIntensity = 0.45;
    hdr.dispose();
  }).catch((err) => console.warn("HDRI not loaded", err));

  // Slightly wide lens for an interior; the overview frames the whole back wall including the sign.
  const camera = new THREE.PerspectiveCamera(50, container.clientWidth / container.clientHeight, 0.02, 40);
  camera.position.set(0.3, 1.45, 2.9);
  const controls = new OrbitControls(camera, canvas);
  controls.target.set(0.0, 1.2, -1.6);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.minDistance = 0.25;
  controls.maxDistance = 7;
  // Allow the camera below its target so you can look up at the sign, the diffuser and the ceiling
  // (the floor clamp in the loop still keeps it above the floor).
  controls.maxPolarAngle = Math.PI * 0.88;
  controls.zoomToCursor = true;
  controls.update();

  const pickables = [];
  const knobs = []; // { spin, mod, key, index }
  const sliders = []; // { cap, mod, key, index, z0, travel }
  const leds = []; // { mat, test: () => bool, color }
  const anchors = {}; // mod -> { obj, radius, view }
  const updaters = []; // functions called on any change

  const mark = (obj, data) => {
    obj.userData.interact = data;
    obj.traverse((o) => {
      if (o.isMesh && !pickables.includes(o)) pickables.push(o);
    });
  };
  const shadow = (obj) => obj.traverse((o) => {
    if (o.isMesh) {
      o.castShadow = true;
      o.receiveShadow = true;
    }
  });

  // ---------- Materials ----------

  const M = {
    chrome: new THREE.MeshStandardMaterial({ color: 0xe8eaee, metalness: 1, roughness: 0.18 }),
    nickel: new THREE.MeshStandardMaterial({ color: 0xb9bdc3, metalness: 1, roughness: 0.3 }),
    blackPlastic: new THREE.MeshStandardMaterial({ color: 0x0d0d0d, roughness: 0.35 }),
    rubber: new THREE.MeshStandardMaterial({ color: 0x0c0c0c, roughness: 0.65 }),
    darkMetal: new THREE.MeshStandardMaterial({ color: 0x1c1d20, metalness: 0.6, roughness: 0.45 }),
    white: new THREE.MeshStandardMaterial({ color: 0xf2f2f2, roughness: 0.4 }),
    gold: new THREE.MeshStandardMaterial({ color: 0xd9b76a, metalness: 0.9, roughness: 0.3 }),
    tolex: new THREE.MeshStandardMaterial({ map: TEX.tolex(), roughness: 0.85 }),
    wood: new THREE.MeshStandardMaterial({ color: 0x3b2417, roughness: 0.6 }),
  };

  // ---------- Room ----------

  const floor = new THREE.Mesh(new THREE.PlaneGeometry(14, 14), new THREE.MeshStandardMaterial({ map: TEX.parquet(), roughness: 0.55 }));
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  scene.add(floor);

  const rug = new THREE.Mesh(new THREE.PlaneGeometry(3.4, 2.4), new THREE.MeshStandardMaterial({ map: TEX.rug(), roughness: 0.95 }));
  rug.rotation.x = -Math.PI / 2;
  rug.position.set(-0.1, 0.003, -1.45);
  rug.receiveShadow = true;
  scene.add(rug);

  const wallMat = new THREE.MeshStandardMaterial({ map: TEX.wall(), roughness: 0.9 });
  const backWall = new THREE.Mesh(new THREE.PlaneGeometry(14, 5), wallMat);
  backWall.position.set(0, 2.5, -2.8);
  backWall.receiveShadow = true;
  scene.add(backWall);
  const leftWall = new THREE.Mesh(new THREE.PlaneGeometry(10, 5), wallMat);
  leftWall.rotation.y = Math.PI / 2;
  leftWall.position.set(-3.1, 2.5, 0);
  scene.add(leftWall);
  const rightWall = leftWall.clone();
  rightWall.rotation.y = -Math.PI / 2;
  rightWall.position.set(3.4, 2.5, 0);
  scene.add(rightWall);

  // Wood slat diffuser on the left wall.
  for (let i = 0; i < 11; i++) {
    const slat = new THREE.Mesh(new THREE.BoxGeometry(0.06, 2.2, 0.04 + (i % 3) * 0.03), M.wood);
    slat.position.set(-3.07 + (0.02 + (i % 3) * 0.015), 1.6, -2.3 + i * 0.13);
    slat.rotation.y = Math.PI / 2;
    shadow(slat);
    scene.add(slat);
  }

  // Neon sign.
  // ---------- Feature wall behind the player: walnut slats, wall-washer light, signature neon ----------
  // Vertical walnut slats on black felt from floor to ceiling, a cornice hiding a warm LED strip,
  // two wall-washer spots grazing the slats, and the studio name as a warm white neon signature
  // with a small "RECORDING STUDIO" line under it.
  const FEATURE = { x0: -1.42, x1: 1.2, z: -2.8, slatW: 0.032, gap: 0.014, depth: 0.024 };
  const featureCx = (FEATURE.x0 + FEATURE.x1) / 2;
  const featureW = FEATURE.x1 - FEATURE.x0;
  const felt = new THREE.Mesh(new THREE.PlaneGeometry(featureW, 3.1), new THREE.MeshStandardMaterial({ color: 0x0a0a0b, roughness: 1 }));
  felt.position.set(featureCx, 1.55, FEATURE.z + 0.022);
  felt.receiveShadow = true;
  scene.add(felt);
  const slatMat = new THREE.MeshStandardMaterial({ color: 0x8a5a38, roughness: 0.55 });
  const nSlats = Math.floor(featureW / (FEATURE.slatW + FEATURE.gap));
  const slats = new THREE.InstancedMesh(new THREE.BoxGeometry(FEATURE.slatW, 3.1, FEATURE.depth), slatMat, nSlats);
  {
    const m4 = new THREE.Matrix4();
    const tint = new THREE.Color();
    const start = featureCx - ((nSlats - 1) * (FEATURE.slatW + FEATURE.gap)) / 2;
    for (let i = 0; i < nSlats; i++) {
      m4.makeTranslation(start + i * (FEATURE.slatW + FEATURE.gap), 1.55, FEATURE.z + 0.024 + FEATURE.depth / 2);
      slats.setMatrixAt(i, m4);
      const k = 0.86 + Math.random() * 0.22;
      slats.setColorAt(i, tint.setRGB(k, k * (0.96 + Math.random() * 0.06), k * 0.95));
    }
  }
  slats.castShadow = true;
  slats.receiveShadow = true;
  scene.add(slats);
  // Cornice with a warm LED strip glowing down onto the slats.
  const cornice = new THREE.Mesh(new THREE.BoxGeometry(featureW + 0.06, 0.09, 0.12), new THREE.MeshStandardMaterial({ color: 0x24160d, roughness: 0.5 }));
  cornice.position.set(featureCx, 3.1 - 0.045, FEATURE.z + 0.06);
  scene.add(cornice);
  const ledMat = new THREE.MeshBasicMaterial({ color: 0xffc58a, toneMapped: false });
  ledMat.color.multiplyScalar(2.2);
  const led = new THREE.Mesh(new THREE.PlaneGeometry(featureW, 0.012), ledMat);
  led.rotation.x = Math.PI / 2;
  led.position.set(featureCx, 3.1 - 0.091, FEATURE.z + 0.075);
  scene.add(led);
  const washes = [];
  for (const x of [featureCx - featureW * 0.27, featureCx + featureW * 0.27]) {
    const wash = new THREE.SpotLight(0xffc28a, 7, 4.2, 0.62, 0.9, 1.6);
    wash.position.set(x, 3.0, FEATURE.z + 0.35);
    wash.target.position.set(x, 0.6, FEATURE.z + 0.02);
    scene.add(wash, wash.target);
    washes.push(wash);
  }

  // Signature neon: Enya's flame logo over "Nova Go Sonic Studio" in warm white tube with an amber
  // glow, on a faint acrylic plate. Built by makeSign(font) so the lettering can be swapped at
  // runtime (setSignFont); rebuilt once the logo image has loaded.
  const STUDIO_NAME = "Nova Go Sonic Studio";
  const SIGN_FONT = `400 150px Copperplate, 'Copperplate Gothic Light', serif`;
  const signFront = FEATURE.z + 0.024 + FEATURE.depth;
  let signLogo = null; // flame cut out of assets/logo.webp, tinted like the tubes
  let signFont = SIGN_FONT;
  const makeSign = (font) => {
    const measure = document.createElement("canvas").getContext("2d");
    measure.font = font;
    const W = Math.max(Math.ceil(measure.measureText(STUDIO_NAME).width) + 260, 900);
    const LOGO_H = 470; // logo height in canvas px
    const TOP = 70;
    const BASE = TOP + LOGO_H + 200; // text baseline under the logo
    const H = BASE + 110;
    const M_PER_PX = 1.9 / W; // the sign spans about 1.9 m
    const drawSign = (g, w, color) => {
      if (signLogo) {
        const lw = (signLogo.width / signLogo.height) * LOGO_H;
        // Tint the white logo to the tube colour on a scratch canvas, then draw it with the current glow.
        const tint = document.createElement("canvas");
        tint.width = signLogo.width;
        tint.height = signLogo.height;
        const tg = tint.getContext("2d");
        tg.drawImage(signLogo, 0, 0);
        tg.globalCompositeOperation = "source-in";
        tg.fillStyle = color;
        tg.fillRect(0, 0, tint.width, tint.height);
        g.drawImage(tint, w / 2 - lw / 2, TOP, lw, LOGO_H);
      }
      g.font = font;
      g.textAlign = "center";
      g.textBaseline = "alphabetic";
      g.fillStyle = color;
      g.fillText(STUDIO_NAME, w / 2, BASE);
    };
    const neonTex = canvasTex(W, H, (g, w) => {
      g.shadowColor = "rgba(255, 150, 60, 1)";
      for (const [blur, col] of [[46, "rgba(255,170,80,0.55)"], [20, "#ffcf96"], [6, "#fff3e2"]]) {
        g.shadowBlur = blur;
        drawSign(g, w, col);
      }
    });
    // Glow on the slats: blur only (drawn off-canvas, shadow shifted back into view).
    const spillTex = canvasTex(W, H, (g, w) => {
      g.translate(-w * 2, 0);
      g.shadowOffsetX = w * 2;
      g.shadowColor = "rgba(255, 160, 70, 0.85)";
      g.shadowBlur = 90;
      drawSign(g, w, "#000");
    });
    const plateW = W * M_PER_PX;
    const plateH = H * M_PER_PX;
    const group = new THREE.Group();
    group.position.set(featureCx, 2.34, signFront);
    const neonMat = new THREE.MeshBasicMaterial({ map: neonTex, transparent: true, depthWrite: false, toneMapped: false });
    neonMat.color.setScalar(1.5); // over 1 so the bloom pass catches the tubes
    const tubesMesh = new THREE.Mesh(new THREE.PlaneGeometry(plateW, plateH), neonMat);
    tubesMesh.position.z = 0.05;
    const acrylic = new THREE.Mesh(
      new RoundedBoxGeometry(plateW * 0.9, plateH * 0.86, 0.008, 2, 0.02),
      new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.2, metalness: 0, transparent: true, opacity: 0.035, depthWrite: false }),
    );
    acrylic.position.z = 0.042;
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.007, 0.007, 0.042, 12), M.nickel);
      post.rotation.x = Math.PI / 2;
      post.position.set(sx * plateW * 0.42, sy * plateH * 0.39, 0.021);
      group.add(post);
    }
    const spill = new THREE.Mesh(new THREE.PlaneGeometry(plateW, plateH), new THREE.MeshBasicMaterial({
      map: spillTex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false, opacity: 0.8,
    }));
    spill.scale.set(1.05, 1.15, 1);
    spill.position.z = 0.003;
    group.add(spill, acrylic, tubesMesh);
    scene.add(group);
    return { group, neonMat, spill };
  };
  let signParts = makeSign(SIGN_FONT);
  const setSignFont = (font) => {
    signFont = font;
    signParts.group.removeFromParent();
    signParts = makeSign(font);
  };
  // Load the logo and crop it to its visible pixels, then rebuild the sign with it.
  {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement("canvas");
      c.width = img.width;
      c.height = img.height;
      const g = c.getContext("2d");
      g.drawImage(img, 0, 0);
      const d = g.getImageData(0, 0, c.width, c.height).data;
      let x0 = c.width, y0 = c.height, x1 = 0, y1 = 0;
      for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) {
        if (d[(y * c.width + x) * 4 + 3] > 20) {
          x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
        }
      }
      if (x1 <= x0) return;
      const crop = document.createElement("canvas");
      crop.width = x1 - x0 + 1;
      crop.height = y1 - y0 + 1;
      crop.getContext("2d").drawImage(c, -x0, -y0);
      signLogo = crop;
      setSignFont(signFont);
    };
    img.src = "assets/logo.webp";
  }
  // Neon hums: a faint shimmer and, rarely, a short stutter.
  let neonStutter = 0;
  // Mode lighting: the neon, the cornice LED strip and the two wall washers take the colour of the
  // guitar's active mode (the same LED colours as on the guitar), fading over about half a second.
  // Off (Library) brings back the warm studio white.
  const modeLight = {
    enabled: localStorage.getItem("enyahack.modeLight") !== "off",
    amount: 0, // 0 = warm studio light, 1 = full mode colour
    color: new THREE.Color(P.MODE_COLORS[state.timbre.bank] ?? "#ffffff"),
  };
  const WARM = {
    neon: new THREE.Color(1, 1, 1), led: new THREE.Color(0xffc58a), wash: new THREE.Color(0xffc28a),
    accent: new THREE.Color(0xffd7a0), screen: new THREE.Color(0x7dffb6),
  };
  let pulse = 0; // smoothed sound level, only used by the louder modes
  const _target = new THREE.Color();
  const _mix = new THREE.Color();
  const setModeLighting = (v) => {
    modeLight.enabled = v;
    localStorage.setItem("enyahack.modeLight", v ? "on" : "off");
  };
  const modeLightTick = (dt) => {
    const f = 1 - Math.exp(-dt * 6);
    _target.set(P.MODE_COLORS[state.timbre.bank] ?? "#ffffff");
    modeLight.color.lerp(_target, f);
    modeLight.amount += ((modeLight.enabled ? 1 : 0) - modeLight.amount) * f;
    const a = modeLight.amount;
    // The neon keeps a pale core so the lettering stays readable; strip and washers go fuller.
    _mix.copy(WARM.led).lerp(modeLight.color, a);
    ledMat.color.copy(_mix).multiplyScalar(2.2);
    _mix.copy(WARM.wash).lerp(modeLight.color, a * 0.85);
    // Distortion and High Gain: the lights throb gently with the sound coming in.
    const loud = state.timbre.bank >= 2 && modeLight.enabled ? Math.min(1, audio.level * 1.6) : 0;
    pulse += (loud - pulse) * (1 - Math.exp(-dt * 14));
    for (const w of washes) {
      w.color.copy(_mix);
      w.intensity = 7 * (1 + pulse * 0.6);
    }
    ledMat.color.multiplyScalar(1 + pulse * 0.5);
    // The active amp's accent spot and the desk monitor's glow join in.
    _mix.copy(WARM.accent).lerp(modeLight.color, a * 0.7);
    // (amps and screenGlow are built further down; this only runs from the render loop, after setup.)
    for (const amp of amps) amp.accent.color.copy(_mix);
    screenGlow.color.copy(WARM.screen).lerp(modeLight.color, a);
    return _mix.copy(WARM.neon).lerp(modeLight.color, a * 0.7).multiplyScalar(1 + pulse * 0.35);
  };
  const neonTick = (t, dt) => {
    if (neonStutter > 0) neonStutter -= dt;
    else if (Math.random() < 0.0008) neonStutter = 0.1;
    const k = (neonStutter > 0 && Math.sin(t * 90) > 0 ? 0.4 : 1) * (1 + Math.sin(t * 7.3) * 0.015);
    const tint = modeLightTick(dt);
    signParts.neonMat.color.copy(tint).multiplyScalar(1.5 * k);
    signParts.spill.material.color.copy(tint);
    signParts.spill.material.opacity = 0.8 * k;
  };

  // ON AIR sign: lights up while the guitar is connected.
  const onAirTex = canvasTex(512, 160, () => {});
  const drawOnAir = () => onAirTex.userData.redraw((g, w, h) => {
    g.fillStyle = link.connected ? "#e0201a" : "#3a0d0c";
    g.fillRect(0, 0, w, h);
    g.fillStyle = link.connected ? "#fff3ee" : "#6b2a26";
    g.font = `900 104px ${SILK}`;
    g.textAlign = "center";
    if (link.connected) {
      g.shadowBlur = 20;
      g.shadowColor = "#fff";
    }
    g.fillText("ON AIR", w / 2, h * 0.76);
  });
  const onAir = new THREE.Group();
  const onAirBox = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.18, 0.06), M.darkMetal);
  const onAirFace = new THREE.Mesh(new THREE.PlaneGeometry(0.52, 0.16), new THREE.MeshBasicMaterial({ map: onAirTex, toneMapped: false }));
  onAirFace.position.z = 0.031;
  onAir.add(onAirBox, onAirFace);
  onAir.position.set(1.95, 2.62, -2.72);
  scene.add(onAir);
  const onAirLight = new THREE.PointLight(0xff2a1a, 0, 2.5, 2);
  onAirLight.position.set(1.95, 2.5, -2.4);
  scene.add(onAirLight);
  updaters.push(() => {
    drawOnAir();
    onAirLight.intensity = link.connected ? 1.2 : 0;
  });

  // ---------- Lights ----------

  scene.add(new THREE.HemisphereLight(0xbfd2ff, 0x2a1a10, 0.35));
  const key = (x, y, z, tx, ty, tz, intensity, angle, castShadow = true) => {
    const s = new THREE.SpotLight(0xffe2b8, intensity, 9, angle, 0.65, 1.6);
    s.position.set(x, y, z);
    s.target.position.set(tx, ty, tz);
    s.castShadow = castShadow;
    s.shadow.mapSize.set(2048, 2048);
    s.shadow.bias = -0.0004;
    s.shadow.radius = 4;
    scene.add(s, s.target);
    return s;
  };
  key(0.0, 2.95, -0.6, -0.1, 0.4, -2.2, 14, 0.65);
  // Front key over the player: wide and soft, aimed past the pedalboard so its hot spot (and its mirror
  // image in the pedals' tops) no longer sits on the board.
  const frontKey = key(0.1, 2.9, 0.6, -0.1, 0.6, -1.35, 11, 0.7);
  frontKey.penumbra = 1;
  key(1.6, 2.9, -0.3, 1.8, 0.75, -1.3, 14, 0.5, false);
  const rim = new THREE.DirectionalLight(0x6f8cff, 0.35);
  rim.position.set(-3, 2.5, 1);
  scene.add(rim);

  // ---------- Knobs, footswitches, LEDs ----------

  // Rotary knob whose axis is local +Y. Returns the group; set value via registry.
  function makeKnob({ r = 0.009, h = 0.012, style = "black" } = {}) {
    const g = new THREE.Group();
    const spin = new THREE.Group();
    g.add(spin);
    const capMat = style === "chrome" ? M.chrome
      : style === "gold" ? M.gold
        : new THREE.MeshStandardMaterial({ color: 0x111111, roughness: 0.28, metalness: 0.2 });
    const skirt = new THREE.Mesh(new THREE.CylinderGeometry(r * 1.15, r * 1.25, h * 0.35, 40), style === "chrome" ? M.nickel : M.blackPlastic);
    skirt.position.y = h * 0.18;
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.85, r, h, 40), capMat);
    cap.position.y = h * 0.5 + h * 0.18;
    const ptr = new THREE.Mesh(new THREE.BoxGeometry(r * 0.18, h * 0.05, r * 0.85), style === "chrome" || style === "gold" ? M.blackPlastic : M.white);
    ptr.position.set(0, h * 1.18 + 0.0002, -r * 0.45);
    spin.add(skirt, cap, ptr);
    g.userData.spin = spin;
    return g;
  }
  function registerKnob(knob, mod, key, index) {
    knobs.push({ spin: knob.userData.spin, mod, key, index });
    mark(knob, { type: "knob", mod, key, index });
  }
  function makeFootswitch(r = 0.009) {
    const g = new THREE.Group();
    const nut = new THREE.Mesh(new THREE.CylinderGeometry(r * 1.45, r * 1.45, 0.004, 6), M.nickel);
    nut.position.y = 0.002;
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.9, r * 0.9, 0.012, 24), M.nickel);
    stem.position.y = 0.008;
    const dome = new THREE.Mesh(new THREE.SphereGeometry(r, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2), M.chrome);
    dome.position.y = 0.014;
    g.add(nut, stem, dome);
    return g;
  }
  function makeLed(color = 0xff3b2f, r = 0.0032) {
    const mat = new THREE.MeshStandardMaterial({ color: 0x220806, emissive: new THREE.Color(color), emissiveIntensity: 0, roughness: 0.2 });
    const m = new THREE.Mesh(new THREE.SphereGeometry(r, 16, 12), mat);
    const bezel = new THREE.Mesh(new THREE.TorusGeometry(r * 1.2, r * 0.35, 8, 24), M.nickel);
    bezel.rotation.x = Math.PI / 2;
    const g = new THREE.Group();
    g.add(m, bezel);
    g.userData.mat = mat;
    return g;
  }
  function makeJack() {
    const j = new THREE.Mesh(new THREE.CylinderGeometry(0.0055, 0.0055, 0.01, 16), M.nickel);
    j.rotation.z = Math.PI / 2;
    return j;
  }

  // ---------- Amps ----------

  const amps = [];

  function makeAmpCommon({ type, group, panel, knobXs, knobStyle, jewelPos, jackPos, logoMeshes }) {
    // Knobs on a front panel: knob axis points out of the panel (+Z).
    const keys = type === 0 ? ["gain", "bass", "middle", "treble", "master"] : ["gain", "bass", "middle", "treble", "presence", "master"];
    keys.forEach((k, i) => {
      const kn = makeKnob({ r: 0.014, h: 0.016, style: knobStyle });
      kn.rotation.x = Math.PI / 2;
      kn.position.set(knobXs[i], 0, 0.002);
      panel.add(kn);
      knobs.push({ spin: kn.userData.spin, mod: "amp", key: k, ampType: type });
      mark(kn, { type: "knob", mod: "amp", key: k, ampType: type });
    });
    const jewelMat = new THREE.MeshStandardMaterial({ color: 0x5a0d08, emissive: 0xff2a10, emissiveIntensity: 0, roughness: 0.15 });
    const jewel = new THREE.Mesh(new THREE.SphereGeometry(0.011, 20, 12), jewelMat);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.013, 0.003, 8, 24), M.chrome);
    jewel.position.set(jewelPos, 0, 0.006);
    ring.position.set(jewelPos, 0, 0.004);
    panel.add(jewel, ring);
    mark(jewel, { type: "ampPower" });
    const jack = makeJack();
    jack.rotation.set(Math.PI / 2, 0, 0);
    jack.position.set(jackPos, 0, 0.004);
    panel.add(jack);
    const glow = new THREE.PointLight(0xff8a3c, 0, 1.2, 2);
    glow.position.set(0, -0.05, 0.35);
    group.add(glow);
    const accent = new THREE.SpotLight(0xffd7a0, 0, 4, 0.35, 0.7, 1.5);
    accent.position.set(group.position.x, 2.4, group.position.z + 1.2);
    accent.target = group;
    scene.add(accent);
    amps.push({ type, jewelMat, glow, accent, jack, logoMeshes, group });
  }

  // Clean combo (Deluxe Clean).
  {
    const g = new THREE.Group();
    g.position.set(-0.9, 0, -2.25);
    g.rotation.y = 0.12;
    const stand = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.16, 0.28), M.darkMetal);
    stand.position.y = 0.08;
    const cab = new THREE.Mesh(new RoundedBoxGeometry(0.64, 0.5, 0.27, 4, 0.025), M.tolex);
    cab.position.y = 0.16 + 0.25;
    const grill = new THREE.Mesh(new THREE.PlaneGeometry(0.58, 0.31), new THREE.MeshStandardMaterial({
      map: TEX.silverGrill(), roughness: 0.85, emissive: 0xff8a3c, emissiveIntensity: 0,
    }));
    grill.position.set(0, 0.36, 0.1355);
    const xs = [-0.185, -0.105, -0.025, 0.055, 0.135];
    const panelMesh = new THREE.Mesh(new THREE.PlaneGeometry(0.6, 0.1), new THREE.MeshStandardMaterial({
      map: panelTex({
        pw: 0.6, ph: 0.1, bg: (gg, W, H) => {
          gg.fillStyle = "#0d0d0e";
          gg.fillRect(0, 0, W, H);
          gg.fillStyle = "#b8bcc2";
          gg.fillRect(0, 0, W, 6);
          gg.fillRect(0, H - 6, W, 6);
        },
        ink: "#e9e6dc",
        labels: [...["VOLUME", "BASS", "MIDDLE", "TREBLE", "MASTER"].map((t, i) => ({ text: t, x: xs[i] })),
          { text: "INPUT", x: -0.262 }, { text: "POWER", x: 0.225 }],
      }), roughness: 0.4, metalness: 0.3,
    }));
    panelMesh.position.set(0, 0.585, 0.1355);
    const panel = new THREE.Group();
    panel.position.set(0, 0.592, 0.137);
    const logo = new THREE.Mesh(new THREE.PlaneGeometry(0.2, 0.05), new THREE.MeshStandardMaterial({
      map: canvasTex(512, 128, (gg, w, h) => {
        gg.font = "italic 700 78px 'Snell Roundhand', 'Brush Script MT', Georgia, serif";
        gg.textAlign = "center";
        gg.fillStyle = "#f4f1e8";
        gg.shadowColor = "rgba(0,0,0,.6)";
        gg.shadowBlur = 6;
        gg.fillText("Sonic Deluxe", w / 2, h * 0.72);
      }), transparent: true, metalness: 0.6, roughness: 0.3,
    }));
    logo.position.set(-0.17, 0.46, 0.137);
    const handle = new THREE.Mesh(new RoundedBoxGeometry(0.18, 0.02, 0.035, 2, 0.008), M.rubber);
    handle.position.set(0, 0.67, 0);
    g.add(stand, cab, grill, panelMesh, panel, logo, handle);
    for (const sx of [-1, 1]) {
      const foot = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.012, 16), M.rubber);
      foot.position.set(sx * 0.25, 0.006, 0.1);
      g.add(foot);
    }
    scene.add(g);
    makeAmpCommon({ type: 0, group: g, panel, knobXs: xs, knobStyle: "chrome", jewelPos: 0.225, jackPos: -0.262, logoMeshes: [grill] });
    shadow(g);
    mark(g, { type: "amp", ampType: 0 });
    anchors.amp0 = g;
  }

  // 100 Dist head on a 4x12 cabinet.
  {
    const g = new THREE.Group();
    g.position.set(0.5, 0, -2.3);
    g.rotation.y = -0.08;
    const cab = new THREE.Mesh(new RoundedBoxGeometry(0.78, 0.78, 0.36, 4, 0.02), M.tolex);
    cab.position.y = 0.39;
    const grill = new THREE.Mesh(new THREE.PlaneGeometry(0.72, 0.66), new THREE.MeshStandardMaterial({
      map: TEX.basketGrill(), roughness: 0.9, emissive: 0xff7a2c, emissiveIntensity: 0,
    }));
    grill.position.set(0, 0.38, 0.1805);
    const cabLogo = new THREE.Mesh(new THREE.PlaneGeometry(0.22, 0.06), new THREE.MeshStandardMaterial({
      map: canvasTex(512, 140, (gg, w, h) => {
        gg.font = `italic 900 92px ${SILK}`;
        gg.textAlign = "center";
        gg.fillStyle = "#f2e7c9";
        gg.fillText("SONIC", w / 2, h * 0.75);
      }), transparent: true, metalness: 0.7, roughness: 0.3,
    }));
    cabLogo.position.set(-0.2, 0.66, 0.182);
    const corners = [];
    for (const sx of [-1, 1]) {
      for (const sy of [0.02, 0.76]) {
        const c = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.05, 0.05), M.nickel);
        c.position.set(sx * 0.37, sy, 0.165);
        corners.push(c);
      }
    }
    const head = new THREE.Mesh(new RoundedBoxGeometry(0.78, 0.27, 0.26, 4, 0.02), M.tolex);
    head.position.set(0, 0.78 + 0.135, -0.03);
    const xs = [-0.24, -0.16, -0.08, 0.0, 0.08, 0.16];
    const goldPanel = new THREE.Mesh(new THREE.PlaneGeometry(0.74, 0.11), new THREE.MeshStandardMaterial({
      map: panelTex({
        pw: 0.74, ph: 0.11, bg: (gg, W, H) => {
          const gr = gg.createLinearGradient(0, 0, 0, H);
          gr.addColorStop(0, "#efd9a0");
          gr.addColorStop(0.55, "#c4a259");
          gr.addColorStop(1, "#dcbf78");
          gg.fillStyle = gr;
          gg.fillRect(0, 0, W, H);
          for (let x = 0; x < W; x += 2) {
            gg.fillStyle = `rgba(255,255,255,${Math.random() * 0.08})`;
            gg.fillRect(x, 0, 1, H);
          }
        },
        ink: "#1a1408",
        labels: [...["PREAMP", "BASS", "MIDDLE", "TREBLE", "PRESENCE", "MASTER"].map((t, i) => ({ text: t, x: xs[i] })),
          { text: "INPUT", x: -0.32 }, { text: "POWER", x: 0.27 }],
      }), roughness: 0.35, metalness: 0.75,
    }));
    goldPanel.position.set(0, 0.86, 0.1005);
    const panel = new THREE.Group();
    panel.position.set(0, 0.868, 0.102);
    const headLogo = new THREE.Mesh(new THREE.PlaneGeometry(0.34, 0.07), new THREE.MeshStandardMaterial({
      map: canvasTex(768, 160, (gg, w, h) => {
        gg.font = `italic 900 104px ${SILK}`;
        gg.textAlign = "center";
        gg.fillStyle = "#f6f1e3";
        gg.shadowColor = "rgba(0,0,0,.7)";
        gg.shadowBlur = 8;
        gg.fillText("SONIC 100", w / 2, h * 0.76);
      }), transparent: true, metalness: 0.5, roughness: 0.35,
    }));
    headLogo.position.set(0, 0.99, 0.1005);
    const handle = new THREE.Mesh(new RoundedBoxGeometry(0.2, 0.022, 0.04, 2, 0.008), M.rubber);
    handle.position.set(0, 1.06, -0.03);
    g.add(cab, grill, cabLogo, ...corners, head, goldPanel, panel, headLogo, handle);
    scene.add(g);
    makeAmpCommon({ type: 1, group: g, panel, knobXs: xs, knobStyle: "gold", jewelPos: 0.27, jackPos: -0.32, logoMeshes: [grill] });
    shadow(g);
    mark(g, { type: "amp", ampType: 1 });
    anchors.amp1 = g;
  }
  anchors.amp = {
    obj: null, radius: 0,
    view: { pos: [0.12, 1.08, -0.5], target: [0.12, 0.58, -2.25] },
  };

  // ---------- Pedalboard ----------

  // The board faces the player standing behind it (board local +Z points at the player,
  // local +X is the player's right). Signal flows right to left like on a real board.
  const BOARD_W = 0.92;
  const BOARD_D = 0.46;
  const board = new THREE.Group();
  board.position.set(0, 0, -0.8);
  board.rotation.y = Math.PI;
  scene.add(board);
  const pedalBodies = [];
  const boardMesh = new THREE.Mesh(new RoundedBoxGeometry(BOARD_W, 0.035, BOARD_D, 3, 0.01), new THREE.MeshStandardMaterial({
    map: canvasTex(512, 256, (g, w, h) => {
      g.fillStyle = "#0e0e0f";
      g.fillRect(0, 0, w, h);
      speckle(g, w, h, 30000, 0.12);
    }), roughness: 1,
  }));
  boardMesh.position.y = 0.0375;
  const frame = new THREE.Mesh(new RoundedBoxGeometry(BOARD_W + 0.04, 0.03, BOARD_D + 0.04, 3, 0.012), M.darkMetal);
  frame.position.y = 0.017;
  board.add(boardMesh, frame);
  shadow(board);
  const boardTop = 0.055;

  // Pedal factory. layout(group, w, d, topY) adds controls; returns the pedal group.
  function makePedal({ mod, w = 0.075, d = 0.125, h = 0.045, color, ink = "#f2f2f2", name, sub, x, z = -0.075, labels = [], nameZ = 0.007, layout, ledColor = 0xff3b2f, footswitch = true, audioJacks = true, dcSide = false, metal = false }) {
    const g = new THREE.Group();
    g.position.set(x, boardTop, z);
    // Satin powder coat with a light, slightly hazy lacquer: glossy enough to read as metal, without
    // mirroring the ceiling spots into a white blot when the camera is close.
    // Bare (brushed) metal pedals take their brightness from reflections instead of the overhead spots,
    // so a light enclosure does not burn out to white under them.
    const bodyMat = metal
      ? new THREE.MeshPhysicalMaterial({ color, metalness: 0.85, roughness: 0.52 })
      : new THREE.MeshPhysicalMaterial({ color, metalness: 0.3, roughness: 0.5, clearcoat: 0.35, clearcoatRoughness: 0.4 });
    const body = new THREE.Mesh(new RoundedBoxGeometry(w, h, d, 4, 0.006), bodyMat);
    body.position.y = h / 2;
    g.add(body);
    pedalBodies.push(body);
    const top = h + 0.0004;
    // Silkscreen: canvas covering the top face. Canvas top edge = back of the pedal (-z).
    const W = Math.round(512 * Math.max(1, w / 0.075));
    const H = Math.round((W * d) / w);
    const toCx = (lx) => (lx / w + 0.5) * W;
    const toCy = (lz) => (lz / d + 0.5) * H;
    const silk = new THREE.Mesh(new THREE.PlaneGeometry(w * 0.98, d * 0.98), new THREE.MeshStandardMaterial({
      map: canvasTex(W, H, (c) => {
        c.fillStyle = ink;
        c.textAlign = "center";
        const ppm = W / w; // canvas pixels per meter
        c.font = `900 ${Math.round(0.0095 * ppm)}px ${SILK}`;
        c.fillText(name.toUpperCase(), W / 2, toCy(nameZ));
        c.font = `700 ${Math.round(0.0038 * ppm)}px ${SILK}`;
        c.globalAlpha = 0.8;
        c.fillText(sub.toUpperCase(), W / 2, toCy(nameZ) + 0.0055 * ppm);
        c.globalAlpha = 1;
        for (const l of labels) {
          c.font = `700 ${Math.round((l.size ?? 0.07) * 0.075 * ppm)}px ${SILK}`;
          c.fillText(l.text, toCx(l.x), toCy(l.z));
        }
      }), transparent: true, roughness: 0.75,
    }));
    silk.rotation.x = -Math.PI / 2;
    silk.position.y = top;
    g.add(silk);
    // Audio jacks on the sides (input right, output left) and a DC socket on the back face.
    if (audioJacks) {
      for (const sx of [-1, 1]) {
        const j = makeJack();
        j.position.set(sx * (w / 2 + 0.003), h * 0.55, -d * 0.22);
        j.userData.noCollide = true;
        g.add(j);
        const a = makeAnchor(g, new THREE.Vector3(sx * (w / 2 + 0.008), h * 0.55, -d * 0.22), new THREE.Vector3(sx, 0, 0));
        a.name = sx < 0 ? "out" : "in";
      }
    }
    const dcPos = dcSide ? new THREE.Vector3(w / 2 + 0.003, h * 0.6, -d * 0.3) : new THREE.Vector3(w * 0.22, h * 0.68, -d / 2 - 0.003);
    const dcN = dcSide ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, -1);
    const sock = new THREE.Mesh(new THREE.CylinderGeometry(0.0045, 0.0045, 0.004, 16), M.blackPlastic);
    sock.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dcN);
    sock.position.copy(dcPos);
    sock.userData.noCollide = true;
    g.add(sock);
    makeAnchor(g, dcPos.clone().addScaledVector(dcN, 0.002), dcN).name = "dc";
    layout(g, w, d, top);
    if (footswitch) {
      const fs = makeFootswitch();
      fs.position.set(0, top, d * 0.36);
      g.add(fs);
      mark(fs, { type: "toggle", mod });
      const led = makeLed(ledColor);
      led.position.set(0, top + 0.001, d * 0.21);
      g.add(led);
      leds.push({ mat: led.userData.mat, test: () => state[mod].on });
    }
    shadow(g);
    board.add(g);
    mark(g, { type: "select", mod });
    anchors[mod] = { obj: g, radius: Math.max(w, d) * 0.75 };
    return g;
  }

  // Back row, left to right as the player sees it: reverb, delay, mod, eq, gate (input on the right).
  const pedalSpecs = [
    { mod: "reverb", w: 0.075 },
    { mod: "delay", w: 0.075 },
    { mod: "mod", w: 0.075 },
    { mod: "eq", w: 0.1 },
    { mod: "gate", w: 0.075 },
  ];
  const gap = 0.042;
  const total = pedalSpecs.reduce((s, p) => s + p.w, 0) + gap * (pedalSpecs.length - 1);
  let cursor = -total / 2;
  const px = {};
  for (const p of pedalSpecs) {
    px[p.mod] = cursor + p.w / 2;
    cursor += p.w + gap;
  }

  // Mode selector: display, four footswitches with LEDs.
  let modeDisplay;
  makePedal({
    mod: "timbre", w: 0.3, d: 0.13, h: 0.05, color: 0xa8231b, name: "Mode Selector", sub: "edits apply to active mode",
    x: 0, z: 0.115, footswitch: false, audioJacks: false, dcSide: true,
    labels: P.MODES.map((m, i) => ({ text: m.toUpperCase(), x: -0.105 + i * 0.07, z: 0.06, size: 0.06 })),
    nameZ: -0.0035,
    layout: (g, w, d, top) => {
      modeDisplay = canvasTex(256, 72, () => {});
      const disp = new THREE.Mesh(new THREE.PlaneGeometry(0.11, 0.031), new THREE.MeshBasicMaterial({ map: modeDisplay, toneMapped: false }));
      disp.rotation.x = -Math.PI / 2;
      disp.position.set(0, top + 0.0016, -0.038);
      const bezel = new THREE.Mesh(new THREE.BoxGeometry(0.118, 0.002, 0.038), M.blackPlastic);
      bezel.position.set(0, top, -0.038);
      g.add(bezel, disp);
      P.MODES.forEach((m, i) => {
        const fx = -0.105 + i * 0.07;
        const fs = makeFootswitch(0.0085);
        fs.position.set(fx, top, 0.037);
        g.add(fs);
        mark(fs, { type: "mode", index: i });
        const led = makeLed(P.MODE_COLORS[i]);
        led.position.set(fx, top + 0.001, 0.014);
        g.add(led);
        leds.push({ mat: led.userData.mat, test: () => state.timbre.bank === i });
      });
    },
  });
  const drawModeDisplay = () => modeDisplay.userData.redraw((g, w, h) => {
    g.fillStyle = "#120302";
    g.fillRect(0, 0, w, h);
    g.font = `700 46px ${MONO}`;
    g.textAlign = "center";
    const t = state.timbre;
    g.fillStyle = P.MODE_COLORS[t.bank] ?? "#ff4b3a";
    g.shadowColor = P.MODE_COLORS[t.bank] ?? "#ff2a1a";
    g.shadowBlur = 12;
    g.fillText(`${P.MODE_SHORT[t.bank] ?? "---"}.${String(t.presets[t.bank] ?? 0).padStart(2, "0")}`, w / 2, h * 0.72);
  });
  updaters.push(drawModeDisplay);

  makePedal({
    mod: "gate", color: 0x23262b, name: "Gate", sub: "silencer", x: px.gate,
    labels: [
      { text: "THRESH", x: -0.018, z: -0.034 }, { text: "ATTACK", x: 0.018, z: -0.034 },
      { text: "RELEASE", x: -0.018, z: -0.0105 }, { text: "HOLD", x: 0.018, z: -0.0105 },
    ],
    layout: (g, w, d, top) => {
      [["threshold", -0.018, -0.047], ["attack", 0.018, -0.047], ["release", -0.018, -0.0235], ["hold", 0.018, -0.0235]].forEach(([k, x, z]) => {
        const kn = makeKnob({ r: 0.0075, h: 0.011, style: "chrome" });
        kn.position.set(x, top, z);
        g.add(kn);
        registerKnob(kn, "gate", k);
      });
    },
  });

  makePedal({
    mod: "eq", w: 0.1, color: 0x9ea3aa, metal: true, ink: "#16191d", name: "EQ", sub: "graphic 5 band", x: px.eq,
    labels: ["LVL", "80", "240", "750", "2.2K", "6.6K"].map((t, i) => ({ text: t, x: -0.035 + i * 0.014, z: -0.0105, size: 0.05 })),
    layout: (g, w, d, top) => {
      for (let i = 0; i < 6; i++) {
        const sx = -0.035 + i * 0.014;
        const slot = new THREE.Mesh(new THREE.BoxGeometry(0.003, 0.001, 0.044), M.blackPlastic);
        slot.position.set(sx, top + 0.0003, -0.04);
        const mid = new THREE.Mesh(new THREE.BoxGeometry(0.009, 0.0006, 0.0008), M.blackPlastic);
        mid.position.set(sx, top + 0.0004, -0.04);
        const cap = new THREE.Mesh(new RoundedBoxGeometry(0.008, 0.007, 0.0055, 2, 0.0012), M.blackPlastic);
        const line = new THREE.Mesh(new THREE.BoxGeometry(0.0082, 0.0003, 0.0009), M.white);
        line.position.y = 0.0036;
        cap.add(line);
        cap.position.set(sx, top + 0.0035, -0.04);
        g.add(slot, mid, cap);
        const key = i === 0 ? "pregainDb" : "bandsDb";
        sliders.push({ cap, mod: "eq", key, index: i - 1, z0: -0.04, travel: 0.04 });
        mark(cap, { type: "slider", mod: "eq", key, index: i - 1 });
      }
    },
  });

  let modLever;
  makePedal({
    mod: "mod", color: 0x5a2a8a, name: "Mod", sub: "cho · trem · vib", x: px.mod, ledColor: 0xd68cff,
    labels: [{ text: "RATE", x: -0.018, z: -0.03 }, { text: "DEPTH", x: 0.018, z: -0.03 }, { text: "CHO  TRM  VIB", x: 0, z: -0.0085, size: 0.05 }],
    layout: (g, w, d, top) => {
      [["rate", -0.018], ["depth", 0.018]].forEach(([k, x]) => {
        const kn = makeKnob({ r: 0.0085, h: 0.012 });
        kn.position.set(x, top, -0.044);
        g.add(kn);
        registerKnob(kn, "mod", k);
      });
      const nut = new THREE.Mesh(new THREE.CylinderGeometry(0.0045, 0.0045, 0.003, 6), M.nickel);
      nut.position.set(0, top + 0.0015, -0.019);
      modLever = new THREE.Group();
      const bat = new THREE.Mesh(new THREE.CylinderGeometry(0.0012, 0.0018, 0.013, 12), M.chrome);
      bat.position.y = 0.0065;
      modLever.add(bat);
      modLever.position.set(0, top + 0.003, -0.019);
      g.add(nut, modLever);
      mark(nut, { type: "modType" });
      mark(modLever, { type: "modType" });
    },
  });
  updaters.push(() => {
    modLever.rotation.z = (1 - state.mod.type) * 0.45;
  });

  makePedal({
    mod: "delay", color: 0x0e6b66, name: "Echo", sub: "digital delay", x: px.delay, ledColor: 0x3dffde,
    labels: [{ text: "TIME", x: 0, z: -0.027 }, { text: "LEVEL", x: -0.022, z: -0.0075, size: 0.05 }, { text: "REPEATS", x: 0.022, z: -0.0075, size: 0.05 }],
    layout: (g, w, d, top) => {
      const big = makeKnob({ r: 0.011, h: 0.013 });
      big.position.set(0, top, -0.045);
      g.add(big);
      registerKnob(big, "delay", "time");
      [["level", -0.022], ["feedback", 0.022]].forEach(([k, x]) => {
        const kn = makeKnob({ r: 0.0065, h: 0.01 });
        kn.position.set(x, top, -0.02);
        g.add(kn);
        registerKnob(kn, "delay", k);
      });
    },
  });

  makePedal({
    mod: "reverb", color: 0x1c3e8c, name: "Hall", sub: "reverb", x: px.reverb, ledColor: 0x6cb5ff,
    labels: [{ text: "LEVEL", x: -0.012, z: -0.027 }, { text: "DECAY", x: 0.022, z: -0.0075, size: 0.05 }],
    layout: (g, w, d, top) => {
      const big = makeKnob({ r: 0.011, h: 0.013 });
      big.position.set(-0.012, top, -0.045);
      g.add(big);
      registerKnob(big, "reverb", "level");
      const small = makeKnob({ r: 0.0065, h: 0.01 });
      small.position.set(0.022, top, -0.02);
      g.add(small);
      registerKnob(small, "reverb", "decay");
    },
  });

  // Isolated power supply strip behind the back row, one DC output per pedal.
  const meterLeds = [];
  let meterLevel = 0;
  const psu = new THREE.Group();
  psu.position.set(0, boardTop, -0.19);
  {
    const body = new THREE.Mesh(new RoundedBoxGeometry(0.56, 0.032, 0.05, 2, 0.004), new THREE.MeshStandardMaterial({ color: 0x17181b, metalness: 0.6, roughness: 0.4 }));
    body.position.y = 0.016;
    const label = new THREE.Mesh(new THREE.PlaneGeometry(0.12, 0.012), new THREE.MeshStandardMaterial({
      map: canvasTex(512, 52, (g, w, h) => {
        g.fillStyle = "#d9dde3";
        g.font = `800 34px ${SILK}`;
        g.textAlign = "center";
        g.fillText("ISO POWER  9V DC", w / 2, h * 0.75);
      }), transparent: true,
    }));
    label.rotation.x = -Math.PI / 2;
    label.position.set(-0.16, 0.0325, 0);
    const led = makeLed(0x4dff7a, 0.0022);
    led.position.set(-0.24, 0.0325, 0);
    leds.push({ mat: led.userData.mat, test: () => true });
    psu.add(body, label, led);
    pedalBodies.push(body);
    // Input level meter: ten LEDs, green to yellow to red, lit by the sound coming in (Listen).
    const meterLabel = new THREE.Mesh(new THREE.PlaneGeometry(0.04, 0.009), new THREE.MeshStandardMaterial({
      map: canvasTex(256, 56, (g, w, h) => {
        g.fillStyle = "#d9dde3";
        g.font = `800 34px ${SILK}`;
        g.textAlign = "center";
        g.fillText("INPUT", w / 2, h * 0.75);
      }), transparent: true,
    }));
    meterLabel.rotation.x = -Math.PI / 2;
    meterLabel.position.set(0.035, 0.0325, 0);
    psu.add(meterLabel);
    for (let i = 0; i < 10; i++) {
      const color = i < 6 ? 0x3dff6a : i < 8 ? 0xffd23a : 0xff3b2f;
      const seg = makeLed(color, 0.0026);
      seg.position.set(0.075 + i * 0.016, 0.0325, 0);
      psu.add(seg);
      meterLeds.push(seg.userData.mat);
    }
  }
  board.add(psu);
  shadow(psu);
  const psuOut = (lx) => {
    const sock = new THREE.Mesh(new THREE.CylinderGeometry(0.0045, 0.0045, 0.004, 16), M.blackPlastic);
    sock.rotation.x = Math.PI / 2;
    sock.position.set(lx, 0.016, 0.027);
    sock.userData.noCollide = true;
    psu.add(sock);
    return makeAnchor(psu, new THREE.Vector3(lx, 0.016, 0.03), new THREE.Vector3(0, 0, 1));
  };

  // ---------- Desk: mixer, monitor, speakers ----------

  const desk = new THREE.Group();
  desk.position.set(1.85, 0, -1.35);
  desk.rotation.y = -0.5;
  scene.add(desk);
  const deskTop = new THREE.Mesh(new RoundedBoxGeometry(1.3, 0.045, 0.66, 3, 0.01), new THREE.MeshStandardMaterial({ color: 0x2b1b12, roughness: 0.45 }));
  deskTop.position.y = 0.74;
  desk.add(deskTop);
  // Mode coloured LED strip under the front edge of the desk top.
  const deskLed = new THREE.Mesh(new THREE.BoxGeometry(1.22, 0.008, 0.008), ledMat);
  deskLed.position.set(0, 0.705, 0.3);
  desk.add(deskLed);
  for (const sx of [-0.6, 0.6]) {
    for (const sz of [-0.28, 0.28]) {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.72, 0.04), M.darkMetal);
      leg.position.set(sx, 0.36, sz);
      desk.add(leg);
    }
  }
  const mixer = new THREE.Group();
  mixer.position.set(0, 0.7625, 0.07);
  mixer.rotation.x = 0.14;
  desk.add(mixer);
  const mixW = 0.52;
  const mixD = 0.3;
  const chXs = P.MIX_CHANNELS.map((_, i) => -0.19 + i * 0.076);
  const mixerBody = new THREE.Mesh(new RoundedBoxGeometry(mixW, 0.045, mixD, 3, 0.01), new THREE.MeshStandardMaterial({ color: 0x2f3338, metalness: 0.7, roughness: 0.35 }));
  mixerBody.position.y = 0.0225;
  const mixPanel = new THREE.Mesh(new THREE.PlaneGeometry(mixW * 0.96, mixD * 0.94), new THREE.MeshStandardMaterial({
    map: canvasTex(1024, Math.round((1024 * mixD) / mixW), (g, w, h) => {
      g.fillStyle = "#24282d";
      g.fillRect(0, 0, w, h);
      for (let x = 0; x < w; x += 2) {
        g.fillStyle = `rgba(255,255,255,${Math.random() * 0.05})`;
        g.fillRect(x, 0, 1, h);
      }
      g.fillStyle = "#e6e9ec";
      g.textAlign = "center";
      g.font = `800 34px ${SILK}`;
      const toX = (lx) => (lx / (mixW * 0.96) + 0.5) * w;
      const toY = (lz) => (lz / (mixD * 0.94) + 0.5) * h;
      P.MIX_CHANNELS.forEach((c, i) => {
        g.fillText(MIX_SHORT[c.key], toX(chXs[i]), toY(0.118));
        for (let k = 0; k <= 10; k++) {
          const zz = 0.08 - (k / 10) * 0.16;
          g.fillRect(toX(chXs[i]) + 22, toY(zz) - 1, k % 5 ? 10 : 18, 2);
        }
      });
      g.font = `800 26px ${SILK}`;
      g.fillText("ENYA GO SONIC  OUTPUT MIXER", w / 2, toY(-0.125));
    }), roughness: 0.4, metalness: 0.5,
  }));
  mixPanel.rotation.x = -Math.PI / 2;
  mixPanel.position.y = 0.0452;
  mixer.add(mixerBody, mixPanel);
  P.MIX_CHANNELS.forEach((c, i) => {
    const slot = new THREE.Mesh(new THREE.BoxGeometry(0.004, 0.001, 0.17), M.blackPlastic);
    slot.position.set(chXs[i], 0.0455, 0);
    const cap = new THREE.Mesh(new RoundedBoxGeometry(0.026, 0.016, 0.018, 2, 0.003), M.blackPlastic);
    const line = new THREE.Mesh(new THREE.BoxGeometry(0.026, 0.0005, 0.002), M.white);
    line.position.y = 0.0082;
    cap.add(line);
    cap.position.set(chXs[i], 0.053, 0);
    mixer.add(slot, cap);
    sliders.push({ cap, mod: "mix", key: c.key, z0: 0, travel: 0.16 });
    mark(cap, { type: "slider", mod: "mix", key: c.key });
  });
  shadow(mixer);
  mark(mixer, { type: "select", mod: "mix" });
  anchors.mix = { obj: mixer, radius: 0.32 };

  // Monitor screen showing the session.
  const screenTex = canvasTex(1024, 600, () => {});
  const monitor = new THREE.Group();
  const monBody = new THREE.Mesh(new RoundedBoxGeometry(0.62, 0.38, 0.03, 3, 0.008), M.blackPlastic);
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.59, 0.345), new THREE.MeshBasicMaterial({ map: screenTex, toneMapped: false }));
  screen.position.z = 0.0155;
  const neck = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.16, 0.02), M.darkMetal);
  neck.position.set(0, -0.25, -0.02);
  const foot = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.012, 0.15), M.darkMetal);
  foot.position.set(0, -0.325, 0);
  monitor.add(monBody, screen, neck, foot);
  monitor.position.set(0, 0.7625 + 0.331, -0.2);
  desk.add(monitor);
  shadow(monitor);
  const screenGlow = new THREE.PointLight(0x7dffb6, 0.35, 1.2, 2);
  screenGlow.position.set(0, 1.1, 0.05);
  desk.add(screenGlow);

  const drawScreen = () => screenTex.userData.redraw((g, w, h) => {
    const gr = g.createLinearGradient(0, 0, 0, h);
    gr.addColorStop(0, "#0b1712");
    gr.addColorStop(1, "#050a07");
    g.fillStyle = gr;
    g.fillRect(0, 0, w, h);
    g.fillStyle = "#7dffb6";
    g.font = `700 40px ${MONO}`;
    g.fillText("ENYA GO SONIC  TONE LAB", 40, 70);
    g.font = `500 26px ${MONO}`;
    g.fillStyle = link.connected ? "#7dffb6" : "#ff8a7a";
    g.fillText(link.connected ? `ONLINE  ${link.deviceName}` : "OFFLINE  (press Connect)", 40, 116);
    g.fillStyle = "#b9ffd6";
    const t = state;
    const lines = [
      `MODE     ${P.MODES[t.timbre.bank] ?? "?"}  (preset ${t.timbre.presets[t.timbre.bank] ?? 0})`,
      `AMP      ${P.AMP_TYPES[t.amp.type]}  ${t.amp.on ? "ON" : "STANDBY"}  G${t.amp.gain} B${t.amp.bass} M${t.amp.middle} T${t.amp.treble}`,
      `EQ       ${t.eq.on ? "ON " : "OFF"} ${t.eq.bandsDb.map((v) => (v > 0 ? "+" : "") + v).join(" ")}`,
      `MOD      ${t.mod.on ? "ON " : "OFF"} ${P.MOD_TYPES[t.mod.type]}  R${t.mod.rate} D${t.mod.depth}`,
      `DELAY    ${t.delay.on ? "ON " : "OFF"} ${t.delay.time}ms  L${t.delay.level} F${t.delay.feedback}`,
      `REVERB   ${t.reverb.on ? "ON " : "OFF"} L${t.reverb.level} D${t.reverb.decay}`,
      `BATTERY  ${link.battery == null ? "--" : link.battery + "%"}`,
    ];
    lines.forEach((l, i) => g.fillText(l, 40, 180 + i * 40));
    const s = ai.session;
    if (s) {
      g.fillStyle = "#ffd479";
      g.fillText(`AI: ${s.alts.map((a, i) => `${String.fromCharCode(65 + i)} ${a.name}`).join("  |  ")}`.slice(0, 64), 40, 480);
      if (s.trying != null) g.fillText(`PLAYING ${String.fromCharCode(65 + s.trying)}`, 40, 520);
    }
    g.fillStyle = "rgba(0,0,0,.18)";
    for (let y = 0; y < h; y += 3) g.fillRect(0, y, w, 1);
  });
  updaters.push(drawScreen);

  // Studio monitors.
  const spkTex = TEX.speaker();
  for (const sx of [-0.52, 0.52]) {
    const spk = new THREE.Group();
    const box = new THREE.Mesh(new RoundedBoxGeometry(0.2, 0.32, 0.24, 3, 0.012), new THREE.MeshStandardMaterial({ color: 0x141414, roughness: 0.6 }));
    const face = new THREE.Mesh(new THREE.PlaneGeometry(0.19, 0.31), new THREE.MeshStandardMaterial({ map: spkTex, roughness: 0.5 }));
    face.position.z = 0.1205;
    spk.add(box, face);
    spk.position.set(sx, 0.7625 + 0.16, -0.12);
    spk.rotation.y = -sx * 0.4;
    shadow(spk);
    desk.add(spk);
    // Meshy monitor model (base on the desk), replacing the stand-in box once loaded.
    const slot = new THREE.Group();
    slot.position.set(sx, 0.7625, -0.12);
    slot.rotation.y = -sx * 0.4;
    desk.add(slot);
    useModel(slot, "assets/meshy/monitor.glb", { height: 0.32, shadow }).then((m) => {
      if (m) spk.removeFromParent();
    });
  }
  anchors.desk = { view: { pos: [1.15, 1.35, -0.35], target: [1.9, 0.85, -1.4] } };

  // ---------- Guitar on a stand ----------
  // The NOVA Go Sonic is built from Enya's own product render (assets/*.png): the alpha mask is
  // traced into an outline, extruded into a thin neck layer and a thicker body layer, and the
  // render is mapped on the front face.

  const GUITAR_SKINS = {
    black: { url: "assets/sonic_black.png", side: 0x151515 },
    shin: { url: "assets/sonic_shin.png", side: 0x7a2c66 },
  };
  const GUITAR_HEIGHT = 0.99; // meters, headstock tip to strap button
  const guitar = new THREE.Group();
  guitar.position.set(-1.45, 0.1, -1.2);
  guitar.rotation.set(-0.12, 0.55, 0);
  scene.add(guitar);
  // Output jack on the lower treble side rim: a chrome washer and nut around a dark socket.
  // Its pose and the plug anchor are set once the outline is known (buildGuitar).
  const guitarJack = makeAnchor(guitar, new THREE.Vector3(0.15, 0.12, -0.013), new THREE.Vector3(1, 0, 0));
  const jackCup = new THREE.Group();
  {
    const chrome = new THREE.MeshStandardMaterial({ color: 0xd4d7db, metalness: 1, roughness: 0.2 });
    const dark = new THREE.MeshStandardMaterial({ color: 0x050505, roughness: 0.9 });
    // Unit discs scaled into ellipses, facing the group's +Z (out of the rim).
    const oval = (rx, ry, thick, mat, z) => {
      const m = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, thick, 40), mat);
      m.rotation.x = Math.PI / 2;
      m.scale.set(rx, 1, ry);
      m.position.z = z;
      return m;
    };
    jackCup.add(oval(0.0105, 0.0105, 0.0012, chrome, 0.0006), oval(0.0068, 0.0068, 0.0024, chrome, 0.0012), oval(0.0046, 0.0046, 0.0004, dark, 0.0025));
  }
  guitar.add(jackCup);

  const loadImage = (url) => new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`cannot load ${url}`));
    img.src = url;
  });

  // Binary alpha mask, closed by `grow` pixels so thin tuner posts stay attached.
  function alphaMask(img, grow = 2) {
    const c = document.createElement("canvas");
    c.width = img.width;
    c.height = img.height;
    const g = c.getContext("2d", { willReadFrequently: true });
    g.drawImage(img, 0, 0);
    const { data } = g.getImageData(0, 0, c.width, c.height);
    const w = c.width;
    const h = c.height;
    let m = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) m[i] = data[i * 4 + 3] > 110 ? 1 : 0;
    for (let k = 0; k < grow; k++) {
      const n = new Uint8Array(m);
      for (let y = 1; y < h - 1; y++) {
        for (let x = 1; x < w - 1; x++) {
          const i = y * w + x;
          if (!m[i] && (m[i - 1] || m[i + 1] || m[i - w] || m[i + w])) n[i] = 1;
        }
      }
      m = n;
    }
    return { m, w, h };
  }

  // Moore neighbour tracing of the outer contour of the first blob (scan order).
  function traceContour(m, w, h) {
    let start = -1;
    for (let i = 0; i < w * h; i++) if (m[i]) { start = i; break; }
    if (start < 0) return [];
    const dirs = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
    const at = (x, y) => x >= 0 && y >= 0 && x < w && y < h && m[y * w + x] === 1;
    const sx = start % w;
    const sy = (start / w) | 0;
    const pts = [[sx, sy]];
    let x = sx;
    let y = sy;
    let d = 4; // came from the west
    for (let iter = 0; iter < w * h * 4; iter++) {
      let moved = false;
      for (let k = 1; k <= 8; k++) {
        const nd = (d + k) % 8;
        const nx = x + dirs[nd][0];
        const ny = y + dirs[nd][1];
        if (at(nx, ny)) {
          x = nx;
          y = ny;
          d = nd % 2 === 0 ? (nd + 6) % 8 : (nd + 5) % 8;
          moved = true;
          break;
        }
      }
      if (!moved || (x === sx && y === sy)) break;
      pts.push([x, y]);
    }
    return pts;
  }

  // Ramer-Douglas-Peucker simplification.
  function simplify(pts, eps) {
    if (pts.length < 3) return pts;
    const [ax, ay] = pts[0];
    const [bx, by] = pts[pts.length - 1];
    const len = Math.hypot(bx - ax, by - ay) || 1;
    let maxD = 0;
    let idx = 0;
    for (let i = 1; i < pts.length - 1; i++) {
      const dd = Math.abs((by - ay) * pts[i][0] - (bx - ax) * pts[i][1] + bx * ay - by * ax) / len;
      if (dd > maxD) { maxD = dd; idx = i; }
    }
    if (maxD <= eps) return [pts[0], pts[pts.length - 1]];
    return [...simplify(pts.slice(0, idx + 1), eps).slice(0, -1), ...simplify(pts.slice(idx), eps)];
  }

  // Outline in image pixels -> THREE.Shape (x centred, y up).
  function toShape(pts, w, h) {
    const half = Math.floor(pts.length / 2);
    const s = [...simplify(pts.slice(0, half + 1), 0.7).slice(0, -1), ...simplify(pts.slice(half), 0.7)];
    return new THREE.Shape(s.map(([x, y]) => new THREE.Vector2(x - w / 2, h - y)));
  }

  let guitarMeshes = [];
  // Ring centre and radius as fractions of the guitar photo (measured on sonic_black.png: 267,709 r 10 of 372x930).
  const RING = { x: 267 / 372, y: 709 / 930, r: 10 / 930 };
  let modeRing = null;
  let ringBank = -1;
  const ringColor = new THREE.Color();
  function paintModeRing() {
    if (!modeRing) return;
    ringBank = state.timbre.bank;
    ringColor.set(P.MODE_COLORS[ringBank] ?? "#ffffff").multiplyScalar(1.5);
    modeRing.material.color.copy(ringColor);
  }
  updaters.push(() => { if (modeRing && ringBank !== state.timbre.bank) paintModeRing(); });

  async function buildGuitar(skinName) {
    const skin = GUITAR_SKINS[skinName] || GUITAR_SKINS.black;
    const img = await loadImage(skin.url);
    const { m, w, h } = alphaMask(img);
    // Body starts at the first row (below the top third) that is much wider than the neck.
    let bodyRow = h;
    for (let y = Math.floor(h * 0.3); y < h; y++) {
      let l = -1;
      let r = -1;
      for (let x = 0; x < w; x++) if (m[y * w + x]) { if (l < 0) l = x; r = x; }
      if (r - l > w * 0.4) { bodyRow = y; break; }
    }
    const bodyMask = new Uint8Array(m);
    bodyMask.fill(0, 0, bodyRow * w);

    const k = GUITAR_HEIGHT / h; // meters per pixel
    const tex = new THREE.Texture(img);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    tex.repeat.set(1 / w, 1 / h);
    tex.offset.set(0.5, 0);
    tex.needsUpdate = true;
    const front = new THREE.MeshPhysicalMaterial({ map: tex, alphaTest: 0.5, roughness: 0.42, metalness: 0.05, clearcoat: 0.7, clearcoatRoughness: 0.18 });
    const side = new THREE.MeshPhysicalMaterial({ color: skin.side, roughness: 0.45, clearcoat: 0.6, clearcoatRoughness: 0.2 });
    const back = new THREE.MeshPhysicalMaterial({ color: 0x0f0f10, roughness: 0.5, clearcoat: 0.5 });

    const extrude = (shape, depthM) => new THREE.ExtrudeGeometry(shape, { depth: depthM / k, bevelEnabled: false, curveSegments: 1 });
    const neckDepth = 0.022;
    const bodyDepth = 0.046;
    const neck = new THREE.Mesh(extrude(toShape(traceContour(m, w, h), w, h), neckDepth), [front, side]);
    neck.scale.setScalar(k);
    neck.position.z = -0.002;
    const body = new THREE.Mesh(extrude(toShape(traceContour(bodyMask, w, h), w, h), bodyDepth), [back, side]);
    body.scale.setScalar(k);
    body.position.z = -bodyDepth;

    for (const old of guitarMeshes) {
      guitar.remove(old);
      old.geometry.dispose();
    }
    guitarMeshes = [neck, body];
    guitar.add(neck, body);
    shadow(guitar);
    // Strap buttons and output jack from the outline: bottom centre, top of the bass side upper bout, treble rim.
    const rowSpan = (y) => {
      let l = -1;
      let r = -1;
      for (let x = 0; x < w; x++) if (m[y * w + x]) { if (l < 0) l = x; r = x; }
      return [l, r];
    };
    let bottom = h - 1;
    while (bottom > 0 && rowSpan(bottom)[0] < 0) bottom--;
    const [bl, br] = rowSpan(bottom);
    const L = (px, py) => new THREE.Vector3((px - w / 2) * k, (h - py) * k, -0.013);
    guitar.userData.endpinLocal = L((bl + br) / 2, bottom);
    // Upper strap button: the first row below the neck where the bass side upper bout appears,
    // i.e. the top of the bout where it meets the neck heel (Les Paul style).
    const neckLeft = rowSpan(Math.round(h * 0.5))[0];
    for (let y = Math.round(h * 0.3); y < h; y++) {
      let a = -1;
      let b = -1;
      for (let x = 0; x < neckLeft - 18; x++) if (m[y * w + x]) { if (a < 0) a = x; b = x; }
      if (a >= 0) {
        guitar.userData.hornLocal = L((a + b) / 2, y + 2);
        break;
      }
    }
    // Output jack on the lower treble rim. The socket faces the rim's real normal there (the rim curves),
    // and a low profile right angle plug turns the cable along the rim tangent, towards the endpin,
    // so plug and cable follow the body line instead of sticking out.
    const jy = Math.round(h - 0.13 / k);
    const dy = Math.max(2, Math.round(0.015 / k));
    const rimDown = L(rowSpan(jy + dy)[1], jy + dy).sub(L(rowSpan(jy - dy)[1], jy - dy)).setZ(0).normalize();
    const rimOut = new THREE.Vector3(-rimDown.y, rimDown.x, 0); // right-hand normal: out of the treble side
    const socket = L(rowSpan(jy)[1], jy).addScaledVector(rimOut, 0.0005);
    // Basis: +Z out of the rim, +Y back up the rim, so the plug's -Y (cable side) runs down the body.
    const basis = new THREE.Matrix4().makeBasis(new THREE.Vector3().crossVectors(rimDown.clone().negate(), rimOut), rimDown.clone().negate(), rimOut);
    jackCup.position.copy(socket);
    jackCup.quaternion.setFromRotationMatrix(basis);
    guitarJack.position.copy(socket).addScaledVector(rimOut, 0.002);
    guitarJack.quaternion.setFromRotationMatrix(basis);
    // Mode LED ring around the control knob (lower treble side), lit in the active mode's colour.
    if (!modeRing) {
      modeRing = new THREE.Mesh(new THREE.TorusGeometry(1.02, 0.2, 10, 48), new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }));
      modeRing.name = "modeRing";
      guitar.add(modeRing);
    }
    const ringC = L(w * RING.x, h * RING.y);
    modeRing.position.set(ringC.x, ringC.y, neck.position.z + neckDepth + 0.0004);
    modeRing.scale.setScalar(RING.r * h * k);
    paintModeRing();
    mark(guitar, { type: "guitar" });
    if (guitarist) buildCables();
  }
  let guitarSkin = localStorage.getItem("enyahack.guitarSkin") || "black";
  buildGuitar(guitarSkin).catch((err) => console.warn(err)).finally(() => { boot.guitar = true; });
  anchors.guitar = { view: { pos: [0.15, 1.35, 0.15], target: [-0.15, 1.0, -1.42] } };

  const worldOf = (obj, offset = new THREE.Vector3()) => obj.localToWorld(offset.clone());

  // ---------- Microphone on the active amp ----------

  amps[0].speaker = new THREE.Vector3(0.08, 0.36, 0.1355);
  amps[1].speaker = new THREE.Vector3(-0.17, 0.56, 0.1805);
  const mic = new THREE.Group();
  {
    const dark = new THREE.MeshStandardMaterial({ color: 0x24262a, metalness: 0.6, roughness: 0.45 });
    const grilleMat = new THREE.MeshStandardMaterial({ color: 0x9a9da2, metalness: 1, roughness: 0.55 });
    const along = (r1, r2, len, mat, z0) => {
      const c = new THREE.Mesh(new THREE.CylinderGeometry(r1, r2, len, 24), mat);
      c.rotation.x = Math.PI / 2;
      c.position.z = z0 + len / 2;
      return c;
    };
    // SM57 style: grille at the speaker, body tapering back to the XLR tail.
    const head = new THREE.Group();
    head.add(along(0.0125, 0.0115, 0.032, grilleMat, 0.0), along(0.0105, 0.0125, 0.02, dark, 0.032), along(0.0095, 0.0105, 0.1, dark, 0.052));
    const stand = new THREE.Group();
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.115, 0.014, 40), M.darkMetal);
    base.position.y = 0.007;
    stand.add(base);
    mic.userData = { head, stand, dark };
    mic.add(head, stand);
  }
  scene.add(mic);
  shadow(mic);
  const micTail = makeAnchor(mic.userData.head, new THREE.Vector3(0, 0, 0.152), new THREE.Vector3(0, 0, 1));
  function placeMic(amp) {
    const sp = amp.speaker;
    mic.position.copy(amp.group.localToWorld(new THREE.Vector3(sp.x, 0, sp.z + 0.025)));
    mic.rotation.y = amp.group.rotation.y;
    const { head, stand, dark } = mic.userData;
    head.position.set(0, sp.y, 0);
    head.rotation.x = -0.12; // aimed slightly down at the cone
    // Stand: pole behind the mic, short boom to the clip.
    for (const c of [...stand.children.slice(1)]) {
      stand.remove(c);
      c.geometry.dispose();
    }
    const poleH = sp.y + 0.07;
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.007, 0.008, poleH, 14), M.chrome);
    pole.position.set(0, poleH / 2, 0.24);
    // Boom from the top of the pole down to the clip that holds the mic body.
    const b0 = new THREE.Vector3(0, poleH, 0.24);
    const b1 = new THREE.Vector3(0, sp.y + 0.03, 0.1);
    const boom = new THREE.Mesh(new THREE.CylinderGeometry(0.005, 0.005, b0.distanceTo(b1), 12), M.chrome);
    boom.position.copy(b0).lerp(b1, 0.5);
    boom.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b1.clone().sub(b0).normalize());
    const clip = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.022, 0.026), dark);
    clip.position.set(0, sp.y + 0.015, 0.105);
    stand.add(pole, boom, clip);
    shadow(stand);
  }

  // ---------- Cables (simulated) ----------

  const cables = new CableWorld(scene, { floorY: 0.005 });
  const cableMat = (color, roughness) => new THREE.MeshStandardMaterial({ color, roughness, metalness: 0.05 });
  const CM = {
    guitar: cableMat(0x121214, 0.62),
    amp: cableMat(0x0d0d0f, 0.55),
    patch: cableMat(0x1b1c1f, 0.5),
    dc: cableMat(0x0a0a0a, 0.45),
    xlr: cableMat(0x18191b, 0.7),
  };
  const pedalAnchor = (mod, name) => board.children.find((c) => c.userData.interact?.mod === mod)?.getObjectByName(name);
  const mixerIn = makeAnchor(mixer, new THREE.Vector3(-mixW / 2 + 0.06, 0.012, -mixD / 2 - 0.004), new THREE.Vector3(0, 0, -1));
  const ampAnchors = amps.map((a) => {
    const an = makeAnchor(a.jack.parent, a.jack.position.clone().add(new THREE.Vector3(0, 0, 0.004)), new THREE.Vector3(0, 0, 1));
    return an;
  });
  const plugs = [];
  const clearPlugs = (list) => {
    for (const p of list) p.group.removeFromParent();
    list.length = 0;
  };
  function connect(a, kindA, b, kindB, { slack = 1.3, extra = 0.2, length: fixedLength, material, radius = 0.0034, stiffness = 0.5, list = plugs, segment = 0.025 }) {
    const pa = plug(a, kindA);
    const pb = plug(b, kindB);
    list.push(pa, pb);
    const wa = a.localToWorld(pa.exit.point.clone());
    const wb = b.localToWorld(pb.exit.point.clone());
    const length = fixedLength ?? wa.distanceTo(wb) * slack + extra;
    return cables.add({ from: pa, to: pb, length, radius, material, stiffness, segment });
  }

  let staticBuilt = false;
  let guitarRope = null;
  let ampRopes = [];
  const ampPlugs = [];
  const guitarPlugs = [];
  function setColliders() {
    cables.colliders = [
      ...pedalBodies.map((b) => boxCollider(b)),
      boxCollider(boardMesh),
      boxCollider(frame),
      ...amps.map((a) => boxCollider(a.group, 0.004)),
      boxCollider(deskTop),
      boxCollider(mic.userData.stand.children[0]),
      ...(guitarist ? guitarist.capsules.map((c) => capsuleCollider((o) => o.copy(c.a()), (o) => o.copy(c.b()), c.r)) : []),
    ];
  }

  function buildCables() {
    scene.updateMatrixWorld(true);
    const amp = amps.find((a) => a.type === state.amp.type);
    placeMic(amp);
    scene.updateMatrixWorld(true);
    setColliders();
    if (!staticBuilt) {
      staticBuilt = true;
      // Patch cables between neighbours, right to left: gate -> eq -> mod -> delay -> reverb.
      const chain = ["gate", "eq", "mod", "delay", "reverb"];
      for (let i = 0; i < chain.length - 1; i++) {
        connect(pedalAnchor(chain[i], "out"), "pancake", pedalAnchor(chain[i + 1], "in"), "pancake", { slack: 1.05, extra: 0.035, material: CM.patch, radius: 0.0028, stiffness: 0.75, segment: 0.012 });
      }
      // Daisy of DC leads from the power strip to every pedal.
      for (const mod of chain) {
        const dc = pedalAnchor(mod, "dc");
        const lx = psu.worldToLocal(dc.getWorldPosition(new THREE.Vector3())).x;
        connect(psuOut(lx), "dc", dc, "dc", { slack: 1.06, extra: 0.02, material: CM.dc, radius: 0.0018, stiffness: 0.7, segment: 0.012 });
      }
      connect(psuOut(0.255), "dc", pedalAnchor("timbre", "dc"), "dc", { slack: 1.25, extra: 0.08, material: CM.dc, radius: 0.0018, stiffness: 0.6, segment: 0.015 });
    }
    // Like in a tidy studio, the long cables leave the side jacks, lie flat on the board, drape over its
    // rounded edge and the frame, and run on the floor in straight lines with square turns. The part
    // from the jack to the front corner follows a designed curve node by node, so it can never cut
    // through the board or the frame; the rest is simulated freely.
    const FLOOR = 0.0095; // cable floor height (floorY + radius)
    const edgeCurve = (side, jackExit) => {
      const j = board.worldToLocal(jackExit.clone());
      const sx = (x) => side * x;
      const hw = BOARD_W / 2; // board top ends at hw (rounded 1 cm), frame at hw + 0.02 (top at 0.032)
      const top = boardTop + 0.0036 + 0.002;
      // Straight plug: the cable carries on sideways, sags gently onto the board, then bends forward.
      const z1 = j.z + 0.02;
      const pts = [
        j,
        new THREE.Vector3(j.x + sx(0.02), j.y - 0.006, j.z),
        new THREE.Vector3(j.x + sx(0.045), top + 0.002, j.z + 0.004),
        new THREE.Vector3(sx(hw - 0.03), top, z1 + 0.02),
        new THREE.Vector3(sx(hw - 0.012), top, z1 + 0.04),
        new THREE.Vector3(sx(hw + 0.004), boardTop - 0.001, z1 + 0.05),
        new THREE.Vector3(sx(hw + 0.026), 0.032 + 0.0036 + 0.004, z1 + 0.055),
        new THREE.Vector3(sx(hw + 0.038), 0.018, z1 + 0.06),
        new THREE.Vector3(sx(hw + 0.046), FLOOR, z1 + 0.08),
        new THREE.Vector3(sx(hw + 0.05), FLOOR, z1 + 0.14),
        new THREE.Vector3(sx(hw + 0.05), FLOOR, BOARD_D / 2 + 0.06),
      ];
      return new THREE.CatmullRomCurve3(pts.map((v) => board.localToWorld(v)), false, "centripetal");
    };
    // Pins rope nodes along the curve, from the pedal end; returns the number of pinned nodes.
    const pinCurve = (rope, curve, fromEnd) => {
      const len = curve.getLength();
      let count = 0;
      for (let k = 2; k < rope.n - 6; k++) {
        const d = (k - 1) * rope.seg;
        if (d > len) break;
        rope.rests.set(fromEnd ? rope.n - 1 - k : k, curve.getPointAt(d / len));
        count = k;
      }
      return count;
    };
    // Square floor run from the front corner to a far point: along the side, then across.
    const floorTail = (side, farWorld) => {
      const far = board.worldToLocal(farWorld.clone());
      const fx = side * (BOARD_W / 2 + 0.05);
      return [new THREE.Vector3(fx, FLOOR, far.z), new THREE.Vector3(far.x, FLOOR, far.z)].map((v) => board.localToWorld(v));
    };
    const pinTail = (rope, startK, from, tail, fromEnd) => {
      let k = startK;
      let prev = from;
      const out = [];
      for (const v of tail) {
        k += Math.round((prev.distanceTo(v) * 1.04) / rope.seg);
        prev = v;
        if (k > rope.n - 6) break;
        rope.rests.set(fromEnd ? rope.n - 1 - k : k, v);
        out.push(v);
      }
      return out;
    };
    // Where a straight plug lets the cable out (same numbers as rope.js plug("straight")).
    const exitOf = (anchor) => anchor.localToWorld(new THREE.Vector3(0, 0, 0.077));
    const ampEnd = ampAnchors[amps.indexOf(amp)].getWorldPosition(new THREE.Vector3());
    // Floor point a little in front of the amp, below its input jack.
    const ampFloor = ampEnd.clone().add(ampAnchors[amps.indexOf(amp)].getWorldDirection(new THREE.Vector3()).setY(0).normalize().multiplyScalar(0.2));
    ampFloor.y = 0;
    const ampJack = pedalAnchor("reverb", "out");
    const ampCurve = edgeCurve(-1, exitOf(ampJack));
    const ampTail = floorTail(-1, ampFloor);
    const ampLen = ampCurve.getLength() + ampCurve.getPoint(1).distanceTo(ampTail[0]) * 1.04 + ampTail[0].distanceTo(ampTail[1]) * 1.04 + ampTail[1].distanceTo(ampEnd) + 0.3;
    // Rebuilt when the amp changes: drop the previous amp and mic cables first.
    for (const r of ampRopes) cables.remove(r);
    clearPlugs(ampPlugs);
    // Mic cable: from the mic down the stand pole, along the floor in square runs (first along the
    // wall, then towards the desk), up the back of the desk and over to the mixer's input. The whole
    // route is laid out in advance, so it never cuts through the stand, the floor or the desk.
    const xlrCurve = (() => {
      const r = 0.0034;
      const sp = amp.speaker;
      const m = (x, y, z) => mic.localToWorld(new THREE.Vector3(x, y, z));
      const d = (x, y, z) => desk.localToWorld(new THREE.Vector3(x, y, z));
      const mixL = desk.worldToLocal(mixerIn.getWorldPosition(new THREE.Vector3()));
      const mx = mixL.x;
      const micPts = [
        micTail.localToWorld(new THREE.Vector3(0, 0, 0.075)), // out of the XLR plug
        m(0.0, sp.y - 0.03, 0.245),
        m(0.014, sp.y - 0.09, 0.24),
        m(0.014, 0.25, 0.24),
        m(0.016, 0.06, 0.245),
        m(0.03, FLOOR + 0.004, 0.29),
      ];
      const deskPts = [
        d(mx, FLOOR, -0.42),
        d(mx, FLOOR + 0.01, -0.37),
        d(mx, 0.3, -0.352),
        d(mx, 0.70, -0.346),
        d(mx, 0.7625 + r + 0.002, -0.33),
        d(mx, 0.7625 + r, -0.29),
        mixerIn.localToWorld(new THREE.Vector3(0, 0, 0.075)), // into the mixer's XLR plug
      ];
      const a = micPts[micPts.length - 1];
      const b = deskPts[0];
      const floorPts = [new THREE.Vector3(b.x, FLOOR, a.z)]; // square corner: along the wall, then to the desk
      return new THREE.CatmullRomCurve3([...micPts, ...floorPts, ...deskPts], false, "centripetal");
    })();
    ampRopes = [
      connect(ampJack, "straight", ampAnchors[amps.indexOf(amp)], "straight", { length: ampLen, material: CM.amp, radius: 0.0036, list: ampPlugs, stiffness: 0.55 }),
      connect(micTail, "xlr", mixerIn, "xlr", { length: xlrCurve.getLength() + 0.05, material: CM.xlr, radius: 0.0034, list: ampPlugs, stiffness: 0.5 }),
    ];
    pinCurve(ampRopes[1], xlrCurve, false);
    pinTail(ampRopes[0], pinCurve(ampRopes[0], ampCurve, false), ampCurve.getPoint(1), ampTail, false);
    // Guitar to the board input, once the player wears the guitar.
    if (guitarist && guitarMeshes.length) {
      if (guitarRope) cables.remove(guitarRope);
      clearPlugs(guitarPlugs);
      // Right angle plug at the rim jack: the cable runs down along the body line (see buildGuitar).
      // Guitar side: the floor run ends under the guitar's jack (on the stand or worn) and rises from
      // there. The far end moves with the guitar, so its two floor points follow it every frame.
      const underJack = () => {
        const v = guitarJack.getWorldPosition(new THREE.Vector3());
        v.y = 0;
        return v;
      };
      const inJack = pedalAnchor("gate", "in");
      const guitarCurve = edgeCurve(1, exitOf(inJack));
      const corner = guitarCurve.getPoint(1);
      const gTail = floorTail(1, underJack());
      // Enough cable for the farthest place the guitar goes (the stand) plus a loop on the floor.
      const guitarLen = guitarCurve.getLength() + corner.distanceTo(gTail[0]) + gTail[0].distanceTo(gTail[1]) + gTail[1].distanceTo(guitarJack.getWorldPosition(new THREE.Vector3())) + 1.0;
      guitarRope = connect(guitarJack, "angled", inJack, "straight", { length: guitarLen, material: CM.guitar, radius: 0.0036, list: guitarPlugs, stiffness: 0.4 });
      const kCurve = pinCurve(guitarRope, guitarCurve, true);
      const [turn, end] = pinTail(guitarRope, kCurve, corner, gTail, true); // updated in place
      const iCorner = guitarRope.n - 1 - kCurve;
      const _loop = new THREE.Vector3();
      const cornerL = board.worldToLocal(corner.clone());
      // The floor run takes up all the spare cable: from the board corner it goes straight along the
      // side, then square across to a point beside where the cable comes down (the strap loop when
      // the guitar is worn, else the jack). Its length is solved every frame so that exactly the
      // remaining cable hangs from there, and the pins are re-indexed to match, so no spare length
      // is left to coil round the player's legs.
      guitarRope.follow = () => {
        if (!turn || !end) return;
        const rope = guitarRope;
        const worn = rope.via?.get(_loop);
        if (!worn) guitarJack.getWorldPosition(_loop);
        const L = board.worldToLocal(_loop.clone());
        const seg = rope.seg;
        const top = worn ? rope.via.at : 0;
        const M = iCorner - top; // nodes between the hanging point and the board corner
        const fx = BOARD_W / 2 + 0.05;
        const xe = L.x + 0.1; // beside the leg, on the board's side of the player
        const h = Math.max(0, L.y - FLOOR);
        let zt = Math.max(cornerL.z, L.z + 0.1);
        for (let it = 0; it < 5; it++) {
          const hang = Math.hypot(xe - L.x, zt - L.z, h) * 1.12 + 0.06;
          const floor = M * seg * 0.96 - hang;
          zt = cornerL.z + Math.max(0, floor - Math.abs(fx - xe));
        }
        const nt = board.localToWorld(new THREE.Vector3(fx, FLOOR, zt));
        const ne = board.localToWorld(new THREE.Vector3(xe, FLOOR, zt));
        if (nt.distanceToSquared(turn) < 1e-6 && ne.distanceToSquared(end) < 1e-6) return; // nothing moved
        turn.copy(nt);
        end.copy(ne);
        rope.restsVersion++; // wakes the cable if it was asleep
        // Re-index: nodes along the floor match the floor distances.
        const iTurn = iCorner - Math.max(1, Math.round((zt - cornerL.z) / seg));
        const iEnd = Math.max(top + 4, iTurn - Math.max(1, Math.round(Math.abs(fx - xe) / seg)));
        for (const [i, v] of rope.rests) if (v === turn || v === end) rope.rests.delete(i);
        if (iTurn > iEnd) rope.rests.set(iTurn, turn);
        rope.rests.set(iEnd, end);
      };
      // Like on stage, the cable is looped through the strap at the bottom button while the guitar is worn,
      // so a tug pulls on the strap instead of the jack. The loop node sits one plug-to-button length
      // (plus a little slack) along the cable.
      const exitLocal = guitar.worldToLocal(guitarJack.localToWorld(guitarPlugs[0].exit.point.clone()));
      const toButton = exitLocal.distanceTo(guitar.userData.endpinLocal || new THREE.Vector3()) + 0.03;
      guitarRope.via = {
        at: Math.min(guitarRope.n - 4, 2 + Math.round((toButton * 1.25) / guitarRope.seg)),
        get: (out) => guitarist.strapLoop(out),
      };
    }
  }

  // ---------- Selection ring ----------

  const ring = new THREE.Mesh(new THREE.RingGeometry(0.9, 1, 64), new THREE.MeshBasicMaterial({
    color: 0xffd479, transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
  }));
  ring.rotation.x = -Math.PI / 2;
  ring.visible = false;
  scene.add(ring);
  let selected = "amp";

  function placeRing() {
    let obj;
    let radius;
    if (selected === "amp") {
      obj = amps.find((a) => a.type === state.amp.type).group;
      radius = 0.5;
    } else if (anchors[selected]?.obj) {
      obj = anchors[selected].obj;
      radius = anchors[selected].radius;
    }
    if (!obj) {
      ring.visible = false;
      return;
    }
    const p = worldOf(obj);
    ring.position.set(p.x, selected === "amp" || selected === "mix" ? 0.006 : p.y + 0.001, p.z + (selected === "amp" ? 0.05 : 0));
    if (selected === "mix") ring.position.y = 0.006;
    ring.scale.setScalar(radius);
    ring.visible = true;
  }

  // ---------- State sync ----------

  function syncKnobs() {
    for (const k of knobs) {
      const v = getParam(k.mod, k.key, k.index);
      const { min, max } = limits(k.mod, k.key);
      const frac = (v - min) / (max - min);
      k.spin.rotation.y = -THREE.MathUtils.degToRad(-135 + 270 * frac);
    }
    for (const s of sliders) {
      const v = getParam(s.mod, s.key, s.index);
      const { min, max } = limits(s.mod, s.key);
      const frac = (v - min) / (max - min);
      s.cap.position.z = s.z0 + s.travel / 2 - frac * s.travel;
    }
  }
  let lastAmpType = state.amp.type;
  function syncLights() {
    for (const l of leds) l.mat.emissiveIntensity = l.test() ? 8 : 0;
    for (const a of amps) {
      const active = a.type === state.amp.type;
      const lit = active && state.amp.on;
      a.jewelMat.emissiveIntensity = lit ? 11 : active ? 0.35 : 0;
      a.glow.intensity = lit ? 0.9 : 0;
      a.accent.intensity = active ? 10 : 0;
      for (const m of a.logoMeshes) m.material.emissiveIntensity = lit ? 0.12 : 0;
    }
    if (lastAmpType !== state.amp.type) {
      lastAmpType = state.amp.type;
      buildCables();
    }
  }
  let dirty = true;
  const syncAll = () => {
    dirty = true;
  };
  function flush() {
    if (!dirty) return;
    dirty = false;
    syncKnobs();
    syncLights();
    for (const u of updaters) u();
    placeRing();
  }
  on("change", syncAll);
  on("link", syncAll);
  on("ai", syncAll);
  // Selecting a device flies the camera to it. Re-selecting the same device does not move the camera
  // (only a double click forces it), and focus: false selects without moving (knob drags, start-up).
  on("select", ({ mod, focus }) => {
    const changed = mod !== selected;
    selected = mod;
    placeRing();
    if (focus === true || (changed && focus !== false)) focusOn(mod);
  });

  // ---------- Camera moves ----------

  const VIEWS = {
    overview: { pos: [0.3, 1.45, 2.9], target: [0.0, 1.2, -1.6] },
    drums: { pos: [-0.5, 1.6, 0.8], target: [-2.1, 0.8, -1.5] },
    keys: { pos: [-1.1, 1.45, 0.9], target: [-2.55, 0.85, 0.55] },
    lounge: { pos: [0.3, 1.6, 0.4], target: [2.7, 0.6, 1.2] },
    amps: anchors.amp.view,
    board: { pos: [0.5, 0.82, -1.32], target: [0.0, 0.05, -0.82] }, // from the player's side
    desk: anchors.desk.view,
    guitar: anchors.guitar.view,
  };
  let camAnim = null;
  function flyTo(view, dur = 0.9) {
    camAnim = {
      p0: camera.position.clone(), t0: controls.target.clone(),
      p1: new THREE.Vector3(...view.pos), t1: new THREE.Vector3(...view.target),
      start: performance.now(), dur: dur * 1000,
    };
  }
  function focusOn(mod) {
    if (mod === "amp") return flyTo(VIEWS.amps);
    if (mod === "mix") return flyTo(VIEWS.desk);
    const a = anchors[mod];
    if (!a?.obj) return;
    const p = worldOf(a.obj);
    const dist = mod === "timbre" ? 0.42 : 0.3;
    flyTo({ pos: [p.x, p.y + dist, p.z - dist * 0.9], target: [p.x, p.y, p.z + 0.01] }); // from the player's side
  }

  // Pick the guitar up or put it back without a connection (click on it, or the G key).
  function toggleGuitar() {
    if (!guitarist) return;
    guitarist.wear(!guitarist.wearing());
  }
  window.addEventListener("keydown", (e) => {
    if (e.code !== "KeyG" || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.target?.closest?.("input, textarea, select, [contenteditable]")) return;
    toggleGuitar();
  });

  // ---------- Picking and interaction ----------

  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const tip = document.createElement("div");
  tip.className = "scene-tip";
  tip.hidden = true;
  container.append(tip);

  function pick(e) {
    const r = canvas.getBoundingClientRect();
    ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    const hits = raycaster.intersectObjects(pickables, false);
    for (const h of hits) {
      let o = h.object;
      while (o) {
        if (o.userData.interact) return o.userData.interact;
        o = o.parent;
      }
    }
    return null;
  }

  const paramLabel = (mod, key, index) => {
    if (mod === "eq") return key === "pregainDb" ? "Level" : `${P.EQ_BANDS[index]} Hz`;
    if (mod === "mix") return P.MIX_CHANNELS.find((c) => c.key === key).label;
    const p = KNOBS[mod]?.find((k) => k.key === key);
    return p ? labelOf(p) : key;
  };

  function describe(d) {
    switch (d.type) {
      case "knob":
      case "slider": {
        if (d.mod === "amp" && d.ampType !== state.amp.type) return `${P.AMP_TYPES[d.ampType]} (not active) · click to switch to this amp`;
        const v = getParam(d.mod, d.key, d.index);
        return `${DEVICES[d.mod].title} · ${paramLabel(d.mod, d.key, d.index)}: ${fmtParam(d.mod, d.key, v)}   (drag or scroll)`;
      }
      case "toggle": return `${DEVICES[d.mod].title}: ${state[d.mod].on ? "ON" : "BYPASS"} · click to toggle`;
      case "mode": return `${P.MODES[d.index]} mode${state.timbre.bank === d.index ? " (active)" : " · click to switch"}`;
      case "amp": return d.ampType === state.amp.type
        ? `${P.AMP_TYPES[d.ampType]} (active) · click to select and zoom`
        : `${P.AMP_TYPES[d.ampType]} · click to switch to this amp`;
      case "ampPower": return `Amp power: ${state.amp.on ? "ON" : "STANDBY"} · click to toggle`;
      case "modType": return `Modulation type: ${P.MOD_TYPES[state.mod.type]} · click to flip`;
      case "select": return `${DEVICES[d.mod].title} · click to select and zoom`;
      case "guitar": return `Enya NOVA Go Sonic · click to ${guitarist?.wearing() ? "put it back on the stand" : "pick it up"} (G) · double click to zoom`;
      case "link": return d.label;
      default: return "";
    }
  }
  const modOf = (d) => (d.type === "mode" ? "timbre" : d.type === "amp" || d.type === "ampPower" ? "amp" : d.type === "modType" ? "mod" : d.mod);

  let hover = null;
  let drag = null;
  let down = null;
  let lastPointer = null;

  function showTip(text, e) {
    if (!text) {
      tip.hidden = true;
      return;
    }
    tip.textContent = text;
    tip.hidden = false;
    const r = container.getBoundingClientRect();
    tip.style.left = `${e.clientX - r.left + 16}px`;
    tip.style.top = `${e.clientY - r.top + 18}px`;
  }

  const draggable = (d) => (d.type === "knob" || d.type === "slider") && !(d.mod === "amp" && d.ampType !== state.amp.type);

  canvas.addEventListener("pointerdown", (e) => {
    const d = pick(e);
    if (!d) return;
    if (draggable(d)) {
      e.stopImmediatePropagation();
      canvas.setPointerCapture(e.pointerId);
      drag = { d, x: e.clientX, y: e.clientY, v: getParam(d.mod, d.key, d.index), moved: false, newDevice: d.mod !== selected };
      emit("select", { mod: d.mod, focus: false }); // never move the camera under a knob being dragged
    } else {
      down = { d, x: e.clientX, y: e.clientY };
    }
  }, { capture: true });

  canvas.addEventListener("pointermove", (e) => {
    lastPointer = e;
    if (drag) {
      const { min, max } = limits(drag.d.mod, drag.d.key);
      const travel = drag.d.type === "slider" ? -(e.clientY - drag.y) : (e.clientX - drag.x) - (e.clientY - drag.y);
      if (Math.abs(travel) > 2) drag.moved = true;
      const speed = e.shiftKey ? 0.2 : 1;
      setParam(drag.d.mod, drag.d.key, drag.v + (travel * (max - min) * speed) / 180, drag.d.index);
      showTip(describe(drag.d), e);
      return;
    }
    hover = pick(e);
    canvas.style.cursor = !hover ? "" : draggable(hover) ? "ns-resize" : "pointer";
    showTip(hover ? describe(hover) : "", e);
  });

  const endDrag = (e) => {
    if (drag) {
      canvas.releasePointerCapture?.(e.pointerId);
      // A plain click (no drag) on a control of another device selects it, so zoom to it then.
      if (e.type === "pointerup" && !drag.moved && drag.newDevice) emit("select", { mod: drag.d.mod, focus: true });
      drag = null;
      return true;
    }
    return false;
  };
  canvas.addEventListener("pointerup", (e) => {
    if (endDrag(e)) return;
    if (!down) return;
    const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5;
    const d = down.d;
    down = null;
    if (moved) return;
    switch (d.type) {
      case "toggle": toggleOn(d.mod); break;
      case "mode": selectMode(d.index); break;
      case "amp":
      case "knob":
        if (d.ampType != null && d.ampType !== state.amp.type) setAmpType(d.ampType);
        break;
      case "ampPower": toggleOn("amp"); break;
      case "modType": setModType((state.mod.type + 1) % 3); break;
      case "link": window.open(d.url, "_blank", "noopener,noreferrer"); return;
      case "guitar": toggleGuitar(); break;
      default: break;
    }
    if (d.type !== "guitar") emit("select", { mod: modOf(d) });
    if (lastPointer) showTip(describe(d), lastPointer);
  });
  canvas.addEventListener("pointercancel", endDrag);
  canvas.addEventListener("pointerleave", () => {
    tip.hidden = true;
  });
  canvas.addEventListener("dblclick", (e) => {
    const d = pick(e);
    if (d?.type === "link") return;
    if (d?.type === "guitar") flyTo(VIEWS.guitar);
    else if (d) emit("select", { mod: modOf(d), focus: true });
    else focusPoint(e);
  });

  // Double click on anything else (floor, wall, sign, furniture): look at that spot from up to 1.8 m away.
  function focusPoint(e) {
    const r = canvas.getBoundingClientRect();
    ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    const hit = raycaster.intersectObjects(scene.children, true).find((h) => h.object.visible && h.object.isMesh);
    if (!hit) return;
    const p = hit.point;
    const back = camera.position.clone().sub(controls.target).normalize();
    const dist = Math.min(camera.position.distanceTo(p), 1.8);
    const pos = p.clone().addScaledVector(back, Math.max(0.6, dist));
    flyTo({ pos: pos.toArray(), target: p.toArray() });
  }

  // ---------- Walking with the keyboard ----------
  // WASD / arrows move, Q/E (or PageDown/PageUp) lower and raise, Shift runs. Camera and target move
  // together so the view direction stays; the mouse still orbits, pans and zooms.
  const MOVE = {
    KeyW: [0, 1, 0], ArrowUp: [0, 1, 0], KeyS: [0, -1, 0], ArrowDown: [0, -1, 0],
    KeyA: [-1, 0, 0], ArrowLeft: [-1, 0, 0], KeyD: [1, 0, 0], ArrowRight: [1, 0, 0],
    KeyQ: [0, 0, -1], PageDown: [0, 0, -1], KeyE: [0, 0, 1], PageUp: [0, 0, 1],
  };
  const held = new Set();
  let running = false;
  const typing = () => {
    const a = document.activeElement;
    return !!a && (a.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName));
  };
  addEventListener("keydown", (e) => {
    running = e.shiftKey;
    if (!MOVE[e.code] || e.metaKey || e.ctrlKey || e.altKey || typing()) return;
    // Arrow keys belong to a focused control (dials, selects); WASD always walks.
    const focused = document.activeElement && document.activeElement !== document.body && document.activeElement !== canvas;
    if (e.code.startsWith("Arrow") && focused) return;
    held.add(e.code);
    e.preventDefault();
  });
  addEventListener("keyup", (e) => {
    running = e.shiftKey;
    held.delete(e.code);
  });
  addEventListener("blur", () => held.clear());
  const fwd = new THREE.Vector3();
  const side = new THREE.Vector3();
  const step = new THREE.Vector3();
  function walk(dt) {
    if (!held.size) return;
    let f = 0;
    let r = 0;
    let u = 0;
    for (const c of held) {
      r += MOVE[c][0];
      f += MOVE[c][1];
      u += MOVE[c][2];
    }
    fwd.subVectors(controls.target, camera.position).setY(0);
    if (fwd.lengthSq() < 1e-6) fwd.set(0, 0, -1);
    fwd.normalize();
    side.crossVectors(fwd, camera.up).normalize();
    step.copy(fwd).multiplyScalar(Math.sign(f)).addScaledVector(side, Math.sign(r));
    if (step.lengthSq() > 1) step.normalize();
    step.y = Math.sign(u) * 0.7;
    step.multiplyScalar((running ? 3.2 : 1.5) * dt);
    // Stop at the walls instead of letting the clamp below bend the view.
    const m = 0.18;
    const next = camera.position.clone().add(step);
    next.set(
      THREE.MathUtils.clamp(next.x, ROOM.minX + m, ROOM.maxX - m),
      THREE.MathUtils.clamp(next.y, 0.3, ROOM.height - m),
      THREE.MathUtils.clamp(next.z, ROOM.minZ + m, ROOM.maxZ - m),
    );
    step.subVectors(next, camera.position);
    camera.position.add(step);
    controls.target.add(step);
    camAnim = null;
  }
  canvas.addEventListener("wheel", (e) => {
    const d = pick(e);
    if (!d || !draggable(d)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const { min, max } = limits(d.mod, d.key);
    const unit = e.shiftKey ? 1 : Math.max(1, Math.round((max - min) / 100));
    setParam(d.mod, d.key, getParam(d.mod, d.key, d.index) + (e.deltaY < 0 ? unit : -unit), d.index);
    showTip(describe(d), e);
  }, { capture: true, passive: false });

  // ---------- Loop ----------

  // ---------- Photo textures (Poly Haven, CC0) ----------

  const texLoader = new THREE.TextureLoader();
  const pbr = (name, repeat, { color = true } = {}) => {
    const load = (suffix, srgb) => {
      const t = texLoader.load(`assets/ph/${name}_${suffix}.jpg`);
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.repeat.set(repeat[0], repeat[1]);
      t.anisotropy = 8;
      if (srgb) t.colorSpace = THREE.SRGBColorSpace;
      return t;
    };
    return { map: color ? load("diff", true) : null, normalMap: load("nor", false), roughnessMap: load("rough", false) };
  };
  const applyPbr = (mat, maps, extra = {}) => {
    if (maps.map) mat.map = maps.map;
    mat.normalMap = maps.normalMap;
    mat.roughnessMap = maps.roughnessMap;
    mat.roughness = 1;
    Object.assign(mat, extra);
    mat.needsUpdate = true;
  };
  applyPbr(floor.material, pbr("parquet", [7, 7]), { color: new THREE.Color(0x8a6a55) });
  // The parquet roughness map is very dark (about 0.04 to 0.16), which turned the floor into a mirror
  // that caught bright spots of the environment map. Remap it to a satin finish (about 0.45 to 0.64).
  floor.material.onBeforeCompile = (sh) => {
    sh.fragmentShader = sh.fragmentShader.replace("#include <roughnessmap_fragment>", `float roughnessFactor = roughness;
#ifdef USE_ROUGHNESSMAP
  vec4 texelRoughness = texture2D( roughnessMap, vRoughnessMapUv );
  roughnessFactor *= clamp( 0.38 + texelRoughness.g * 1.6, 0.0, 1.0 );
#endif`);
  };
  floor.material.customProgramCacheKey = () => "floorSatin";
  applyPbr(wallMat, pbr("plaster", [5, 2]), { color: new THREE.Color(0x3a3a40) });
  applyPbr(M.tolex, pbr("leather", [3, 3]), { color: new THREE.Color(0x2a2a2a) });
  applyPbr(deskTop.material, pbr("walnut", [2, 1]), { color: new THREE.Color(0xffffff) });
  applyPbr(slatMat, pbr("walnut", [0.12, 2.5]), { color: new THREE.Color(0xb07850) });
  applyPbr(rug.material, pbr("rug", [6, 4], { color: false }), { normalScale: new THREE.Vector2(0.8, 0.8) });

  buildStudio(scene, { M, canvasTex, shadow, applyPbr, pbr, mark });
  // Light, atmosphere and wall details (decor.js); built before the light list below is taken.
  const decor = buildDecor(scene, { canvasTex, shadow, ledMat, font: SILK });

  // ---------- Post processing: AO, bloom, tone mapping ----------

  const dpr = renderer.getPixelRatio();
  const rt = new THREE.WebGLRenderTarget(container.clientWidth * dpr, container.clientHeight * dpr, { type: THREE.HalfFloatType, samples: dpr >= 1.5 ? 2 : 4 }); // high pixel ratios need less MSAA
  const composer = new EffectComposer(renderer, rt);
  composer.addPass(new RenderPass(scene, camera));
  const gtao = new GTAOPass(scene, camera, container.clientWidth, container.clientHeight);
  // Ambient occlusion is soft and low frequency: compute it at half resolution (about a quarter of
  // the cost) and let the blend upsample it.
  const gtaoSetSize = gtao.setSize.bind(gtao);
  gtao.setSize = (w, h) => gtaoSetSize(Math.max(1, Math.round(w / 2)), Math.max(1, Math.round(h / 2)));
  gtao.setSize(container.clientWidth * dpr, container.clientHeight * dpr);
  gtao.blendIntensity = 0.85;
  gtao.updateGtaoMaterial({ radius: 0.35, distanceExponent: 1.5, thickness: 1, scale: 1.2, samples: 12 });
  composer.addPass(gtao);
  const bloom = new UnrealBloomPass(new THREE.Vector2(container.clientWidth, container.clientHeight), 0.32, 0.5, 0.92);
  // Bloom is a wide blur: at half resolution it looks the same and costs about a quarter.
  const bloomSetSize = bloom.setSize.bind(bloom);
  bloom.setSize = (w, h) => bloomSetSize(Math.max(1, Math.round(w / 2)), Math.max(1, Math.round(h / 2)));
  composer.addPass(bloom);
  // Photo mode depth of field: off (and free) unless photo mode is on.
  const bokeh = new BokehPass(scene, camera, { focus: 2.5, aperture: 0.004, maxblur: 0.01 });
  bokeh.enabled = false;
  composer.addPass(bokeh);
  composer.addPass(new OutputPass());

  // ---------- Guitarist ----------

  let guitarist = null;
  // Forest green leather strap.
  const strapMat = new THREE.MeshStandardMaterial({ color: 0x228b22, side: THREE.DoubleSide });
  applyPbr(strapMat, pbr("leather", [0.5, 1]), { color: new THREE.Color(0x228b22) });
  createGuitarist({
    scene, guitar, shadow, strapMaterial: strapMat,
    placement: { position: new THREE.Vector3(-0.15, 0, -1.42), rotationY: 0 },
    standPlacement: { position: new THREE.Vector3(0.75, 0, -1.62), rotationY: -0.45 },
    // Floor height under a point: the rug (3.4 x 2.4 m around rug.position) has a little pile.
    groundAt: (x, z) => (Math.abs(x - rug.position.x) < 1.7 && Math.abs(z - rug.position.z) < 1.2 ? rug.position.y + 0.006 : 0),
  }).then((g) => {
    guitarist = g;
    scene.updateMatrixWorld(true);
    buildCables();
    emit("guitarist", { placeholder: g.isPlaceholder, kind: g.kind });
  }).catch((err) => console.warn("guitarist not loaded", err)).finally(() => { boot.guitarist = true; });

  function resize() {
    const w = container.clientWidth;
    const h = container.clientHeight;
    renderer.setSize(w, h);
    composer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  new ResizeObserver(resize).observe(container);

  // ---------- Performance ----------
  // Adaptive resolution: drop to 85 % while the view moves (orbit, pan, zoom, walking, camera flights)
  // and go back to full a moment after it stops. Independently, a slow-reacting quality factor lowers
  // the resolution on machines that cannot keep up even when nothing moves, and raises it again.
  const BASE_PR = renderer.getPixelRatio();
  const perf = { quality: 1, moving: false, interacting: false, still: 0, ema: 1 / 60, appliedPr: BASE_PR, frame: 0, since: performance.now() };
  controls.addEventListener("start", () => (perf.interacting = true));
  controls.addEventListener("end", () => (perf.interacting = false));
  // ---------- Photo mode ----------
  // The UI hides (ui.js), depth of field focuses on the chosen subject and a capture renders one
  // frame at up to twice the screen resolution and saves it as PNG.
  const photo = { on: false, subject: "player", blur: 0.5, capture: null, restore: null };
  const _fp = new THREE.Vector3();
  function photoFocus() {
    if (photo.subject === "player" && guitarist) guitarist.bones.Head.getWorldPosition(_fp);
    else if (photo.subject === "guitar") guitar.getWorldPosition(_fp);
    else if (photo.subject === "board") board.getWorldPosition(_fp).setY(0.1);
    else controls.target && _fp.copy(controls.target);
    bokeh.uniforms.focus.value = camera.position.distanceTo(_fp);
    bokeh.uniforms.aperture.value = photo.blur * 0.009;
    bokeh.uniforms.maxblur.value = 0.002 + photo.blur * 0.01;
  }
  const setPhoto = (on) => {
    photo.on = on;
    bokeh.enabled = on && photo.blur > 0.01;
  };
  const setPhotoOptions = ({ subject, blur }) => {
    if (subject) photo.subject = subject;
    if (blur != null) photo.blur = blur;
    bokeh.enabled = photo.on && photo.blur > 0.01;
  };
  const capturePhoto = () => new Promise((resolve) => {
    // Full detail for the shot: twice the device ratio at most 4, then back to the live setting.
    const pr = Math.min(4, BASE_PR * 2);
    renderer.setPixelRatio(pr);
    composer.setPixelRatio(pr);
    resize();
    photo.restore = () => {
      perf.appliedPr = -1; // force the live resolution back on the next frame
      applyResolution();
    };
    photo.capture = resolve;
  });

  function applyResolution() {
    if (photo.capture) return; // keep the capture resolution for that one frame
    const pr = Math.max(1, BASE_PR * perf.quality * (perf.moving ? 0.85 : 1));
    if (Math.abs(pr - perf.appliedPr) < 0.02) return;
    perf.appliedPr = pr;
    renderer.setPixelRatio(pr);
    composer.setPixelRatio(pr);
    resize();
  }
  // GPU time of a frame (timer queries where available): the adaptive resolution follows how busy
  // the GPU really is, not the frame interval, which the idle cap would make look slow.
  const glc = renderer.getContext();
  const gpuExt = glc.getExtension?.("EXT_disjoint_timer_query_webgl2");
  const gpuQueries = [];
  perf.gpuMs = 0;
  function gpuBegin() {
    if (!gpuExt || perf.frame % 10 !== 0 || gpuQueries.length > 4) return null;
    const q = glc.createQuery();
    glc.beginQuery(gpuExt.TIME_ELAPSED_EXT, q);
    return q;
  }
  function gpuEnd(q) {
    if (!q) return;
    glc.endQuery(gpuExt.TIME_ELAPSED_EXT);
    gpuQueries.push(q);
  }
  function gpuCollect() {
    while (gpuQueries.length && glc.getQueryParameter(gpuQueries[0], glc.QUERY_RESULT_AVAILABLE)) {
      const q = gpuQueries.shift();
      const ms = glc.getParameter(gpuExt.GPU_DISJOINT_EXT) ? null : glc.getQueryParameter(q, glc.QUERY_RESULT) / 1e6;
      glc.deleteQuery(q);
      if (ms != null) perf.gpuMs = perf.gpuMs ? perf.gpuMs + (ms - perf.gpuMs) * 0.3 : ms;
    }
  }

  function updatePerf(frameSec, dt) {
    perf.frame++;
    perf.ema += (frameSec - perf.ema) * 0.05;
    if (gpuExt) gpuCollect();
    const busy = perf.interacting || held.size > 0 || !!camAnim;
    if (busy) perf.still = 0;
    else perf.still += dt;
    const moving = busy || perf.still < 0.35;
    // Only judge the steady state while still, and not during the first seconds (loading stalls):
    // below 35 fps step quality down, above 48 fps step it back up.
    const settled = performance.now() - perf.since > 6000;
    // A step down that did not make frames faster means the frame rate is capped (low power mode, a
    // 30 Hz display, a background window), not GPU bound: undo it and stop lowering for a while.
    if (gpuExt && settled && !moving && perf.still > 1.5 && perf.frame % 30 === 0 && perf.gpuMs) {
      // GPU budget: 12 to 22 ms a frame keeps the GPU about half busy at the 30 fps idle rate.
      if (perf.gpuMs > 22 && perf.quality > 0.8) perf.quality = Math.max(0.8, perf.quality - 0.1);
      else if (perf.gpuMs < 12 && perf.quality < (power.saver ? 0.9 : 1)) perf.quality = Math.min(power.saver ? 0.9 : 1, perf.quality + 0.1);
      if (power.saver && perf.quality > 0.9) perf.quality = 0.9;
    } else if (!gpuExt && settled && !moving && perf.still > 1.5 && perf.frame % 45 === 0) {
      const now = performance.now();
      if (perf.lastDown && perf.ema > perf.lastDown.ema * 0.93) {
        perf.quality = perf.lastDown.quality;
        perf.capUntil = now + 20000;
        perf.lastDown = null;
      } else if (perf.ema > 1 / 35 && perf.quality > 0.8 && !(perf.capUntil > now)) {
        perf.lastDown = { ema: perf.ema, quality: perf.quality };
        perf.quality = Math.max(0.8, perf.quality - 0.1);
      } else {
        perf.lastDown = null;
        if (perf.ema < 1 / 48 && perf.quality < 1) perf.quality = Math.min(1, perf.quality + 0.1);
      }
    }
    if (moving !== perf.moving) perf.moving = moving;
    applyResolution();
    // Shadows are cached: the shadow maps are only redrawn when something that casts a shadow has
    // moved (the player, the guitar) or the scene changed (shadowsDirty), and at most once every 3 s
    // as a safety net. Moving the camera never needs it: shadows live in the lights' own space.
    renderer.shadowMap.needsUpdate = shadowsNeedUpdate();
  }
  renderer.shadowMap.autoUpdate = false;
  let shadowsDirty = true;
  let lastShadowAt = 0;
  const shadowProbe = [];
  const _sp = new THREE.Vector3();
  function shadowsNeedUpdate() {
    const now = performance.now();
    const pts = [];
    if (guitarist) for (const b of ["Hips", "Head", "LeftHand", "RightHand", "LeftFoot", "RightFoot"]) if (guitarist.bones[b]) pts.push(guitarist.bones[b].getWorldPosition(new THREE.Vector3()));
    pts.push(guitar.getWorldPosition(_sp).clone());
    let moved = shadowsDirty || shadowProbe.length !== pts.length || now - lastShadowAt > 3000;
    if (!moved) for (let i = 0; i < pts.length; i++) if (pts[i].distanceToSquared(shadowProbe[i]) > 9e-6) moved = true; // 3 mm
    if (!moved) return false;
    shadowProbe.length = 0;
    shadowProbe.push(...pts);
    lastShadowAt = now;
    shadowsDirty = false;
    return true;
  }
  renderer.shadowMap.needsUpdate = true;

  // Tiny parts (knobs, screws, LEDs, frets) add a draw call per shadow light but no visible shadow.
  function trimShadowCasters(root = scene) {
    const sphere = new THREE.Sphere();
    const scale = new THREE.Vector3();
    root.updateMatrixWorld(true);
    root.traverse((o) => {
      if (!o.isMesh || !o.castShadow || o.isSkinnedMesh) return;
      if (!o.geometry.boundingSphere) o.geometry.computeBoundingSphere();
      sphere.copy(o.geometry.boundingSphere);
      o.getWorldScale(scale);
      if (sphere.radius * Math.max(scale.x, scale.y, scale.z) < 0.06) o.castShadow = false;
    });
  }
  trimShadowCasters();
  setTimeout(() => trimShadowCasters(), 4000); // again once the guitarist and models are in

  let lastT = performance.now() / 1000;
  // Idle frame cap: while nothing moves (no orbit, walking or camera flight, player idle or
  // playing in place) the studio is drawn at 30 fps instead of 60, halving the GPU load; any
  // movement brings 60 fps back at once. Animations use real elapsed time, so nothing slows down.
  // A light at zero intensity is still evaluated for every pixel: hide it while it is off.
  // (Turning one on or off changes the light count, so shaders recompile once; that only happens
  // on connect, amp power and amp switch.)
  const switchable = [];
  scene.traverse((o) => {
    if (o.isLight && (o.isPointLight || o.isSpotLight) && !o.castShadow) switchable.push(o);
  });
  function hideDarkLights() {
    for (const l of switchable) {
      const on = l.intensity > 0.001;
      if (l.visible !== on) l.visible = on;
    }
  }
  const idleCapped = () => {
    if (perf.moving || photo.on) return false;
    const st = guitarist ? guitarist.state() : "idle";
    return st === "idle" || st === "play";
  };
  // Power: while the window is in the background (another app in front) the studio runs at 10 fps;
  // the browser itself stops it in a hidden tab. Battery saver (Library: auto on battery, on, off)
  // lowers the idle rate to 24 fps, the moving rate to 30 fps, turns ambient occlusion off and caps
  // the resolution a little lower.
  const power = { setting: localStorage.getItem("enyahack.powerSaver") || "auto", onBattery: false, saver: false };
  const applyPower = () => {
    power.saver = power.setting === "on" || (power.setting === "auto" && power.onBattery);
    gtao.enabled = !power.saver;
    emit("power", { saver: power.saver, onBattery: power.onBattery, setting: power.setting });
  };
  navigator.getBattery?.().then((b) => {
    const upd = () => {
      power.onBattery = !b.charging;
      applyPower();
    };
    b.addEventListener("chargingchange", upd);
    upd();
  }).catch(() => {});
  const setPowerSaver = (v) => {
    power.setting = v;
    localStorage.setItem("enyahack.powerSaver", v);
    applyPower();
  };
  const frameBudget = () => {
    if (photo.on) return 0;
    if (!document.hasFocus()) return 1 / 10.5;
    if (idleCapped()) return power.saver ? 1 / 24.5 : 1 / 32;
    return power.saver ? 1 / 31 : 0;
  };
  renderer.setAnimationLoop(() => {
    const t = performance.now() / 1000;
    if (t - lastT < frameBudget()) return;
    const frameSec = t - lastT;
    const dt = Math.min(0.05, frameSec);
    lastT = t;
    updateAudio(dt);
    hideDarkLights();
    if (guitarist) {
      guitarist.update(dt, t);
      guitarRope?.follow?.();
      // Fade the player when the camera is inside them or they block the line of sight.
      const rp = guitarist.rig.position;
      const cp = camera.position;
      const tp = controls.target;
      const sx = tp.x - cp.x;
      const sz = tp.z - cp.z;
      const tt = THREE.MathUtils.clamp(((rp.x - cp.x) * sx + (rp.z - cp.z) * sz) / (sx * sx + sz * sz || 1), 0, 1);
      const blockD = Math.hypot(cp.x + sx * tt - rp.x, cp.z + sz * tt - rp.z);
      const near = Math.hypot(cp.x - rp.x, cp.z - rp.z) < 0.55;
      // Only fade when looking past the player at something behind them, never when the player is the subject.
      const targetFar = Math.hypot(tp.x - rp.x, tp.z - rp.z) > 0.75;
      const blocks = targetFar && tt > 0.02 && tt < 0.98 && blockD < 0.32 && cp.y + (tp.y - cp.y) * tt < 1.85;
      guitarist.setFade(near || blocks ? 0 : 1, dt);
    }
    cables.update(dt);
    // Input meter on the power strip: fast attack, slower fall, like a real LED meter.
    {
      const target = audio.active ? Math.min(1, audio.peak * 1.15) : 0;
      meterLevel = target > meterLevel ? target : Math.max(target, meterLevel - dt * 1.4);
      const lit = Math.round(meterLevel * meterLeds.length);
      meterLeds.forEach((m, i) => (m.emissiveIntensity = i < lit ? 6 : 0.04));
    }
    // The active amp breathes with the sound: tube glow and grill light follow the level.
    for (const a of amps) {
      if (a.type !== state.amp.type || !state.amp.on) continue;
      a.glow.intensity = 0.9 + audio.level * 2.5;
      for (const m of a.logoMeshes) m.material.emissiveIntensity = 0.12 + audio.level * 0.35;
    }
    walk(dt);
    updatePerf(frameSec, dt);
    if (camAnim) {
      const k = Math.min(1, (performance.now() - camAnim.start) / camAnim.dur);
      const e = k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2;
      camera.position.lerpVectors(camAnim.p0, camAnim.p1, e);
      controls.target.lerpVectors(camAnim.t0, camAnim.t1, e);
      if (k >= 1) camAnim = null;
    }
    controls.update();
    // Never look through a wall: keep the camera (and its target) inside the room.
    const m = 0.18;
    camera.position.set(
      THREE.MathUtils.clamp(camera.position.x, ROOM.minX + m, ROOM.maxX - m),
      THREE.MathUtils.clamp(camera.position.y, 0.12, ROOM.height - m),
      THREE.MathUtils.clamp(camera.position.z, ROOM.minZ + m, ROOM.maxZ - m),
    );
    controls.target.set(
      THREE.MathUtils.clamp(controls.target.x, ROOM.minX + m, ROOM.maxX - m),
      THREE.MathUtils.clamp(controls.target.y, 0, ROOM.height - m),
      THREE.MathUtils.clamp(controls.target.z, ROOM.minZ + m, ROOM.maxZ - m),
    );
    flush();
    ring.material.opacity = 0.35 + Math.sin(t * 3) * 0.15;
    neonTick(t, dt);
    decor.tick(t, dt);
    if (photo.on) photoFocus();
    const gq = gpuExt ? gpuBegin() : null;
    composer.render(dt);
    gpuEnd(gq);
    if (photo.capture) {
      // Read the canvas in the same task as the render (no preserveDrawingBuffer needed).
      const url = renderer.domElement.toDataURL("image/png");
      photo.capture(url);
      photo.capture = null;
      photo.restore?.();
      photo.restore = null;
    }
    if (!boot.ready) boot.frames++;
  });

  buildCables();
  syncAll();
  emit("select", { mod: "amp", focus: false });

  const setGuitarSkin = (name) => {
    guitarSkin = GUITAR_SKINS[name] ? name : "black";
    localStorage.setItem("enyahack.guitarSkin", guitarSkin);
    return buildGuitar(guitarSkin);
  };
  return { flyTo: (name) => flyTo(VIEWS[name]), look: (pos, target) => flyTo({ pos, target }, 0.05), fly: (pos, target, dur = 1.2) => flyTo({ pos, target }, dur), focusOn, setGuitarSkin, guitarSkin: () => guitarSkin, guitar, setSignFont, setModeLighting, modeLighting: () => modeLight.enabled, setPhoto, setPhotoOptions, capturePhoto, setPowerSaver, power: () => ({ ...power }), markShadowsDirty: () => (shadowsDirty = true), debug: () => ({ guitarist, cables, renderer, composer, gtao, bloom, perf, decor }) };
}
