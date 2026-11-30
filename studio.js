// Studio dressing: a closed live room (front wall with control room glass, ceiling, acoustic treatment)
// and the other instruments: drum kit, bass guitar with a bass rig, stage piano, vocal mic, ceiling lights.
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

/**
 * Merges the static single-material meshes under `group` into one mesh per material (in the group's
 * frame), to cut draw calls. Multi-material, instanced and skinned meshes are left as they are.
 */
export function mergeStatic(group) {
  group.updateMatrixWorld(true);
  const inv = group.matrixWorld.clone().invert();
  const buckets = new Map();
  const merged = [];
  group.traverse((o) => {
    if (!o.isMesh || Array.isArray(o.material) || o.isInstancedMesh || o.isSkinnedMesh) return;
    const g = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone();
    for (const k of Object.keys(g.attributes)) if (!["position", "normal", "uv"].includes(k)) g.deleteAttribute(k);
    if (!g.attributes.normal) g.computeVertexNormals();
    if (!g.attributes.uv) g.setAttribute("uv", new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
    g.clearGroups();
    g.applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld));
    if (!buckets.has(o.material)) buckets.set(o.material, { geos: [], cast: false });
    const b = buckets.get(o.material);
    b.geos.push(g);
    b.cast ||= o.castShadow;
    merged.push(o);
  });
  for (const o of merged) o.removeFromParent();
  for (const [mat, { geos, cast }] of buckets) {
    const m = new THREE.Mesh(mergeGeometries(geos, false), mat);
    m.castShadow = cast;
    m.receiveShadow = true;
    group.add(m);
  }
  return group;
}

// ---------- Meshy models ----------
// Instruments generated with Meshy (assets/meshy/*.glb). Each one replaces the hand-built stand-in
// group it belongs to once loaded; if loading fails the stand-in simply stays.
const gltfCache = new Map();
function loadModel(url) {
  if (!gltfCache.has(url)) gltfCache.set(url, new GLTFLoader().loadAsync(url));
  return gltfCache.get(url);
}

/**
 * Loads a GLB, scales it to a real-world size, centres it on x/z with its base on y = 0 (or its
 * centre, with centerY) and swaps it in for the children of `group` (keeping the group's own
 * position and rotation).
 * - height / width: uniform scale to that height, or to that footprint along the longer side.
 * - size: non-uniform scale to exactly {x, y, z} (for flat panels and columns).
 * - rotY: turns the model inside the group first, for models that do not face +Z.
 * - tint: colour multiplier (linear) applied to cloned materials, to recolour one model per use.
 * @param {{ height?: number, width?: number, size?: {x: number, y: number, z: number}, rotY?: number,
 *   centerY?: boolean, tint?: THREE.Color, shadow?: (o: THREE.Object3D) => void }} fit
 */
// Generated models ship double sided, so their inner faces can show through as dark patches. A ray
// check (Nov 2026) found every model closed except the lamp shade and the plant leaves, so models are
// drawn front faces only unless doubleSided is set.
export async function useModel(group, url, { height, width, size: fitSize, rotY = 0, centerY = false, tint, shadow, doubleSided = false, castShadow = true } = {}) {
  try {
    const gltf = await loadModel(url);
    const inner = gltf.scene.clone(true);
    inner.rotation.y = rotY;
    // Wrapper so scaling happens in the group's axes, after the model's own turn.
    const model = new THREE.Group();
    model.userData.modelUrl = url; // lets debugging and checks tell the models apart
    model.add(inner);
    model.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(model);
    const size = box.getSize(new THREE.Vector3());
    if (fitSize) model.scale.set(fitSize.x / size.x, fitSize.y / size.y, fitSize.z / size.z);
    else model.scale.setScalar(height ? height / size.y : width ? width / Math.max(size.x, size.z) : 1);
    model.updateMatrixWorld(true);
    box.setFromObject(model);
    const c = box.getCenter(new THREE.Vector3());
    model.position.set(-c.x, centerY ? -c.y : -box.min.y, -c.z);
    model.traverse((o) => {
      if (!o.isMesh) return;
      // Generated meshes can carry zero-length normals; normalising them in the shader gives NaN
      // pixels, which the bloom pass smears into large black blocks. Point them up instead.
      const nrm = o.geometry.attributes.normal;
      if (nrm) {
        let fixed = 0;
        for (let i = 0; i < nrm.count; i++) {
          const x = nrm.getX(i);
          const y = nrm.getY(i);
          const z = nrm.getZ(i);
          if (!(x * x + y * y + z * z > 1e-8)) {
            nrm.setXYZ(i, 0, 1, 0);
            fixed++;
          }
        }
        if (fixed) nrm.needsUpdate = true;
      }
      o.castShadow = castShadow;
      o.receiveShadow = true;
      if (tint) {
        o.material = Array.isArray(o.material) ? o.material.map((m) => m.clone()) : o.material.clone();
        for (const m of [].concat(o.material)) m.color.multiply(tint);
      }
      if (!doubleSided) {
        o.material = Array.isArray(o.material) ? o.material.map((m) => m.clone()) : o.material.clone();
        for (const m of [].concat(o.material)) m.side = THREE.FrontSide;
      }
      for (const m of [].concat(o.material)) if (m && "envMapIntensity" in m) m.envMapIntensity = 0.8;
    });
    if (shadow) shadow(model);
    group.clear();
    group.add(model);
    return model;
  } catch (err) {
    console.warn("Meshy model not loaded, keeping the stand-in:", url, err);
    return null;
  }
}

/**
 * Edits a loaded model's vertices in the frame of `group` (its slot). `fn(pos)` receives each
 * position as a Vector3 in that frame and returns a Matrix4 to apply to it (or null to leave it);
 * normals get the matching rotation. Geometries are cloned first so the cached GLB stays intact.
 */
function reshape(group, model, fn) {
  group.updateMatrixWorld(true);
  const toGroup = new THREE.Matrix4();
  const fromGroup = new THREE.Matrix4();
  const v = new THREE.Vector3();
  const n = new THREE.Vector3();
  const nm = new THREE.Matrix3();
  const ginv = group.matrixWorld.clone().invert();
  model.traverse((o) => {
    if (!o.isMesh) return;
    o.geometry = o.geometry.clone();
    toGroup.multiplyMatrices(ginv, o.matrixWorld);
    fromGroup.copy(toGroup).invert();
    const pos = o.geometry.attributes.position;
    const nrm = o.geometry.attributes.normal;
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(toGroup);
      const m = fn(v.clone());
      if (!m) continue;
      v.applyMatrix4(m).applyMatrix4(fromGroup);
      pos.setXYZ(i, v.x, v.y, v.z);
      if (nrm) {
        n.fromBufferAttribute(nrm, i).transformDirection(toGroup);
        nm.setFromMatrix4(m);
        n.applyMatrix3(nm).transformDirection(fromGroup).normalize();
        nrm.setXYZ(i, n.x, n.y, n.z);
      }
    }
    pos.needsUpdate = true;
    if (nrm) nrm.needsUpdate = true;
    o.geometry.computeBoundingBox();
    o.geometry.computeBoundingSphere();
  });
}

// Inner room box (metres). The camera is kept inside it.
export const ROOM = { minX: -3.1, maxX: 3.4, minZ: -2.8, maxZ: 3.3, height: 3.1 };

