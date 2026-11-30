// Studio decoration: light and atmosphere (LED coves, a 3D control room behind the glass, haze
// beams and dust) and wall details (record wall, gold and platinum awards, electric guitars on
// hangers, a wall clock, a cork board with the set list, a cable hanger and a RECORDING light).
// Everything is built in code from original artwork. buildDecor returns a tick(t, dt) for the
// few parts that move.
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { ROOM, useModel, mergeStatic } from "./studio.js";
import { audio } from "./audio.js";
import { on } from "./core.js";

export function buildDecor(rootScene, { canvasTex, shadow, ledMat, font }) {
  // Everything goes into one group, so the whole decoration can be shown or hidden at once.
  const scene = new THREE.Group();
  scene.name = "decor";
  rootScene.add(scene);
  const mesh = (geo, mat, x = 0, y = 0, z = 0) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    return m;
  };
  let seed = 11;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const frameBlack = new THREE.MeshStandardMaterial({ color: 0x0e0e0f, roughness: 0.4, metalness: 0.3 });
  const glassMat = new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 0.05, transparent: true, opacity: 0.08, clearcoat: 1, depthWrite: false });
  const chrome = new THREE.MeshStandardMaterial({ color: 0xc9ccd1, metalness: 1, roughness: 0.25 });
  const ticks = [];

  // Places a group on a wall: "back" (z = minZ), "left" (x = minX), "right" (x = maxX),
  // "front" (z = maxZ). `u` runs along the wall, `y` is the height, `off` the distance from it.
  function onWall(obj, wall, u, y, off = 0.01, parent = scene) {
    if (wall === "back") obj.position.set(u, y, ROOM.minZ + off), (obj.rotation.y = 0);
    if (wall === "front") obj.position.set(u, y, ROOM.maxZ - off), (obj.rotation.y = Math.PI);
    if (wall === "left") obj.position.set(ROOM.minX + off, y, u), (obj.rotation.y = Math.PI / 2);
    if (wall === "right") obj.position.set(ROOM.maxX - off, y, u), (obj.rotation.y = -Math.PI / 2);
    parent.add(obj);
    return obj;
  }

  // ================= 1. Light and atmosphere =================

  // ---------- Ceiling coves: an LED line along the top of the walls, in the mode colour ----------
  // ledMat is the feature wall's cornice strip material: scene.js tints it with the mode colour and
  // lets it pulse with the sound. The coves copy that colour at a lower level, so the long lines
  // around the room read as a glow rather than a bright bar.
  const coveLed = new THREE.MeshBasicMaterial({ toneMapped: false });
  ticks.push(() => coveLed.color.copy(ledMat.color).multiplyScalar(0.32));
  {
    const coveMat = new THREE.MeshStandardMaterial({ color: 0x1a1a1c, roughness: 0.8 });
    const y = ROOM.height - 0.07;
    const runs = [
      // [wall, from, to] along each wall; the feature wall (x -1.42..1.2) keeps its own cornice.
      ["back", ROOM.minX + 0.6, -1.5], ["back", 1.28, ROOM.maxX - 0.6],
      ["left", ROOM.minZ + 0.6, ROOM.maxZ - 0.6], ["right", ROOM.minZ + 0.6, ROOM.maxZ - 0.1],
      ["front", ROOM.minX + 0.6, ROOM.maxX - 0.1],
    ];
    for (const [wall, a, b] of runs) {
      const len = b - a;
      const g = new THREE.Group();
      // A shallow ledge hides the strip; the line of light shows under its front edge.
      g.add(mesh(new THREE.BoxGeometry(len, 0.05, 0.09), coveMat, 0, 0.03, 0.045));
      g.add(mesh(new THREE.BoxGeometry(len, 0.006, 0.008), coveLed, 0, 0.004, 0.084));
      onWall(g, wall, (a + b) / 2, y, 0.002);
    }
  }

  // ---------- Control room behind the glass: a real (small) room, so it shifts with the view ----------
  {
    const cr = new THREE.Group();
    const z0 = ROOM.maxZ + 0.02;
    const depth = 2.0;
    const halfW = 1.7;
    const dark = (c) => new THREE.MeshBasicMaterial({ color: c });
    const wallTex = canvasTex(512, 256, (g, w, h) => {
      g.fillStyle = "#121315";
      g.fillRect(0, 0, w, h);
      // Absorber panels on the far wall.
      for (let i = 0; i < 5; i++) {
        g.fillStyle = i % 2 ? "#1b1d21" : "#191a1d";
        g.fillRect(20 + i * 98, 40, 84, 150);
      }
    });
    const back = mesh(new THREE.PlaneGeometry(halfW * 2, 2.8), new THREE.MeshBasicMaterial({ map: wallTex }), 0, 1.4, z0 + depth);
    back.rotation.y = Math.PI;
    const floorCR = mesh(new THREE.PlaneGeometry(halfW * 2, depth), dark(0x0d0c0b), 0, 0, z0 + depth / 2);
    floorCR.rotation.x = -Math.PI / 2;
    const ceil = mesh(new THREE.PlaneGeometry(halfW * 2, depth), dark(0x08080a), 0, 2.8, z0 + depth / 2);
    ceil.rotation.x = Math.PI / 2;
    const sideL = mesh(new THREE.PlaneGeometry(depth, 2.8), dark(0x101113), -halfW, 1.4, z0 + depth / 2);
    sideL.rotation.y = Math.PI / 2;
    const sideR = mesh(new THREE.PlaneGeometry(depth, 2.8), dark(0x101113), halfW, 1.4, z0 + depth / 2);
    sideR.rotation.y = -Math.PI / 2;
    cr.add(back, floorCR, ceil, sideL, sideR);

    // Mixing console: a sloped surface with fader rows and meter bridges.
    const consoleTex = canvasTex(1024, 256, (g, w, h) => {
      g.fillStyle = "#1c1b1a";
      g.fillRect(0, 0, w, h);
      for (let i = 0; i < 40; i++) {
        const x = 20 + i * 24.8;
        g.fillStyle = "#2a2927";
        g.fillRect(x, 20, 16, 220);
        for (let k = 0; k < 6; k++) {
          g.fillStyle = ["#8a3b2b", "#3b5a8a", "#a8a49a", "#3b7a4b"][(i + k) % 4];
          g.beginPath();
          g.arc(x + 8, 36 + k * 18, 5, 0, Math.PI * 2);
          g.fill();
        }
        g.fillStyle = "#0b0b0b";
        g.fillRect(x + 6, 150, 4, 80);
        g.fillStyle = "#d8d4c8";
        g.fillRect(x + 1, 160 + rnd() * 50, 14, 8);
      }
    });
    const consoleMat = new THREE.MeshBasicMaterial({ map: consoleTex, color: 0x9a9a9a });
    const desk = mesh(new THREE.BoxGeometry(2.4, 0.08, 0.75), consoleMat, 0, 0.82, z0 + 0.75);
    desk.rotation.x = -0.18;
    const deskBody = mesh(new THREE.BoxGeometry(2.4, 0.78, 0.6), dark(0x141312), 0, 0.39, z0 + 0.8);
    // Meter bridge: rows of LED ladders that dance with the sound.
    const meterTex = canvasTex(1024, 64, () => {});
    const drawMeters = (lv) => meterTex.userData.redraw((g, w, h) => {
      g.fillStyle = "#050505";
      g.fillRect(0, 0, w, h);
      for (let i = 0; i < 40; i++) {
        const n = Math.round(10 * Math.min(1, lv * (0.55 + 0.45 * Math.abs(Math.sin(i * 1.7 + performance.now() / 180)))));
        for (let k = 0; k < 10; k++) {
          g.fillStyle = k >= n ? "#151515" : k > 8 ? "#ff3b2a" : k > 6 ? "#ffc23a" : "#45ff7a";
          g.fillRect(16 + i * 25, h - 8 - k * 5.4, 16, 4);
        }
      }
    });
    drawMeters(0.15);
    const meters = mesh(new THREE.PlaneGeometry(2.3, 0.14), new THREE.MeshBasicMaterial({ map: meterTex, toneMapped: false }), 0, 1.02, z0 + 1.12);
    meters.rotation.y = Math.PI;
    // Mode coloured LED line along the console's front edge.
    const consoleLed = mesh(new THREE.BoxGeometry(2.36, 0.008, 0.008), ledMat, 0, 0.77, z0 + 0.42);
    // Two monitors with a DAW arrangement, and a rack with blinking lights.
    const daw = (seedOff) => canvasTex(512, 300, (g, w, h) => {
      g.fillStyle = "#0e1622";
      g.fillRect(0, 0, w, h);
      g.fillStyle = "#1b2636";
      g.fillRect(0, 0, w, 22);
      for (let r = 0; r < 8; r++) {
        let x = 70;
        while (x < w - 20) {
          const len = 40 + ((r * 37 + x + seedOff) % 90);
          g.fillStyle = ["#e0703a", "#4aa3ff", "#7be07b", "#d070ff", "#ffd24a"][(r + seedOff) % 5];
          g.globalAlpha = 0.75;
          g.fillRect(x, 32 + r * 32, len, 24);
          x += len + 12;
        }
        g.globalAlpha = 1;
        g.fillStyle = "#2a3546";
        g.fillRect(4, 32 + r * 32, 58, 24);
      }
      g.fillStyle = "#ffffff";
      g.fillRect(200 + seedOff * 3, 24, 2, h - 24);
    });
    for (const [x, s] of [[-0.42, 1], [0.42, 7]]) {
      const scr = mesh(new THREE.PlaneGeometry(0.62, 0.36), new THREE.MeshBasicMaterial({ map: daw(s), toneMapped: false, color: 0x9aa4b0 }), x, 1.3, z0 + 1.3);
      scr.rotation.y = Math.PI;
      const bezel = mesh(new THREE.BoxGeometry(0.66, 0.4, 0.03), dark(0x050505), x, 1.3, z0 + 1.32);
      cr.add(bezel, scr);
    }
    const rack = mesh(new THREE.BoxGeometry(0.5, 1.1, 0.45), dark(0x0b0b0c), 1.25, 0.55, z0 + 1.5);
    const rackLeds = [];
    for (let i = 0; i < 12; i++) {
      const m = new THREE.MeshBasicMaterial({ color: i % 3 ? 0x40ff80 : 0xffa030, toneMapped: false });
      const led = mesh(new THREE.PlaneGeometry(0.012, 0.012), m, 1.1 + (i % 4) * 0.05, 0.3 + Math.floor(i / 4) * 0.3, z0 + 1.27);
      led.rotation.y = Math.PI;
      rackLeds.push(led);
      cr.add(led);
    }
    // Engineer's chair (a silhouette is enough at this distance).
    const chair = new THREE.Group();
    chair.add(mesh(new THREE.BoxGeometry(0.46, 0.08, 0.46), dark(0x0a0a0a), 0, 0.5, 0));
    chair.add(mesh(new THREE.BoxGeometry(0.44, 0.55, 0.06), dark(0x0a0a0a), 0, 0.82, 0.22));
    chair.add(mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.45, 8), dark(0x0a0a0a), 0, 0.25, 0));
    chair.position.set(0.25, 0, z0 + 0.25);
    chair.rotation.y = 0.3;
    cr.add(desk, deskBody, meters, consoleLed, rack, chair);
    // Lamp glow over the console (a soft quad, so no extra light is computed in the main room).
    const glowTex = canvasTex(128, 128, (g, w, h) => {
      const gr = g.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
      gr.addColorStop(0, "rgba(255,190,120,0.55)");
      gr.addColorStop(1, "rgba(255,190,120,0)");
      g.fillStyle = gr;
      g.fillRect(0, 0, w, h);
    });
    const glow = mesh(new THREE.PlaneGeometry(2.6, 1.4), new THREE.MeshBasicMaterial({ map: glowTex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }), 0, 1.1, z0 + 1.6);
    glow.rotation.y = Math.PI;
    cr.add(glow);
    scene.add(cr);
    let meterT = 0;
    let blinkT = 0;
    ticks.push((t, dt) => {
      meterT += dt;
      if (meterT > 1 / 15) {
        meterT = 0;
        drawMeters(audio.active ? 0.15 + audio.level * 0.85 : 0.12 + 0.05 * Math.sin(t));
      }
      blinkT += dt;
      if (blinkT > 0.4) {
        blinkT = 0;
        for (const l of rackLeds) l.visible = rnd() > 0.25;
      }
    });
  }

  // ---------- Haze: soft light beams under the track lights, and drifting dust ----------
  {
    const beamTex = canvasTex(16, 256, (g, w, h) => {
      const gr = g.createLinearGradient(0, 0, 0, h);
      gr.addColorStop(0, "rgba(255,255,255,1)");
      gr.addColorStop(0.35, "rgba(255,255,255,0.45)");
      gr.addColorStop(1, "rgba(255,255,255,0)");
      g.fillStyle = gr;
      g.fillRect(0, 0, w, h);
    });
    const beamMat = new THREE.MeshBasicMaterial({
      map: beamTex, color: 0xffd9a8, transparent: true, opacity: 0.055, side: THREE.DoubleSide,
      depthWrite: false, blending: THREE.AdditiveBlending,
    });
    const H = 2.5;
    // Same positions and tilt as the track light cans in studio.js.
    for (const x of [-2.2, -1.3, -0.4, 0.5, 1.4, 2.3]) {
      const can = new THREE.Group();
      can.position.set(x, ROOM.height - 0.02, -1.1);
      can.rotation.x = 0.35;
      const beam = mesh(new THREE.ConeGeometry(0.55, H, 32, 1, true), beamMat, 0, -0.17 - H / 2, 0);
      beam.renderOrder = 2;
      can.add(beam);
      scene.add(can);
    }
    const dotTex = canvasTex(32, 32, (g, w, h) => {
      const gr = g.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
      gr.addColorStop(0, "rgba(255,255,255,1)");
      gr.addColorStop(1, "rgba(255,255,255,0)");
      g.fillStyle = gr;
      g.fillRect(0, 0, w, h);
    });
    const N = 420;
    const pos = new Float32Array(N * 3);
    const vel = new Float32Array(N * 3);
    const box = { x0: -2.7, x1: 2.9, y0: 0.4, y1: 2.95, z0: -2.5, z1: 2.6 };
    for (let i = 0; i < N; i++) {
      pos[i * 3] = box.x0 + rnd() * (box.x1 - box.x0);
      pos[i * 3 + 1] = box.y0 + rnd() * (box.y1 - box.y0);
      pos[i * 3 + 2] = box.z0 + rnd() * (box.z1 - box.z0);
      vel[i * 3] = (rnd() - 0.5) * 0.02;
      vel[i * 3 + 1] = (rnd() - 0.55) * 0.012;
      vel[i * 3 + 2] = (rnd() - 0.5) * 0.02;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    const dust = new THREE.Points(geo, new THREE.PointsMaterial({
      map: dotTex, color: 0xffe8c8, size: 0.007, sizeAttenuation: true, transparent: true, opacity: 0.16,
      depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    dust.frustumCulled = false;
    scene.add(dust);
    ticks.push((t, dt) => {
      for (let i = 0; i < N; i++) {
        const k = i * 3;
        pos[k] += (vel[k] + Math.sin(t * 0.3 + i) * 0.004) * dt;
        pos[k + 1] += vel[k + 1] * dt;
        pos[k + 2] += (vel[k + 2] + Math.cos(t * 0.27 + i) * 0.004) * dt;
        if (pos[k + 1] < box.y0) pos[k + 1] = box.y1;
        if (pos[k + 1] > box.y1) pos[k + 1] = box.y0;
        if (pos[k] < box.x0) pos[k] = box.x1;
        if (pos[k] > box.x1) pos[k] = box.x0;
        if (pos[k + 2] < box.z0) pos[k + 2] = box.z1;
        if (pos[k + 2] > box.z1) pos[k + 2] = box.z0;
      }
      geo.attributes.position.needsUpdate = true;
    });
  }

  // ================= 2. Walls and details =================

  // ---------- Record wall: framed sleeves with the record peeking out ----------
  // Sleeve art from assets/p1..p7 (square images).
  {
    const COVERS = ["assets/p1.jpg", "assets/p2.jpg", "assets/p3.jpg", "assets/p4.jpeg", "assets/p5.jpg", "assets/p6.jpg", "assets/p7.jpg"];
    const loader = new THREE.TextureLoader();
    const coverTex = (url) => {
      const t = loader.load(url);
      t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = 8;
      return t;
    };
    const vinylTex = canvasTex(256, 256, (g, w, h) => {
      g.fillStyle = "#0a0a0a";
      g.beginPath();
      g.arc(w / 2, h / 2, w / 2, 0, Math.PI * 2);
      g.fill();
      g.strokeStyle = "rgba(255,255,255,0.06)";
      for (let r = 40; r < w / 2; r += 3) {
        g.beginPath();
        g.arc(w / 2, h / 2, r, 0, Math.PI * 2);
        g.stroke();
      }
      g.fillStyle = "#c8452c";
      g.beginPath();
      g.arc(w / 2, h / 2, 36, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = "#000";
      g.beginPath();
      g.arc(w / 2, h / 2, 3, 0, Math.PI * 2);
      g.fill();
    });
    const vinylMat = new THREE.MeshStandardMaterial({ map: vinylTex, transparent: true, roughness: 0.35, metalness: 0.1 });
    const S = 0.27; // sleeve size
    // Petrol blue mat, a thin brass line around the opening, and a soft backlight behind every
    // frame in the mode colour (it follows the LED coves).
    // Deep petrol blue felt: a cool colour that still lets the black records stand out.
    const matMat = new THREE.MeshStandardMaterial({ color: 0x2b6378, emissive: 0x0e2a35, roughness: 0.95 });
    const brass = new THREE.MeshStandardMaterial({ color: 0xc8a24a, metalness: 1, roughness: 0.3 });
    // Halo plane 0.50 x 0.40 m around a 0.43 x 0.32 m frame: a blurred glow drawn just outside the
    // frame's outline that fades out within a few centimetres, so neighbouring frames stay apart.
    const HALO_W = S + 0.23;
    const HALO_H = S + 0.13;
    const haloTex = canvasTex(500, 400, (c, w, h) => {
      const fw = ((S + 0.16) / HALO_W) * w;
      const fh = ((S + 0.05) / HALO_H) * h;
      c.shadowColor = "#fff";
      c.shadowBlur = 26;
      c.fillStyle = "#fff";
      for (let k = 0; k < 2; k++) c.fillRect((w - fw) / 2, (h - fh) / 2, fw, fh);
      c.shadowBlur = 0;
      c.clearRect((w - fw) / 2 + 2, (h - fh) / 2 + 2, fw - 4, fh - 4); // hidden by the frame anyway
    });
    const haloMat = new THREE.MeshBasicMaterial({ map: haloTex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false });
    ticks.push(() => haloMat.color.copy(coveLed.color).multiplyScalar(0.9));
    COVERS.forEach((url, i) => {
      const g = new THREE.Group();
      g.add(mesh(new THREE.PlaneGeometry(HALO_W, HALO_H), haloMat, 0, 0, 0.002));
      g.add(mesh(new RoundedBoxGeometry(S + 0.16, S + 0.05, 0.025, 2, 0.004), frameBlack, 0, 0, 0.012));
      g.add(mesh(new THREE.PlaneGeometry(S + 0.12, S + 0.01), matMat, 0, 0, 0.026));
      // Thin brass line around the mat opening, centred in the frame.
      const mw = S + 0.12;
      const mh = S + 0.01;
      const line = 0.004;
      for (const [w, h, x, y] of [[mw, line, 0, mh / 2 - line / 2], [mw, line, 0, -mh / 2 + line / 2], [line, mh, -mw / 2 + line / 2, 0], [line, mh, mw / 2 - line / 2, 0]]) {
        g.add(mesh(new THREE.PlaneGeometry(w, h), brass, x, y, 0.0265));
      }
      const sl = mesh(new THREE.PlaneGeometry(S - 0.02, S - 0.02), new THREE.MeshStandardMaterial({ map: coverTex(url), roughness: 0.7 }), -0.06, 0, 0.029);
      // Record pulled out to the right far enough to show its label; sleeve and record together
      // are centred in the frame.
      const disc = mesh(new THREE.PlaneGeometry(S - 0.03, S - 0.03), vinylMat, 0.075, 0, 0.0275);
      g.add(disc, sl, mesh(new THREE.PlaneGeometry(S + 0.12, S + 0.01), glassMat, 0, 0, 0.031));
      // Right wall, above the absorbers, over the lounge corner.
      onWall(g, "right", -0.75 + i * 0.44, 2.5, 0.005);
    });
  }

  // ---------- Gold and platinum record awards (left wall, above the absorbers) ----------
  {
    const gold = new THREE.MeshStandardMaterial({ color: 0xd8ad45, metalness: 1, roughness: 0.18 });
    const plat = new THREE.MeshStandardMaterial({ color: 0xe6e8ec, metalness: 1, roughness: 0.15 });
    const AWARDS = [["GOLD", "FIRST LIGHT", gold], ["PLATINUM", "NIGHT DRIVE", plat], ["GOLD", "COPPER SKY", gold]];
    for (const [i, [kind, album, mat]] of AWARDS.entries()) {
      const g = new THREE.Group();
      g.add(mesh(new RoundedBoxGeometry(0.34, 0.46, 0.03, 2, 0.005), frameBlack, 0, 0, 0.015));
      g.add(mesh(new THREE.PlaneGeometry(0.3, 0.42), new THREE.MeshStandardMaterial({ color: 0x15161a, roughness: 0.9 }), 0, 0, 0.031));
      const disc = mesh(new THREE.CylinderGeometry(0.105, 0.105, 0.004, 48), mat, 0, 0.06, 0.035);
      disc.rotation.x = Math.PI / 2;
      const label = mesh(new THREE.CircleGeometry(0.034, 32), new THREE.MeshStandardMaterial({ color: 0x8a1c1c, roughness: 0.6 }), 0, 0.06, 0.0375);
      const plaque = canvasTex(256, 96, (c, w, h) => {
        c.fillStyle = "#c9a54a";
        c.fillRect(0, 0, w, h);
        c.fillStyle = "#2a1f08";
        c.textAlign = "center";
        c.font = `700 22px ${font}`;
        c.fillText(`${kind} RECORD`, w / 2, 34);
        c.font = `500 16px ${font}`;
        c.fillText(`"${album}" · Nova Go Sonic Studio`, w / 2, 62);
        c.fillText("Recorded and mixed here", w / 2, 84);
      });
      const pl = mesh(new THREE.PlaneGeometry(0.2, 0.075), new THREE.MeshStandardMaterial({ map: plaque, metalness: 0.6, roughness: 0.35 }), 0, -0.13, 0.033);
      g.add(disc, label, pl, mesh(new THREE.PlaneGeometry(0.3, 0.42), glassMat, 0, 0, 0.04));
      onWall(g, "left", 0.2 + i * 0.8, 2.55, 0.005);
    }
  }

  // ---------- Guitar wall hangers ----------
  // Like a real one: a walnut plate screwed to the slats, a chrome arm out to the neck and a padded
  // yoke whose two prongs hold the neck just below the headstock, which rests on them. Positions
  // were measured on the models: the neck starts about 15 % below the top and sits about 10 cm in
  // front of the slats.
  const SLATS_Z = ROOM.minZ + 0.048; // front face of the slat feature wall
  const hangerWood = new THREE.MeshStandardMaterial({ color: 0x3b2618, roughness: 0.5 });
  const pad = new THREE.MeshStandardMaterial({ color: 0x121212, roughness: 0.85 });
  function wallHanger(x, yokeY, neckBack, neckFront) {
    const g = new THREE.Group();
    g.add(mesh(new RoundedBoxGeometry(0.07, 0.1, 0.02, 2, 0.006), hangerWood, x, yokeY + 0.01, SLATS_Z + 0.01));
    const armLen = neckBack - (SLATS_Z + 0.02);
    g.add(mesh(new THREE.CylinderGeometry(0.007, 0.007, armLen, 12), chrome, x, yokeY - 0.012, SLATS_Z + 0.02 + armLen / 2).rotateX(Math.PI / 2));
    g.add(mesh(new THREE.BoxGeometry(0.078, 0.012, 0.012), chrome, x, yokeY - 0.012, neckBack));
    const prongLen = neckFront - neckBack + 0.02;
    for (const dx of [-0.032, 0.032]) {
      g.add(mesh(new THREE.CylinderGeometry(0.0065, 0.0065, prongLen, 12), pad, x + dx, yokeY - 0.004, neckBack + prongLen / 2).rotateX(Math.PI / 2));
      g.add(mesh(new THREE.SphereGeometry(0.008, 12, 8), pad, x + dx, yokeY - 0.002, neckBack + prongLen));
    }
    shadow(g);
    scene.add(g);
  }

  // ---------- Electric guitars on the feature wall, left of the player ----------
  // Meshy models (assets/meshy/sg.glb, flyingv.glb), hanging straight down from their hangers.
  {
    const GUITARS = [
      // [url, x on the back wall, colour multiplier or null]
      // The white V is toned down a little: under the wall washers full white blooms into a glow.
      ["assets/meshy/sg.glb", -1.22, null],
      ["assets/meshy/flyingv.glb", -0.74, new THREE.Color(0.62, 0.62, 0.6)],
    ];
    const H = 0.98; // guitar length, bottom of the body to the tip of the headstock
    const bottom = 0.92;
    const slotZ = ROOM.minZ + 0.15; // centre of the model's depth
    for (const [url, x, tint] of GUITARS) {
      const slot = new THREE.Group();
      slot.position.set(x, bottom, slotZ);
      scene.add(slot);
      useModel(slot, url, { height: H, shadow, tint: tint || undefined, castShadow: false });
      wallHanger(x, bottom + H * 0.845, slotZ - 0.003, slotZ + 0.028);
    }
  }
  // Hanger for the Taylor-style acoustic (placed by studio.js at x 0.95, top 1.92 m).
  wallHanger(0.95, 1.92 - 1.02 * 0.14, ROOM.minZ + 0.152, ROOM.minZ + 0.175);

  // ---------- Wall clock (front wall, above the absorbers): real time ----------
  {
    const g = new THREE.Group();
    const rim = mesh(new THREE.TorusGeometry(0.17, 0.014, 12, 48), chrome, 0, 0, 0.02);
    const faceTex = canvasTex(256, 256, (c, w, h) => {
      c.fillStyle = "#f3efe6";
      c.fillRect(0, 0, w, h);
      c.translate(w / 2, h / 2);
      for (let i = 0; i < 60; i++) {
        c.fillStyle = "#1a1a1a";
        const big = i % 5 === 0;
        c.fillRect(-(big ? 3 : 1), -118, big ? 6 : 2, big ? 18 : 8);
        c.rotate(Math.PI / 30);
      }
      c.font = `700 18px ${font}`;
      c.textAlign = "center";
      c.fillText("NOVA", 0, -40);
    });
    const face = mesh(new THREE.CircleGeometry(0.165, 48), new THREE.MeshStandardMaterial({ map: faceTex, roughness: 0.6 }), 0, 0, 0.012);
    const back = mesh(new THREE.CylinderGeometry(0.17, 0.17, 0.02, 48), frameBlack, 0, 0, 0.01);
    back.rotation.x = Math.PI / 2;
    const hand = (len, wid, color, z) => {
      const p = new THREE.Group();
      p.add(mesh(new THREE.BoxGeometry(wid, len, 0.002), new THREE.MeshStandardMaterial({ color, roughness: 0.5 }), 0, len / 2 - 0.015, 0));
      p.position.z = z;
      return p;
    };
    const hh = hand(0.09, 0.009, 0x111111, 0.016);
    const mh = hand(0.13, 0.006, 0x111111, 0.018);
    const sh = hand(0.14, 0.002, 0xc0281e, 0.02);
    g.add(back, face, rim, hh, mh, sh, mesh(new THREE.PlaneGeometry(0.33, 0.33), glassMat, 0, 0, 0.026));
    onWall(g, "front", -2.15, 2.6, 0.005);
    let last = -1;
    ticks.push(() => {
      const d = new Date();
      const s = d.getSeconds();
      if (s === last) return;
      last = s;
      const m = d.getMinutes() + s / 60;
      const hr = (d.getHours() % 12) + m / 60;
      // Seen from the front of the face, clockwise is a negative rotation about its z axis.
      sh.rotation.z = -(s / 60) * Math.PI * 2;
      mh.rotation.z = -(m / 60) * Math.PI * 2;
      hh.rotation.z = -(hr / 12) * Math.PI * 2;
    });
  }

  // ---------- Cork board with the set list (right wall, by the door) ----------
  {
    const tex = canvasTex(640, 480, (c, w, h) => {
      c.fillStyle = "#b98a57";
      c.fillRect(0, 0, w, h);
      for (let i = 0; i < 9000; i++) {
        c.fillStyle = rnd() < 0.5 ? "rgba(90,55,25,0.35)" : "rgba(240,205,150,0.25)";
        c.fillRect(rnd() * w, rnd() * h, 1 + rnd() * 2, 1 + rnd() * 2);
      }
      const pin = (x, y, col) => {
        c.fillStyle = col;
        c.beginPath();
        c.arc(x, y, 7, 0, Math.PI * 2);
        c.fill();
        c.fillStyle = "rgba(255,255,255,0.5)";
        c.beginPath();
        c.arc(x - 2, y - 2, 2.5, 0, Math.PI * 2);
        c.fill();
      };
      // Set list on white paper.
      c.save();
      c.translate(40, 34);
      c.rotate(-0.03);
      c.fillStyle = "#fbfaf5";
      c.fillRect(0, 0, 250, 400);
      c.fillStyle = "#1b1b1b";
      c.font = `700 26px ${font}`;
      c.fillText("SET LIST", 20, 42);
      c.font = "20px 'Marker Felt', 'Comic Sans MS', cursive";
      ["1. Night Drive", "2. Copper Sky", "3. Static Bloom", "4. Slow River", "5. Neon Chapel", "6. First Light", "  (encore)", "7. Velvet Static"]
        .forEach((s, i) => c.fillText(s, 20, 86 + i * 36));
      c.restore();
      pin(160, 40, "#d23a2a");
      // Sticky notes.
      for (const [x, y, r, col, lines] of [[320, 40, 0.05, "#ffe66b", ["Tune to", "Drop D", "for #4"]], [470, 60, -0.06, "#7fe3ff", ["Studio", "Fri 20:00"]], [340, 250, -0.02, "#ff9ec0", ["New strings!", "10-46"]]]) {
        c.save();
        c.translate(x, y);
        c.rotate(r);
        c.fillStyle = col;
        c.fillRect(0, 0, 130, 120);
        c.fillStyle = "#222";
        c.font = "20px 'Marker Felt', 'Comic Sans MS', cursive";
        lines.forEach((s, i) => c.fillText(s, 12, 36 + i * 28));
        c.restore();
        pin(x + 65, y + 8, "#2a6ad2");
      }
      // A polaroid of the studio's neon.
      c.save();
      c.translate(490, 250);
      c.rotate(0.07);
      c.fillStyle = "#f5f3ee";
      c.fillRect(0, 0, 120, 140);
      c.fillStyle = "#1a120d";
      c.fillRect(10, 10, 100, 96);
      c.fillStyle = "#ffcf8a";
      c.font = `700 13px ${font}`;
      c.fillText("NOVA GO", 30, 56);
      c.fillText("SONIC", 38, 72);
      c.restore();
      pin(550, 254, "#2ab04a");
    });
    const g = new THREE.Group();
    g.add(mesh(new RoundedBoxGeometry(0.56, 0.43, 0.025, 2, 0.006), new THREE.MeshStandardMaterial({ color: 0x5a3b26, roughness: 0.5 }), 0, 0, 0.012));
    g.add(mesh(new THREE.PlaneGeometry(0.52, 0.39), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.95 }), 0, 0, 0.026));
    onWall(g, "right", 2.86, 1.45, 0.005);
  }

  // ---------- Cable hanger with coiled cables (front wall, right of the door) ----------
  {
    const g = new THREE.Group();
    const wood = new THREE.MeshStandardMaterial({ color: 0x5a3b26, roughness: 0.5 });
    g.add(mesh(new RoundedBoxGeometry(0.36, 0.05, 0.03, 2, 0.008), wood, 0, 0, 0.015));
    const cols = [0x151515, 0xb3261e, 0x1e1e1e, 0xd9a21b];
    [-0.12, -0.04, 0.04, 0.12].forEach((x, i) => {
      g.add(mesh(new THREE.CylinderGeometry(0.006, 0.006, 0.07, 10), chrome, x, 0, 0.06).rotateX(Math.PI / 2));
      const coil = new THREE.Group();
      const mat = new THREE.MeshStandardMaterial({ color: cols[i], roughness: 0.55 });
      const r = 0.075 + (i % 2) * 0.015;
      // A few loops of slightly different size read as a coiled cable.
      for (let k = 0; k < 4; k++) {
        const t = mesh(new THREE.TorusGeometry(r - k * 0.004, 0.0045, 8, 40), mat, (k - 1.5) * 0.003, 0, 0);
        t.rotation.set(0.05 * k, Math.PI / 2 + 0.08 * (k - 1.5), 0);
        coil.add(t);
      }
      coil.position.set(x, -r + 0.005, 0.065);
      coil.rotation.y = Math.PI / 2;
      // Plug ends hanging out of the bottom.
      const plug = mesh(new THREE.CylinderGeometry(0.007, 0.007, 0.05, 10), chrome, x + 0.01, -2 * r - 0.01, 0.07);
      g.add(coil, plug);
    });
    shadow(g);
    onWall(g, "front", 3.12, 1.7, 0.005);
  }

  // ---------- Small round rug in front of the sofa (lounge corner) ----------
  {
    const tex = canvasTex(512, 512, (c, w, h) => {
      c.translate(w / 2, h / 2);
      const rings = ["#3a2a22", "#c9a56a", "#3a2a22", "#7a2f26", "#e3d6bd", "#7a2f26", "#3a2a22"];
      rings.forEach((col, i) => {
        c.fillStyle = col;
        c.beginPath();
        c.arc(0, 0, 250 - i * 34, 0, Math.PI * 2);
        c.fill();
      });
      // Woven texture.
      for (let i = 0; i < 14000; i++) {
        const a = rnd() * Math.PI * 2;
        const r = rnd() * 250;
        c.fillStyle = rnd() < 0.5 ? "rgba(0,0,0,0.12)" : "rgba(255,255,255,0.08)";
        c.fillRect(Math.cos(a) * r, Math.sin(a) * r, 2, 2);
      }
    });
    const rug = mesh(new THREE.CircleGeometry(0.62, 64), new THREE.MeshStandardMaterial({ map: tex, roughness: 1 }), 2.0, 0.004, 0.75);
    rug.rotation.x = -Math.PI / 2;
    rug.receiveShadow = true;
    scene.add(rug);
  }

  // ---------- RECORDING light over the door: on while Listen is on ----------
  {
    const tex = canvasTex(512, 128, () => {});
    let lit = null;
    const draw = () => {
      if (lit === audio.active) return;
      lit = audio.active;
      tex.userData.redraw((c, w, h) => {
        c.fillStyle = lit ? "#d81e16" : "#3a0d0c";
        c.fillRect(0, 0, w, h);
        c.fillStyle = lit ? "#fff3ee" : "#6b2a26";
        c.font = `900 76px ${font}`;
        c.textAlign = "center";
        if (lit) {
          c.shadowBlur = 18;
          c.shadowColor = "#fff";
        }
        c.fillText("RECORDING", w / 2, h * 0.75);
      });
    };
    const g = new THREE.Group();
    g.add(mesh(new THREE.BoxGeometry(0.62, 0.17, 0.06), frameBlack, 0, 0, 0.03));
    g.add(mesh(new THREE.PlaneGeometry(0.58, 0.14), new THREE.MeshBasicMaterial({ map: tex, toneMapped: false }), 0, 0, 0.061));
    onWall(g, "front", 2.35, 2.42, 0.005);
    const light = new THREE.PointLight(0xff2a1a, 0, 2.2, 2);
    light.position.set(2.35, 2.3, ROOM.maxZ - 0.35);
    scene.add(light);
    const sync = () => {
      draw();
      light.intensity = audio.active ? 1.0 : 0;
    };
    on("audio", sync);
    sync();
  }

  return {
    group: scene,
    tick(t, dt) {
      if (scene.visible) for (const f of ticks) f(t, dt);
    },
  };
}