export function buildStudio(scene, { M, canvasTex, shadow, applyPbr, pbr, mark }) {
  const add = (obj, cast = true) => {
    if (cast) shadow(obj);
    scene.add(obj);
    return obj;
  };
  const mesh = (geo, mat, x = 0, y = 0, z = 0) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    return m;
  };
  const rnd = (() => {
    let s = 7;
    return () => ((s = (s * 16807) % 2147483647) / 2147483647);
  })();

  // ---------- Materials ----------
  const fabricTex = (base) => canvasTex(256, 256, (g, w, h) => {
    g.fillStyle = `rgb(${base.join(",")})`;
    g.fillRect(0, 0, w, h);
    // Woven fabric: fine crossing threads plus a little noise.
    for (let y = 0; y < h; y += 2) {
      g.fillStyle = `rgba(255,255,255,${0.025 + (y % 4 ? 0.02 : 0)})`;
      g.fillRect(0, y, w, 1);
    }
    for (let x = 0; x < w; x += 2) {
      g.fillStyle = "rgba(0,0,0,0.05)";
      g.fillRect(x, 0, 1, h);
    }
    for (let i = 0; i < 3000; i++) {
      g.fillStyle = `rgba(${rnd() < 0.5 ? "0,0,0" : "255,255,255"},0.05)`;
      g.fillRect(rnd() * w, rnd() * h, 1, 1);
    }
  }, { repeat: [2, 2] });
  const FABRIC_RGB = { charcoal: [46, 47, 50], slate: [58, 66, 72], sand: [120, 104, 86], wine: [92, 30, 34] };
  const fabric = Object.fromEntries(Object.entries(FABRIC_RGB).map(([k, rgb]) => {
    const m = new THREE.MeshStandardMaterial({ map: fabricTex(rgb), roughness: 1 });
    // Multiplier that turns the Meshy panel's dark grey cloth (about sRGB 30, 31, 32) into this colour.
    const target = new THREE.Color().setRGB(rgb[0] / 255, rgb[1] / 255, rgb[2] / 255, THREE.SRGBColorSpace);
    const src = new THREE.Color().setRGB(30 / 255, 31 / 255, 32 / 255, THREE.SRGBColorSpace);
    const t = new THREE.Color(target.r / src.r, target.g / src.g, target.b / src.b);
    // Halfway towards a neutral multiplier: under the warm studio lights the full ratio reads too saturated.
    const lum = (t.r + t.g + t.b) / 3;
    m.userData.panelTint = new THREE.Color(lum, lum, lum).lerp(t, 0.5);
    return [k, m];
  }));
  const oak = new THREE.MeshStandardMaterial({ color: 0xb08a5e, roughness: 0.55 });
  const walnut = new THREE.MeshStandardMaterial({ color: 0x5a3b26, roughness: 0.5 });
  if (pbr) {
    applyPbr(oak, pbr("walnut", [1, 1]), { color: new THREE.Color(0xd9b48a) });
    applyPbr(walnut, pbr("walnut", [1, 1]), { color: new THREE.Color(0x8a6448) });
  }
  const paint = new THREE.MeshStandardMaterial({ color: 0x2b2a29, roughness: 0.92 });
  if (pbr) applyPbr(paint, pbr("plaster", [5, 2]), { color: new THREE.Color(0x3a3734) });
  const chrome = new THREE.MeshStandardMaterial({ color: 0xa9adb3, metalness: 1, roughness: 0.38 });
  const black = M.darkMetal;

  // ---------- Front wall with control room window, ceiling ----------
  {
    const W = ROOM.maxX - ROOM.minX;
    const cx = (ROOM.maxX + ROOM.minX) / 2;
    const front = new THREE.Group();
    // Wall pieces around the window opening (window: x -1.2..1.2, y 0.95..2.05).
    const wl = -1.2;
    const wr = 1.2;
    const wb = 0.95;
    const wt = 2.05;
    const piece = (x0, x1, y0, y1) => {
      const m = mesh(new THREE.PlaneGeometry(x1 - x0, y1 - y0), paint, (x0 + x1) / 2, (y0 + y1) / 2, ROOM.maxZ);
      m.rotation.y = Math.PI;
      m.receiveShadow = true;
      front.add(m);
    };
    piece(ROOM.minX, wl, 0, ROOM.height);
    piece(wr, ROOM.maxX, 0, ROOM.height);
    piece(wl, wr, 0, wb);
    piece(wl, wr, wt, ROOM.height);
    // Double glazing in front of the control room (decor.js).
    const glass = new THREE.MeshPhysicalMaterial({ color: 0x0b0f14, roughness: 0.05, metalness: 0, transmission: 0, transparent: true, opacity: 0.3, clearcoat: 1 });
    const pane = mesh(new THREE.PlaneGeometry(wr - wl, wt - wb), glass, 0, (wb + wt) / 2, ROOM.maxZ - 0.02);
    pane.rotation.y = Math.PI;
    front.add(pane); // the control room behind the glass is built in 3D in decor.js
    // Window frame.
    const fr = (w, h, x, y) => front.add(mesh(new THREE.BoxGeometry(w, h, 0.12), walnut, x, y, ROOM.maxZ - 0.03));
    fr(wr - wl + 0.12, 0.06, 0, wb - 0.03);
    fr(wr - wl + 0.12, 0.06, 0, wt + 0.03);
    fr(0.06, wt - wb, wl - 0.03, (wb + wt) / 2);
    fr(0.06, wt - wb, wr + 0.03, (wb + wt) / 2);
    // Heavy studio door on the right of the window.
    const door = mesh(new RoundedBoxGeometry(0.95, 2.1, 0.08, 2, 0.01), walnut, 2.35, 1.05, ROOM.maxZ - 0.04);
    const handle = mesh(new THREE.BoxGeometry(0.03, 0.3, 0.05), chrome, 1.98, 1.05, ROOM.maxZ - 0.11);
    const seal = mesh(new THREE.BoxGeometry(1.03, 2.16, 0.04), M.rubber, 2.35, 1.07, ROOM.maxZ - 0.01);
    front.add(seal, door, handle);
    scene.add(front);

    const ceiling = mesh(new THREE.PlaneGeometry(W + 1, ROOM.maxZ - ROOM.minZ + 1), new THREE.MeshStandardMaterial({ color: 0x141416, roughness: 0.95 }), cx, ROOM.height, (ROOM.maxZ + ROOM.minZ) / 2);
    ceiling.rotation.x = Math.PI / 2;
    scene.add(ceiling);
    // Acoustic clouds over the playing area.
    for (const [x, z] of [[-1.4, -1.5], [0.2, -1.5], [1.8, -1.5], [-0.6, 0.6], [1.0, 0.6]]) {
      scene.add(mesh(new RoundedBoxGeometry(1.3, 0.07, 1.0, 2, 0.02), fabric.charcoal, x, ROOM.height - 0.32, z));
      for (const [dx, dz] of [[-0.6, -0.45], [0.6, -0.45], [-0.6, 0.45], [0.6, 0.45]]) {
        scene.add(mesh(new THREE.CylinderGeometry(0.002, 0.002, 0.28, 4), chrome, x + dx, ROOM.height - 0.14, z + dz));
      }
    }
    // Skirting board.
    for (const [w, x, z, ry] of [[W, cx, ROOM.minZ + 0.01, 0], [ROOM.maxZ - ROOM.minZ, ROOM.minX + 0.01, 0.25, Math.PI / 2], [ROOM.maxZ - ROOM.minZ, ROOM.maxX - 0.01, 0.25, -Math.PI / 2]]) {
      const sk = mesh(new THREE.BoxGeometry(w, 0.09, 0.02), walnut, x, 0.045, z);
      sk.rotation.y = ry;
      scene.add(sk);
    }
  }

  // ---------- Acoustic treatment ----------
  // Fabric wrapped absorbers in timber frames.
  const panel = (w, h, mat, x, y, z, ry) => {
    const g = new THREE.Group();
    g.add(mesh(new RoundedBoxGeometry(w, h, 0.08, 2, 0.012), mat));
    const frameMat = walnut;
    g.add(mesh(new THREE.BoxGeometry(w + 0.02, 0.02, 0.09), frameMat, 0, h / 2 + 0.01, 0));
    g.add(mesh(new THREE.BoxGeometry(w + 0.02, 0.02, 0.09), frameMat, 0, -h / 2 - 0.01, 0));
    g.position.set(x, y, z);
    g.rotation.y = ry;
    useModel(g, "assets/meshy/panel.glb", { size: { x: w, y: h, z: 0.08 }, centerY: true, tint: mat.userData.panelTint, shadow });
    return add(g);
  };
  // Back wall: absorbers either side of a skyline diffuser behind the amps.
  for (const x of [-2.55, -1.85, 1.55, 2.25, 2.95]) panel(0.6, 1.2, x > 0 && x < 2 ? fabric.slate : fabric.charcoal, x, 1.65, ROOM.minZ + 0.05, 0);
  // Side walls.
  for (const z of [-0.2, 0.6, 1.4, 2.2]) panel(0.6, 1.2, fabric.charcoal, ROOM.minX + 0.05, 1.55, z, Math.PI / 2);
  for (const z of [-2.0, -0.2, 0.6, 1.4, 2.2]) panel(0.6, 1.2, z === 0.6 ? fabric.wine : fabric.slate, ROOM.maxX - 0.05, 1.55, z, -Math.PI / 2);
  // Front wall, beside the glass.
  for (const x of [-2.5, -1.8]) panel(0.6, 1.2, fabric.sand, x, 1.55, ROOM.maxZ - 0.05, Math.PI);

  // Skyline diffusers (Meshy): two units over the control room window, facing into the room.
  // (The back wall centre now carries the studio emblem, see scene.js.)
  for (const x of [-0.42, 0.42]) {
    const slot = new THREE.Group();
    slot.position.set(x, 2.6, ROOM.maxZ - 0.075);
    slot.rotation.y = Math.PI;
    add(slot);
    useModel(slot, "assets/meshy/diffuser.glb", { size: { x: 0.72, y: 0.72, z: 0.14 }, centerY: true, shadow });
  }
  // Corner bass traps (floor to ceiling).
  for (const [x, z, ry] of [[ROOM.minX, ROOM.minZ, 0], [ROOM.maxX, ROOM.minZ, -Math.PI / 2], [ROOM.minX, ROOM.maxZ, Math.PI / 2]]) {
    const s = new THREE.Shape();
    s.moveTo(0, 0);
    s.lineTo(0.55, 0);
    s.lineTo(0, 0.55);
    s.closePath();
    const trap = mesh(new THREE.ExtrudeGeometry(s, { depth: ROOM.height - 0.1, bevelEnabled: false }), fabric.charcoal, x, 0.05, z);
    trap.rotation.set(-Math.PI / 2, 0, ry);
    add(trap);
    const slot = new THREE.Group();
    slot.position.set(x + Math.sign(-x) * 0.26, 0, z + Math.sign(-z) * 0.26);
    add(slot);
    useModel(slot, "assets/meshy/trap.glb", { size: { x: 0.48, y: ROOM.height - 0.02, z: 0.48 }, shadow }).then((m) => {
      if (m) trap.removeFromParent();
    });
  }

  // ---------- Ceiling track lights ----------
  {
    const rail = mesh(new THREE.BoxGeometry(5.2, 0.03, 0.04), black, 0.15, ROOM.height - 0.02, -1.1);
    scene.add(rail);
    for (const x of [-2.2, -1.3, -0.4, 0.5, 1.4, 2.3]) {
      const can = new THREE.Group();
      can.add(mesh(new THREE.CylinderGeometry(0.045, 0.05, 0.14, 20), black, 0, -0.1, 0));
      const lens = mesh(new THREE.CircleGeometry(0.04, 20), new THREE.MeshBasicMaterial({ color: 0xffe2b8, toneMapped: false }), 0, -0.171, 0);
      lens.rotation.x = Math.PI / 2;
      can.add(lens, mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.05, 8), black, 0, -0.025, 0));
      can.position.set(x, ROOM.height - 0.02, -1.1);
      can.rotation.x = 0.35;
      scene.add(can);
    }
  }
  // Extra (shadowless) spots for the drums and the bass corner.
  const spot = (x, y, z, tx, ty, tz, intensity, angle) => {
    const s = new THREE.SpotLight(0xffd9a8, intensity, 7, angle, 0.7, 1.6);
    s.position.set(x, y, z);
    s.target.position.set(tx, ty, tz);
    scene.add(s, s.target);
  };
  spot(-2.0, ROOM.height - 0.1, -0.6, -2.05, 0.6, -1.75, 9, 0.6);
  spot(2.0, ROOM.height - 0.1, -1.0, 1.9, 0.6, -2.3, 12, 0.6);

  // ---------- Drum kit ----------
  const shellMat = new THREE.MeshPhysicalMaterial({ color: 0x4a0d12, metalness: 0.35, roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.08 });
  const headMat = new THREE.MeshStandardMaterial({ color: 0xece6d6, roughness: 0.75, side: THREE.DoubleSide });
  const cymbalMat = new THREE.MeshStandardMaterial({
    color: 0xc79a4a, metalness: 1, roughness: 0.3, side: THREE.DoubleSide,
    map: canvasTex(64, 512, (g, w, h) => {
      for (let y = 0; y < h; y++) {
        const v = 200 + Math.sin(y * 1.7) * 30 + rnd() * 20;
        g.fillStyle = `rgb(${v},${v * 0.92},${v * 0.75})`;
        g.fillRect(0, y, w, 1);
      }
    }),
  });

  // Drum along local +Y: shell, two heads, hoops and lugs.
  function drum(r, depth, { lugs = 8, shell = shellMat, front } = {}) {
    const g = new THREE.Group();
    g.add(mesh(new THREE.CylinderGeometry(r, r, depth, 48, 1, true), shell));
    for (const s of [-1, 1]) {
      const head = mesh(new THREE.CircleGeometry(r, 48), s > 0 || !front ? headMat : front, 0, (s * depth) / 2, 0);
      head.rotation.x = -s * Math.PI / 2;
      const hoop = mesh(new THREE.TorusGeometry(r + 0.004, 0.005, 8, 56), chrome, 0, (s * depth) / 2, 0);
      hoop.rotation.x = Math.PI / 2;
      g.add(head, hoop);
    }
    for (let i = 0; i < lugs; i++) {
      const a = (i / lugs) * Math.PI * 2;
      const lug = mesh(new RoundedBoxGeometry(0.014, Math.min(0.07, depth * 0.4), 0.014, 1, 0.005), chrome, Math.cos(a) * (r + 0.008), 0, Math.sin(a) * (r + 0.008));
      const rod = mesh(new THREE.CylinderGeometry(0.0025, 0.0025, depth * 0.96, 6), chrome, Math.cos(a) * (r + 0.012), 0, Math.sin(a) * (r + 0.012));
      g.add(lug, rod);
    }
    return g;
  }
  function cymbal(r) {
    const pts = [];
    for (let i = 0; i <= 24; i++) {
      const t = i / 24;
      const x = 0.004 + t * r;
      const bell = t < 0.18 ? 0.028 * Math.cos((t / 0.18) * Math.PI * 0.5) : 0;
      pts.push(new THREE.Vector2(x, bell + (1 - t) * 0.012));
    }
    return mesh(new THREE.LatheGeometry(pts, 64), cymbalMat);
  }
  function tripod(h, spread = 0.28) {
    const g = new THREE.Group();
    g.add(mesh(new THREE.CylinderGeometry(0.009, 0.011, h, 10), chrome, 0, h / 2, 0));
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2;
      const leg = mesh(new THREE.CylinderGeometry(0.007, 0.007, spread * 1.2, 8), chrome, Math.cos(a) * spread * 0.45, spread * 0.32, Math.sin(a) * spread * 0.45);
      leg.rotation.set(Math.sin(a) * 1.0, 0, -Math.cos(a) * 1.0);
      g.add(leg);
    }
    return g;
  }
  {
    const kit = new THREE.Group();
    // Drum rug.
    const drumRug = mesh(new THREE.PlaneGeometry(1.9, 1.7), new THREE.MeshStandardMaterial({ color: 0x24201d, roughness: 1 }), 0, 0.006, -0.15);
    drumRug.rotation.x = -Math.PI / 2;
    drumRug.receiveShadow = true;
    if (pbr) applyPbr(drumRug.material, pbr("rug", [3, 3], { color: false }), { color: new THREE.Color(0x2c2622) });
    kit.add(drumRug);
    // Owner's mark for the kick's front head: GitHub logo over the username, in ink on the white head.
    const GITHUB_MARK = "M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12";
    const drawHeadArt = (g, w, h, ink) => {
      g.fillStyle = ink;
      const size = w * 0.36;
      g.save();
      g.translate(w / 2 - size / 2, h * 0.15);
      g.scale(size / 24, size / 24);
      g.fill(new Path2D(GITHUB_MARK));
      g.restore();
      g.font = `600 ${Math.round(w * 0.105)}px Futura, 'Avenir Next', sans-serif`;
      g.textAlign = "center";
      g.textBaseline = "alphabetic";
      g.fillText("/ofurkancoban", w / 2, h * 0.7);
    };
    // Kick with a logo front head and a port hole (stand-in until the Meshy kit loads).
    const frontHead = new THREE.MeshStandardMaterial({
      side: THREE.DoubleSide, roughness: 0.6,
      map: canvasTex(1024, 1024, (g, w, h) => {
        g.fillStyle = "#101012";
        g.fillRect(0, 0, w, h);
        drawHeadArt(g, w, h, "#e9e1cf");
        g.fillStyle = "#000";
        g.beginPath();
        g.arc(w * 0.68, h * 0.8, 80, 0, Math.PI * 2);
        g.fill();
      }),
    });
    const kick = drum(0.28, 0.42, { lugs: 10, front: frontHead });
    kick.rotation.x = -Math.PI / 2; // axis along +Z, logo head facing the room
    kick.position.set(0, 0.29, 0.05);
    kit.add(kick);
    for (const s of [-1, 1]) {
      const spur = mesh(new THREE.CylinderGeometry(0.006, 0.006, 0.3, 8), chrome, s * 0.27, 0.12, 0.2);
      spur.rotation.z = s * 0.6;
      kit.add(spur);
    }
    // Pedal.
    kit.add(mesh(new THREE.BoxGeometry(0.08, 0.015, 0.26), black, 0, 0.02, -0.26));
    kit.add(mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.05, 12), black, 0, 0.33, -0.18));
    // Rack toms on the kick mount, tilted towards the drummer.
    for (const [x, r, d] of [[-0.15, 0.125, 0.2], [0.16, 0.14, 0.22]]) {
      const t = drum(r, d, { lugs: 6 });
      t.position.set(x, 0.78, 0.02);
      t.rotation.set(-0.45, 0, x * 0.6);
      kit.add(t);
    }
    kit.add(mesh(new THREE.CylinderGeometry(0.01, 0.01, 0.2, 8), chrome, 0, 0.62, 0.05));
    // Floor tom on three legs.
    const ft = drum(0.18, 0.36, { lugs: 8 });
    ft.position.set(0.45, 0.47, -0.32);
    kit.add(ft);
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2 + 0.3;
      kit.add(mesh(new THREE.CylinderGeometry(0.006, 0.006, 0.5, 8), chrome, 0.45 + Math.cos(a) * 0.2, 0.25, -0.32 + Math.sin(a) * 0.2));
    }
    // Snare: steel shell on a basket stand.
    const sn = drum(0.178, 0.14, { lugs: 10, shell: chrome });
    sn.position.set(-0.32, 0.64, -0.34);
    sn.rotation.set(0.08, 0, 0.1);
    const snStand = tripod(0.56, 0.32);
    snStand.position.set(-0.32, 0, -0.34);
    kit.add(sn, snStand);
    // Hi-hat.
    const hh = tripod(0.95, 0.34);
    hh.position.set(-0.62, 0, -0.22);
    const hhTop = cymbal(0.178);
    hhTop.position.set(-0.62, 0.93, -0.22);
    const hhBot = cymbal(0.178);
    hhBot.rotation.x = Math.PI;
    hhBot.position.set(-0.62, 0.915, -0.22);
    kit.add(hh, hhTop, hhBot, mesh(new THREE.BoxGeometry(0.1, 0.015, 0.25), black, -0.62, 0.02, -0.4));
    // Crash and ride on boom stands.
    for (const [x, z, y, r, tilt] of [[-0.48, 0.25, 1.38, 0.23, 0.3], [0.72, 0.05, 1.18, 0.27, -0.25]]) {
      const st = tripod(y - 0.15, 0.36);
      st.position.set(x * 1.1, 0, z + 0.1);
      const boom = mesh(new THREE.CylinderGeometry(0.007, 0.007, 0.3, 8), chrome, x, y - 0.1, z);
      boom.rotation.z = tilt * 2;
      const c = cymbal(r);
      c.position.set(x, y, z);
      c.rotation.set(-0.2, 0, tilt);
      kit.add(st, boom, c);
    }
    // Throne.
    const throne = tripod(0.46, 0.3);
    throne.position.set(0.02, 0, -0.62);
    kit.add(throne, mesh(new THREE.CylinderGeometry(0.17, 0.16, 0.09, 32), new THREE.MeshStandardMaterial({ color: 0x141414, roughness: 0.9 }), 0.02, 0.5, -0.62));
    // Along the left wall, facing the room and slightly towards the front (the Meshy kit is wide).
    kit.position.set(-2.12, 0, -1.42);
    kit.rotation.y = 1.35;
    add(kit);
    useModel(kit, "assets/meshy/drums.glb", { height: 1.4, shadow }).then((model) => {
      if (!model) return;
      // The Meshy kit's front head is plain white and part of one baked mesh, so the art is a thin
      // printed disc on it. Centre and facing measured on the head, in kit space.
      const centre = new THREE.Vector3(0.122, 0.375, 0.685);
      const normal = new THREE.Vector3(0, 0, 1); // head radius about 0.3 m
      const art = new THREE.Mesh(new THREE.CircleGeometry(0.28, 64), new THREE.MeshStandardMaterial({
        map: canvasTex(1024, 1024, (g, w, h) => drawHeadArt(g, w, h, "#17171b")),
        transparent: true, roughness: 0.55, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2,
      }));
      art.position.copy(centre).addScaledVector(normal, 0.004);
      kit.add(art);
      kit.updateMatrixWorld(true);
      art.lookAt(kit.localToWorld(centre.clone().addScaledVector(normal, 1)));
      art.receiveShadow = true;
      // Clicking the head opens the GitHub profile in a new tab.
      mark?.(art, { type: "link", url: "https://github.com/ofurkancoban", label: "github.com/ofurkancoban · click to open in a new tab" });
    });
  }

  // ---------- Bass rig and bass guitar ----------
  {
    const rig = new THREE.Group();
    const tolex = M.tolex;
    rig.add(mesh(new RoundedBoxGeometry(0.62, 0.66, 0.42, 3, 0.015), tolex, 0, 0.36, 0));
    const grill = mesh(new THREE.PlaneGeometry(0.56, 0.58), new THREE.MeshStandardMaterial({
      roughness: 0.95,
      map: canvasTex(512, 512, (g, w, h) => {
        g.fillStyle = "#1a1a1b";
        g.fillRect(0, 0, w, h);
        for (let y = 0; y < h; y += 3) {
          g.fillStyle = "rgba(255,255,255,0.05)";
          g.fillRect(0, y, w, 1);
        }
        g.strokeStyle = "rgba(0,0,0,0.5)";
        g.lineWidth = 6;
        for (const [x, y] of [[0.28, 0.28], [0.72, 0.28], [0.28, 0.72], [0.72, 0.72]]) {
          g.beginPath();
          g.arc(x * w, y * h, 100, 0, Math.PI * 2);
          g.stroke();
        }
        g.fillStyle = "#cfd3d8";
        g.font = "800 34px Futura, sans-serif";
        g.textAlign = "center";
        g.fillText("BASS 410", w / 2, h - 18);
      }),
    }), 0, 0.37, 0.211);
    rig.add(grill);
    for (const s of [-1, 1]) rig.add(mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.03, 16), M.rubber, s * 0.25, 0.015, 0.15), mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.03, 16), M.rubber, s * 0.25, 0.015, -0.15));
    // Head with a silver faceplate.
    rig.add(mesh(new RoundedBoxGeometry(0.62, 0.2, 0.3, 3, 0.012), tolex, 0, 0.8, -0.03));
    const face = mesh(new THREE.PlaneGeometry(0.58, 0.1), new THREE.MeshStandardMaterial({
      metalness: 0.8, roughness: 0.35,
      map: canvasTex(1024, 180, (g, w, h) => {
        g.fillStyle = "#b9bec4";
        g.fillRect(0, 0, w, h);
        g.fillStyle = "#16181b";
        g.font = "800 44px Futura, sans-serif";
        g.fillText("BASS 400", 40, 60);
        g.font = "600 20px Futura, sans-serif";
        ["GAIN", "BASS", "LO MID", "HI MID", "TREBLE", "MASTER"].forEach((t, i) => g.fillText(t, 330 + i * 110, 160));
      }),
    }), 0, 0.8, 0.121);
    rig.add(face);
    for (let i = 0; i < 6; i++) rig.add(mesh(new THREE.CylinderGeometry(0.011, 0.012, 0.016, 20), M.blackPlastic, -0.1 + i * 0.062, 0.795, 0.13).rotateX(Math.PI / 2));
    rig.position.set(1.55, 0, -2.45);
    rig.rotation.y = -0.12;
    add(rig);
    useModel(rig, "assets/meshy/bassamp.glb", { height: 1.3, shadow });

    // Precision style bass on an A-frame stand.
    const bass = new THREE.Group();
    const s = new THREE.Shape();
    // Offset double cutaway body, in metres (origin at the bottom centre).
    s.moveTo(0, 0);
    s.bezierCurveTo(0.17, 0, 0.21, 0.1, 0.19, 0.2);
    s.bezierCurveTo(0.17, 0.27, 0.12, 0.27, 0.13, 0.33);
    s.bezierCurveTo(0.14, 0.4, 0.12, 0.47, 0.07, 0.46);
    s.bezierCurveTo(0.05, 0.43, 0.04, 0.38, 0.03, 0.37);
    s.lineTo(-0.03, 0.37);
    s.bezierCurveTo(-0.05, 0.41, -0.08, 0.5, -0.12, 0.49);
    s.bezierCurveTo(-0.17, 0.46, -0.15, 0.38, -0.15, 0.33);
    s.bezierCurveTo(-0.15, 0.27, -0.21, 0.24, -0.2, 0.15);
    s.bezierCurveTo(-0.19, 0.04, -0.12, 0, 0, 0);
    const burst = canvasTex(512, 512, (g, w, h) => {
      const gr = g.createRadialGradient(w / 2, h * 0.55, 20, w / 2, h * 0.55, w * 0.55);
      gr.addColorStop(0, "#f0b44a");
      gr.addColorStop(0.45, "#c0601a");
      gr.addColorStop(0.75, "#5a1a0a");
      gr.addColorStop(1, "#120604");
      g.fillStyle = gr;
      g.fillRect(0, 0, w, h);
    });
    burst.repeat.set(1 / 0.44, 1 / 0.52);
    burst.offset.set(0.5, 0.02);
    const bodyMat = new THREE.MeshPhysicalMaterial({ map: burst, roughness: 0.25, clearcoat: 1, clearcoatRoughness: 0.05 });
    const sideMat = new THREE.MeshPhysicalMaterial({ color: 0x2a0c05, roughness: 0.3, clearcoat: 1 });
    const body = new THREE.Mesh(new THREE.ExtrudeGeometry(s, { depth: 0.04, bevelEnabled: true, bevelThickness: 0.004, bevelSize: 0.004, bevelSegments: 3, curveSegments: 24 }), [bodyMat, sideMat]);
    bass.add(body);
    // Pickguard, split pickup, bridge, knobs.
    const pg = new THREE.Shape();
    pg.moveTo(-0.1, 0.12);
    pg.bezierCurveTo(-0.15, 0.2, -0.13, 0.33, -0.05, 0.38);
    pg.lineTo(0.03, 0.38);
    pg.bezierCurveTo(0.07, 0.3, 0.05, 0.22, 0.02, 0.16);
    pg.closePath();
    bass.add(mesh(new THREE.ShapeGeometry(pg), new THREE.MeshStandardMaterial({ color: 0x1a120e, roughness: 0.3, side: THREE.DoubleSide }), 0, 0, 0.0445));
    bass.add(mesh(new THREE.BoxGeometry(0.035, 0.018, 0.008), M.blackPlastic, -0.025, 0.265, 0.048), mesh(new THREE.BoxGeometry(0.035, 0.018, 0.008), M.blackPlastic, 0.012, 0.25, 0.048));
    bass.add(mesh(new THREE.BoxGeometry(0.07, 0.05, 0.008), chrome, 0, 0.1, 0.048));
    for (const [x, y] of [[0.09, 0.14], [0.11, 0.18]]) bass.add(mesh(new THREE.CylinderGeometry(0.01, 0.011, 0.016, 16), chrome, x, y, 0.052).rotateX(Math.PI / 2));
    // Maple neck with a rosewood board, 20 frets, headstock and four tuners.
    const neckLen = 0.64;
    bass.add(mesh(new THREE.BoxGeometry(0.048, neckLen, 0.022), new THREE.MeshStandardMaterial({ color: 0xd9b27a, roughness: 0.5 }), 0, 0.37 + neckLen / 2, 0.03));
    bass.add(mesh(new THREE.BoxGeometry(0.046, neckLen - 0.02, 0.005), new THREE.MeshStandardMaterial({ color: 0x2a1810, roughness: 0.6 }), 0, 0.37 + neckLen / 2 - 0.01, 0.043));
    for (let i = 1; i <= 20; i++) {
      const y = 0.37 + neckLen - 0.86 * (1 - Math.pow(2, -i / 12));
      if (y < 0.38) break;
      bass.add(mesh(new THREE.BoxGeometry(0.046, 0.0016, 0.0015), M.nickel, 0, y, 0.0465));
    }
    bass.add(mesh(new RoundedBoxGeometry(0.075, 0.18, 0.016, 2, 0.006), new THREE.MeshStandardMaterial({ color: 0xd9b27a, roughness: 0.5 }), 0.012, 0.37 + neckLen + 0.09, 0.03));
    for (let i = 0; i < 4; i++) {
      bass.add(mesh(new THREE.CylinderGeometry(0.007, 0.007, 0.02, 10), chrome, -0.02, 0.37 + neckLen + 0.03 + i * 0.04, 0.047).rotateX(Math.PI / 2));
      bass.add(mesh(new THREE.BoxGeometry(0.03, 0.02, 0.004), chrome, -0.048, 0.37 + neckLen + 0.03 + i * 0.04, 0.02));
    }
    for (let i = 0; i < 4; i++) {
      const x = -0.0135 + i * 0.009;
      bass.add(mesh(new THREE.CylinderGeometry(0.0006 + (3 - i) * 0.0002, 0.0006 + (3 - i) * 0.0002, neckLen + 0.27, 5), M.nickel, x, 0.1 + (neckLen + 0.27) / 2, 0.05));
    }
    // A-frame stand.
    const stand = new THREE.Group();
    for (const s2 of [-1, 1]) {
      const leg = mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.62, 8), black, s2 * 0.12, 0.3, 0);
      leg.rotation.z = s2 * 0.35;
      const back = mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.62, 8), black, s2 * 0.12, 0.3, -0.22);
      back.rotation.set(-0.35, 0, s2 * 0.35);
      stand.add(leg, back);
    }
    stand.add(mesh(new THREE.BoxGeometry(0.34, 0.03, 0.06), M.rubber, 0, 0.12, 0.04));
    bass.position.set(0, 0.13, 0.04);
    bass.rotation.x = -0.25;
    const holder = new THREE.Group();
    holder.add(stand, bass);
    holder.position.set(1.08, 0, -1.95);
    holder.rotation.y = -0.25;
    add(holder);
    useModel(holder, "assets/meshy/bass.glb", { height: 1.22, shadow });
  }

  // ---------- Stage piano on an X stand ----------
  {
    const keys = canvasTex(2048, 160, (g, w, h) => {
      const n = 52;
      const kw = w / n;
      g.fillStyle = "#f4f1ea";
      g.fillRect(0, 0, w, h);
      g.strokeStyle = "#9a958c";
      for (let i = 0; i <= n; i++) {
        g.beginPath();
        g.moveTo(i * kw, 0);
        g.lineTo(i * kw, h);
        g.stroke();
      }
      g.fillStyle = "#121212";
      for (let i = 0; i < n - 1; i++) {
        const deg = (i + 5) % 7; // start on A
        if (deg === 2 || deg === 6) continue;
        g.fillRect((i + 1) * kw - kw * 0.3, 0, kw * 0.6, h * 0.62);
      }
    });
    const kb = new THREE.Group();
    kb.add(mesh(new RoundedBoxGeometry(1.34, 0.11, 0.36, 3, 0.02), new THREE.MeshStandardMaterial({ color: 0x8a1414, roughness: 0.4, metalness: 0.2 }), 0, 0.05, 0));
    const keyTop = mesh(new THREE.PlaneGeometry(1.22, 0.15), new THREE.MeshStandardMaterial({ map: keys, roughness: 0.35 }), 0, 0.106, 0.09);
    keyTop.rotation.x = -Math.PI / 2;
    kb.add(keyTop, mesh(new THREE.BoxGeometry(1.24, 0.004, 0.02), M.blackPlastic, 0, 0.108, 0.005));
    for (let i = 0; i < 8; i++) kb.add(mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.01, 12), M.blackPlastic, -0.5 + i * 0.04, 0.11, -0.1));
    kb.position.y = 0.76;
    const xs = new THREE.Group();
    for (const s of [-1, 1]) {
      for (const sx of [-0.45, 0.45]) {
        const bar = mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.9, 10), black, sx, 0.38, 0);
        bar.rotation.x = s * 0.7;
        xs.add(bar);
      }
    }
    const piano = new THREE.Group();
    piano.add(kb, xs);
    piano.position.set(-2.55, 0, 0.55);
    piano.rotation.y = Math.PI / 2;
    add(piano);
    useModel(piano, "assets/meshy/piano.glb", { width: 1.34, shadow }).then((m) => {
      if (!m) return;
      // The generated keyboard came tipped about 28 degrees towards the player and sat too low on a
      // short stand. Stretch the X stand (below 0.42 m) to a real height and level the instrument on it.
      const split = 0.42;
      const stretch = 1.55;
      const tilt = new THREE.Matrix4().makeRotationX(-0.49);
      const pivot = new THREE.Vector3(0, split, -0.03);
      const level = new THREE.Matrix4().makeTranslation(pivot.x, pivot.y, pivot.z).multiply(tilt)
        .multiply(new THREE.Matrix4().makeTranslation(-pivot.x, -pivot.y, -pivot.z));
      // First pass: where the levelled body ends up, to seat it on top of the stretched stand.
      let bodyMin = Infinity;
      let standTop = 0;
      m.updateMatrixWorld(true);
      reshape(piano, m, (p) => {
        if (p.y < split) standTop = Math.max(standTop, p.y * stretch);
        else bodyMin = Math.min(bodyMin, p.clone().applyMatrix4(level).y);
        return null;
      });
      const lift = new THREE.Matrix4().makeTranslation(0, standTop - bodyMin, 0).multiply(level);
      const stand = new THREE.Matrix4().makeScale(1, stretch, 1);
      reshape(piano, m, (p) => (p.y < split ? stand : lift));
    });
  }

  // ---------- Vocal booth corner: condenser mic with pop filter ----------
  {
    const vm = new THREE.Group();
    const st = tripod(1.25, 0.38);
    const boom = mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.7, 8), black, 0.2, 1.38, 0);
    boom.rotation.z = Math.PI / 2 - 0.35;
    const micBody = mesh(new THREE.CylinderGeometry(0.026, 0.024, 0.16, 24), new THREE.MeshStandardMaterial({ color: 0xc9b58a, metalness: 1, roughness: 0.3 }), 0.5, 1.42, 0);
    const grille = mesh(new THREE.SphereGeometry(0.027, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0xd8d8d8, metalness: 1, roughness: 0.5, wireframe: false }), 0.5, 1.5, 0);
    const shock = mesh(new THREE.TorusGeometry(0.05, 0.004, 8, 32), black, 0.5, 1.42, 0);
    shock.rotation.x = Math.PI / 2;
    const pop = mesh(new THREE.CircleGeometry(0.075, 32), new THREE.MeshStandardMaterial({ color: 0x111111, transparent: true, opacity: 0.55, side: THREE.DoubleSide }), 0.5, 1.45, 0.14);
    const popRing = mesh(new THREE.TorusGeometry(0.075, 0.004, 8, 40), black, 0.5, 1.45, 0.14);
    vm.add(st, boom, micBody, grille, shock, pop, popRing);
    // Headphones hanging from the stand.
    const hp = new THREE.Group();
    const band = mesh(new THREE.TorusGeometry(0.085, 0.008, 8, 32, Math.PI), M.blackPlastic);
    hp.add(band);
    for (const s of [-1, 1]) hp.add(mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.03, 24), M.blackPlastic, s * 0.085, -0.01, 0).rotateZ(Math.PI / 2));
    hp.position.set(0.0, 1.05, 0.03);
    vm.add(hp);
    vm.position.set(-1.6, 0, 1.0);
    vm.rotation.y = 2.4;
    add(vm);
    useModel(vm, "assets/meshy/mic.glb", { height: 1.75, shadow });
  }

  // ---------- Furniture and decor (Meshy) ----------
  // Each piece is an empty slot until its model arrives; [url, fit, x, z, rotY, y?].
  const furniture = [
    // Lounge corner along the right wall, in front of the door.
    ["assets/meshy/sofa.glb", { width: 1.75 }, 2.92, 0.75, -Math.PI / 2],
    ["assets/meshy/table.glb", { width: 1.0 }, 2.05, 0.75, Math.PI / 2],
    ["assets/meshy/lamp.glb", { height: 1.6, doubleSided: true }, 3.08, 1.95, 0],
    // Producer chair in front of the mixing desk (desk at (1.85, -1.35), turned -0.5).
    ["assets/meshy/chair.glb", { height: 1.15 }, 1.52, -0.68, Math.PI - 0.5],
    // Plants: front left corner and beside the door.
    ["assets/meshy/plant.glb", { height: 1.45, doubleSided: true }, -2.65, 2.0, 0.4],
    ["assets/meshy/plant.glb", { height: 1.2, doubleSided: true }, 1.5, 2.95, 1.9],
    // Road case parked by the right wall.
    ["assets/meshy/case.glb", { height: 0.9 }, 3.02, -1.55, -Math.PI / 2],
    // The four models below are high poly (hundreds of thousands of triangles): they do not cast
    // shadows, which would draw them twice more every time the shadows update.
    // Record cabinet with a turntable, against the right wall under the record wall.
    ["assets/meshy/recordcabinet.glb", { width: 0.95, castShadow: false }, 3.15, -0.64, -Math.PI / 2],
    // Vintage amp head on two cabinets, beside the clean combo (left of the hanging guitars).
    ["assets/meshy/ampstack.glb", { height: 1.15, castShadow: false }, -1.8, -2.45, 0.1],
    // Spare effect pedals lined up on top of the road case (case top at about 0.9 m).
    ["assets/meshy/pedals.glb", { width: 0.62, castShadow: false }, 3.02, -1.55, -Math.PI / 2, 0.9],
    // Pouf right of the coffee table, in front of the floor lamp.
    ["assets/meshy/pouf.glb", { width: 0.55, castShadow: false }, 2.55, 1.98, 0.3],
  ];
  // ---------- Acoustic guitar on a wall hanger ----------
  // Built in code (the generated model got the sound hole, pickguard and strings wrong).
  // Dreadnought proportions, origin at the bottom centre of the body, back of the body at z = 0.02.
  {
    const ag = new THREE.Group();
    const D = 0.1; // body depth
    const z0 = 0.02;
    const top = z0 + D;
    // Right half of the outline (x, y), bottom to neck joint; mirrored for the left half.
    const half = [[0.09, 0.012], [0.165, 0.06], [0.195, 0.15], [0.183, 0.235], [0.142, 0.295], [0.136, 0.325],
      [0.146, 0.375], [0.14, 0.435], [0.11, 0.482], [0.05, 0.505]];
    const outline = [[0, 0], ...half, [0, 0.509], ...half.slice().reverse().map(([x, y]) => [-x, y])];
    const shape = new THREE.Shape();
    shape.moveTo(0, 0);
    shape.splineThru(outline.slice(1).concat([[0, 0]]).map(([x, y]) => new THREE.Vector2(x, y)));
    // Spruce top: grain, binding, sound hole with rosette, tortoise pickguard. Canvas covers x -0.2..0.2, y 0..0.52.
    const W = 1024;
    const H = 1331;
    const px = (x, y) => [(x / 0.4 + 0.5) * W, (1 - y / 0.52) * H];
    const SH = { x: 0, y: 0.33, r: 0.05 };
    const topTex = canvasTex(W, H, (g) => {
      g.fillStyle = "#e0b46e";
      g.fillRect(0, 0, W, H);
      for (let x = 0; x < W; x += 3) {
        g.fillStyle = `rgba(150,95,40,${0.04 + rnd() * 0.08})`;
        g.fillRect(x, 0, 1 + rnd() * 1.5, H);
      }
      // Binding along the outline.
      g.beginPath();
      outline.forEach(([x, y], i) => (i ? g.lineTo(...px(x, y)) : g.moveTo(...px(x, y))));
      g.closePath();
      g.lineWidth = 14;
      g.strokeStyle = "#f2e6cc";
      g.stroke();
      g.lineWidth = 4;
      g.strokeStyle = "#2a160c";
      g.stroke();
      const [cx, cy] = px(SH.x, SH.y);
      const r = (m) => (m / 0.4) * W;
      // Rosette rings, then the hole.
      for (const [rad, col, lw] of [[0.068, "#2a160c", 5], [0.064, "#7fb8b0", 9], [0.0605, "#e8d9b8", 3], [0.058, "#2a160c", 4], [0.0545, "#2a160c", 3]]) {
        g.beginPath();
        g.arc(cx, cy, r(rad), 0, Math.PI * 2);
        g.lineWidth = lw;
        g.strokeStyle = col;
        g.stroke();
      }
      g.beginPath();
      g.arc(cx, cy, r(SH.r), 0, Math.PI * 2);
      g.fillStyle = "#0b0604";
      g.fill();
      // Pickguard: teardrop hugging the treble side of the rosette, reaching down towards the bridge.
      g.beginPath();
      g.moveTo(...px(0.072, 0.352));
      g.bezierCurveTo(...px(0.112, 0.33), ...px(0.13, 0.27), ...px(0.105, 0.232));
      g.bezierCurveTo(...px(0.08, 0.2), ...px(0.03, 0.215), ...px(0.03, 0.262));
      g.bezierCurveTo(...px(0.058, 0.272), ...px(0.074, 0.3), ...px(0.072, 0.352));
      g.closePath();
      const tg = g.createLinearGradient(...px(0.03, 0.22), ...px(0.12, 0.34));
      tg.addColorStop(0, "#3a1508");
      tg.addColorStop(0.5, "#5e2410");
      tg.addColorStop(1, "#2a0e05");
      g.fillStyle = tg;
      g.fill();
    });
    topTex.repeat.set(1 / 0.4, 1 / 0.52);
    topTex.offset.set(0.5, 0);
    const topMat = new THREE.MeshPhysicalMaterial({ map: topTex, roughness: 0.35, clearcoat: 1, clearcoatRoughness: 0.08 });
    const mahogany = new THREE.MeshPhysicalMaterial({ color: 0x4a1f0e, roughness: 0.35, clearcoat: 1, clearcoatRoughness: 0.1 });
    const rosewood = new THREE.MeshStandardMaterial({ color: 0x24140c, roughness: 0.6 });
    const bone = new THREE.MeshStandardMaterial({ color: 0xf1ead8, roughness: 0.4 });
    const body = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: D, bevelEnabled: true, bevelThickness: 0.004, bevelSize: 0.004, bevelSegments: 3, curveSegments: 20 }), [topMat, mahogany]);
    body.position.z = z0;
    ag.add(body);
    // Dark cavity seen through the sound hole.
    ag.add(mesh(new THREE.CircleGeometry(SH.r * 0.98, 40), new THREE.MeshBasicMaterial({ color: 0x050302 }), SH.x, SH.y, top + 0.0045));
    // Bridge with saddle and pins.
    const scale = 0.645;
    const yNut = 0.49 + scale * (1 - Math.pow(2, -14 / 12)); // 14th fret at the body joint
    const ySaddle = yNut - scale;
    ag.add(mesh(new RoundedBoxGeometry(0.15, 0.032, 0.009, 2, 0.003), rosewood, 0, ySaddle - 0.006, top + 0.008));
    ag.add(mesh(new THREE.BoxGeometry(0.075, 0.003, 0.004), bone, 0, ySaddle, top + 0.014));
    for (let i = 0; i < 6; i++) ag.add(mesh(new THREE.CylinderGeometry(0.0028, 0.0028, 0.004, 10), bone, -0.026 + i * 0.0104, ySaddle - 0.014, top + 0.0135).rotateX(Math.PI / 2));
    // Neck, heel and fretboard with 20 frets and position dots.
    const neckMat = new THREE.MeshStandardMaterial({ color: 0x5a2812, roughness: 0.45 });
    const neckLen = yNut - 0.49;
    ag.add(mesh(new THREE.BoxGeometry(0.05, neckLen + 0.02, 0.022), neckMat, 0, 0.49 + neckLen / 2, top - 0.008));
    ag.add(mesh(new RoundedBoxGeometry(0.05, 0.05, 0.06, 2, 0.01), neckMat, 0, 0.5, top - 0.03));
    const yEnd = yNut - scale * (1 - Math.pow(2, -20 / 12));
    ag.add(mesh(new THREE.BoxGeometry(0.052, yNut - yEnd, 0.006), rosewood, 0, (yNut + yEnd) / 2, top + 0.006));
    for (let i = 1; i <= 20; i++) {
      const y = yNut - scale * (1 - Math.pow(2, -i / 12));
      ag.add(mesh(new THREE.BoxGeometry(0.052, 0.0018, 0.0016), M.nickel, 0, y, top + 0.0095));
      if ([3, 5, 7, 9, 12, 15].includes(i)) {
        const yPrev = yNut - scale * (1 - Math.pow(2, -(i - 1) / 12));
        for (const dx of i === 12 ? [-0.012, 0.012] : [0]) ag.add(mesh(new THREE.CylinderGeometry(0.0028, 0.0028, 0.001, 12), bone, dx, (y + yPrev) / 2, top + 0.009).rotateX(Math.PI / 2));
      }
    }
    ag.add(mesh(new THREE.BoxGeometry(0.052, 0.005, 0.009), bone, 0, yNut + 0.0025, top + 0.008));
    // Headstock tilted back with three tuners per side.
    const head = new THREE.Group();
    head.position.set(0, yNut + 0.005, top);
    head.rotation.x = -0.24;
    const hs = new THREE.Shape();
    hs.moveTo(-0.027, 0);
    hs.lineTo(-0.038, 0.17);
    hs.quadraticCurveTo(0, 0.19, 0.038, 0.17);
    hs.lineTo(0.027, 0);
    hs.closePath();
    head.add(mesh(new THREE.ExtrudeGeometry(hs, { depth: 0.016, bevelEnabled: false }), [new THREE.MeshPhysicalMaterial({ color: 0x120a06, roughness: 0.3, clearcoat: 1 }), neckMat], 0, 0, -0.016));
    for (const sx of [-1, 1]) {
      for (let k = 0; k < 3; k++) {
        const y = 0.04 + k * 0.045;
        head.add(mesh(new THREE.CylinderGeometry(0.0045, 0.0045, 0.012, 12), chrome, sx * 0.016, y, 0.006).rotateX(Math.PI / 2));
        const shaft = mesh(new THREE.CylinderGeometry(0.003, 0.003, 0.03, 8), chrome, sx * 0.045, y, -0.012);
        shaft.rotation.z = Math.PI / 2;
        const button = mesh(new RoundedBoxGeometry(0.012, 0.018, 0.007, 2, 0.003), chrome, sx * 0.062, y, -0.012);
        head.add(shaft, button);
      }
    }
    ag.add(head);
    // Six steel strings from the saddle over the nut to the tuner posts.
    const rod = (a, b, r) => {
      const len = a.distanceTo(b);
      const m = mesh(new THREE.CylinderGeometry(r, r, len, 5), M.nickel);
      m.position.copy(a).add(b).multiplyScalar(0.5);
      m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
      return m;
    };
    head.updateMatrix();
    for (let i = 0; i < 6; i++) {
      const r = 0.0007 - i * 0.00007;
      const saddle = new THREE.Vector3(-0.026 + i * 0.0104, ySaddle + 0.001, top + 0.0165);
      const nut = new THREE.Vector3(-0.018 + i * 0.0072, yNut + 0.002, top + 0.0128);
      const post = new THREE.Vector3((i < 3 ? -1 : 1) * 0.016, 0.04 + (i < 3 ? 2 - i : i - 3) * 0.045, 0.012).applyMatrix4(head.matrix);
      ag.add(rod(saddle, nut, r), rod(nut, post, r));
    }
    // Wall hanger: walnut plate and a padded yoke cradling the neck just under the headstock.
    ag.add(mesh(new RoundedBoxGeometry(0.09, 0.13, 0.02, 2, 0.006), walnut, 0, yNut - 0.04, 0.01));
    for (const sx of [-1, 1]) {
      const arm = mesh(new THREE.CylinderGeometry(0.005, 0.005, top + 0.01, 10), chrome, sx * 0.034, yNut - 0.02, (top + 0.01) / 2 + 0.01);
      arm.rotation.x = Math.PI / 2;
      ag.add(arm, mesh(new THREE.SphereGeometry(0.009, 12, 8), M.rubber, sx * 0.034, yNut - 0.02, top + 0.016));
    }
    ag.position.set(0.95, 0.9, ROOM.minZ + 0.048); // hung on the slat feature wall
    add(ag);
    mergeStatic(ag);
    // Taylor-style grand auditorium (Meshy, assets/meshy/taylor.glb) hung in the same spot (its
    // wall hanger is built in decor.js); the code-built dreadnought above stays as the stand-in
    // until (or unless) the model loads.
    const TAYLOR_H = 1.02;
    const slot = new THREE.Group();
    slot.position.set(0.95, 0.9, ROOM.minZ + 0.048 + 0.075);
    add(slot);
    useModel(slot, "assets/meshy/taylor.glb", { height: TAYLOR_H, shadow, castShadow: false }).then((m) => {
      if (!m) return;
      ag.removeFromParent();
    });
  }

  for (const [url, fit, x, z, ry, y = 0] of furniture) {
    const slot = new THREE.Group();
    slot.position.set(x, y, z);
    slot.rotation.y = ry;
    add(slot);
    useModel(slot, url, { ...fit, shadow });
  }

  // ---------- Band posters: Kurban ----------
  // Original gig-poster style artwork (no real album art), framed behind glass.
  const IMPACT = "Impact, 'Haettenschweiler', 'Arial Black', sans-serif";
  const grain = (g, w, h, amount, light) => {
    for (let i = 0; i < amount; i++) {
      g.fillStyle = light ? `rgba(255,250,235,${rnd() * 0.08})` : `rgba(0,0,0,${rnd() * 0.12})`;
      g.fillRect(rnd() * w, rnd() * h, 1 + rnd() * 2.5, 1 + rnd() * 2.5);
    }
    // Worn fold lines.
    g.strokeStyle = light ? "rgba(255,255,255,0.05)" : "rgba(0,0,0,0.08)";
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(w / 2, 0);
    g.lineTo(w / 2, h);
    g.moveTo(0, h / 2);
    g.lineTo(w, h / 2);
    g.stroke();
  };
  const bigTitle = (g, text, x, y, size, color, { stretch = 1.25, shadow = null } = {}) => {
    g.save();
    g.translate(x, y);
    g.scale(1, stretch);
    g.font = `900 ${size}px ${IMPACT}`;
    g.textAlign = "center";
    g.textBaseline = "alphabetic";
    if (shadow) {
      g.fillStyle = shadow;
      g.fillText(text, 6, 6);
    }
    g.fillStyle = color;
    g.fillText(text, 0, 0);
    g.restore();
  };
  const POSTERS = {
    // Ram's head on cream paper: horns as tapering spirals, red band at the foot.
    ram: (g, w, h) => {
      g.fillStyle = "#ece2cb";
      g.fillRect(0, 0, w, h);
      bigTitle(g, "KURBAN", w / 2, 190, 168, "#141210", { stretch: 1.3 });
      const cx = w / 2;
      const cy = h * 0.53;
      g.fillStyle = "#141210";
      g.strokeStyle = "#141210";
      g.lineCap = "round";
      for (const sd of [-1, 1]) {
        // Horn: thick to thin along an inward spiral.
        let prev = null;
        for (let i = 0; i <= 120; i++) {
          const u = i / 120;
          const a = -Math.PI / 2 - sd * (0.3 + u * Math.PI * 1.7);
          const r = 95 * (1 - u * 0.62);
          const p = [cx + sd * 92 + Math.cos(a) * r * sd * -1, cy - 70 + Math.sin(a) * r];
          if (prev) {
            g.lineWidth = 48 * (1 - u * 0.8);
            g.beginPath();
            g.moveTo(prev[0], prev[1]);
            g.lineTo(p[0], p[1]);
            g.stroke();
          }
          prev = p;
        }
        // Ridges across the horn.
        g.strokeStyle = "#ece2cb";
        g.lineWidth = 3;
        for (let k = 0; k < 9; k++) {
          const u = 0.08 + k * 0.08;
          const a = -Math.PI / 2 - sd * (0.3 + u * Math.PI * 1.7);
          const r = 95 * (1 - u * 0.62);
          const x = cx + sd * 92 - Math.cos(a) * r * sd;
          const y = cy - 70 + Math.sin(a) * r;
          const t = 20 * (1 - u * 0.8);
          g.beginPath();
          g.moveTo(x - Math.cos(a) * t * -sd, y - Math.sin(a) * t);
          g.lineTo(x + Math.cos(a) * t * -sd, y + Math.sin(a) * t);
          g.stroke();
        }
        g.strokeStyle = "#141210";
      }
      // Long face with ears and eyes.
      g.beginPath();
      g.moveTo(cx - 62, cy - 95);
      g.quadraticCurveTo(cx, cy - 125, cx + 62, cy - 95);
      g.lineTo(cx + 44, cy + 60);
      g.quadraticCurveTo(cx, cy + 150, cx - 44, cy + 60);
      g.closePath();
      g.fill();
      for (const sd of [-1, 1]) {
        g.beginPath();
        g.ellipse(cx + sd * 92, cy - 40, 42, 15, sd * 0.45, 0, Math.PI * 2);
        g.fill();
      }
      g.fillStyle = "#c8261c";
      for (const sd of [-1, 1]) {
        g.beginPath();
        g.ellipse(cx + sd * 26, cy - 40, 11, 7, sd * -0.3, 0, Math.PI * 2);
        g.fill();
      }
      g.fillStyle = "#c8261c";
      g.fillRect(0, h - 150, w, 92);
      g.fillStyle = "#ece2cb";
      g.font = `900 52px ${IMPACT}`;
      g.textAlign = "center";
      g.fillText("ROCK  ·  CANLI  ·  ROCK", w / 2, h - 86);
      grain(g, w, h, 9000, false);
    },
    // Live: red burst behind a white title, a crowd of raised hands along the bottom.
    live: (g, w, h) => {
      g.fillStyle = "#0b0909";
      g.fillRect(0, 0, w, h);
      const cx = w / 2;
      const cy = h * 0.42;
      for (let i = 0; i < 36; i++) {
        const a0 = (i / 36) * Math.PI * 2;
        g.fillStyle = i % 2 ? "#b3161c" : "#e8331f";
        g.beginPath();
        g.moveTo(cx, cy);
        g.arc(cx, cy, h, a0, a0 + Math.PI / 36);
        g.closePath();
        g.fill();
      }
      const vg = g.createRadialGradient(cx, cy, 40, cx, cy, h * 0.7);
      vg.addColorStop(0, "rgba(255,210,120,0.55)");
      vg.addColorStop(0.35, "rgba(0,0,0,0)");
      vg.addColorStop(1, "rgba(0,0,0,0.85)");
      g.fillStyle = vg;
      g.fillRect(0, 0, w, h);
      g.save();
      g.translate(cx, cy + 40);
      g.rotate(-0.08);
      bigTitle(g, "KURBAN", 0, 0, 176, "#fbf4e6", { stretch: 1.35, shadow: "#0b0909" });
      g.restore();
      g.fillStyle = "#0b0909";
      for (let i = 0; i < 26; i++) {
        const x = (i + rnd()) * (w / 25) - 10;
        const top = h - 150 - rnd() * 120;
        g.beginPath();
        g.ellipse(x, h - 40, 30, 70, 0, 0, Math.PI * 2);
        g.fill();
        if (rnd() < 0.6) {
          g.lineWidth = 12;
          g.strokeStyle = "#0b0909";
          g.beginPath();
          g.moveTo(x + 10, h - 90);
          g.lineTo(x + 18 + rnd() * 20, top);
          g.stroke();
          g.beginPath();
          g.arc(x + 20 + rnd() * 18, top - 8, 13, 0, Math.PI * 2);
          g.fill();
        }
      }
      g.fillStyle = "#fbf4e6";
      g.font = `900 46px ${IMPACT}`;
      g.textAlign = "center";
      g.fillText("CANLI  ROCK  GECESİ", cx, 92);
      grain(g, w, h, 7000, true);
    },
  };
  // `key` names a drawn poster, or is an image path (e.g. a real band poster in assets/).
  const framed = (key, x, y, z, ry, wM = 0.5) => {
    const hM = wM * 1.4;
    const g = new THREE.Group();
    let tex;
    if (POSTERS[key]) tex = canvasTex(600, 840, POSTERS[key]);
    else {
      tex = new THREE.TextureLoader().load(key);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 8;
    }
    const art = mesh(new THREE.PlaneGeometry(wM, hM), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.55 }), 0, 0, 0.012);
    const frameMat = new THREE.MeshStandardMaterial({ color: 0x0d0d0d, roughness: 0.4, metalness: 0.3 });
    const t = 0.022;
    for (const [fw, fh, fx, fy] of [[wM + 2 * t, t, 0, hM / 2 + t / 2], [wM + 2 * t, t, 0, -hM / 2 - t / 2], [t, hM, -wM / 2 - t / 2, 0], [t, hM, wM / 2 + t / 2, 0]]) {
      g.add(mesh(new THREE.BoxGeometry(fw, fh, 0.03), frameMat, fx, fy, 0.012));
    }
    const glass = mesh(new THREE.PlaneGeometry(wM, hM), new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 0.05, transparent: true, opacity: 0.08, clearcoat: 1 }), 0, 0, 0.024);
    g.add(art, glass);
    g.position.set(x, y, z);
    g.rotation.y = ry;
    add(g);
    return mergeStatic(g);
  };
  framed("assets/kurbanposter.jpg", ROOM.minX + 0.01, 1.75, -0.73, Math.PI / 2, 0.38); // left wall, between the timber boards and the first panel
  framed("assets/erkin.jpg", ROOM.maxX - 0.01, 1.7, -1.1, -Math.PI / 2, 0.52); // right wall, above the road case
  framed("assets/bm.jpg", 1.55, 1.75, ROOM.maxZ - 0.01, Math.PI, 0.42); // front wall, between window and door

  return { ROOM };
}
