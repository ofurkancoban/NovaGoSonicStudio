// The guitarist: a rigged glTF character (assets/avatar.glb if present, otherwise a placeholder)
// wearing the guitar on a leather strap and playing it with the audio level from audio.js.
// Works with Mixamo-style humanoid rigs (Avaturn, Mixamo, Ready Player Me exports).
//
// Rig space: the player faces +Z, +X is the player's left, +Y is up.
// Guitar space: +Y along the neck, +Z out of the top, -X is the bass side (up when played).
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { FBXLoader } from "three/addons/loaders/FBXLoader.js";
import { audio } from "./audio.js";
import { link, on, state as studio } from "./core.js";
import { dressFromPhoto } from "./dress.js";
import { rigScan } from "./autorig.js";
import { retargetClip } from "./retarget.js";

const AVATAR_HEIGHT = 1.78;
const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _p = V();
const _c = V();

// ---------- Bone helpers (all in world space, independent of the rig's local bone axes) ----------

function setWorldQuat(bone, wq) {
  bone.parent.getWorldQuaternion(_q2).invert();
  bone.quaternion.copy(_q2.multiply(wq));
  bone.updateMatrixWorld(true);
}

function rotateWorld(bone, axis, angle) {
  if (!bone || !angle) return;
  _q.setFromAxisAngle(axis, angle);
  const wq = bone.getWorldQuaternion(new THREE.Quaternion());
  setWorldQuat(bone, _q.multiply(wq));
}

// Rotates `bone` so the point `from` (currently attached to it) swings towards `to`.
function aim(bone, from, to) {
  bone.getWorldPosition(_p);
  const a = from.clone().sub(_p).normalize();
  const b = to.clone().sub(_p).normalize();
  _q.setFromUnitVectors(a, b);
  const wq = bone.getWorldQuaternion(new THREE.Quaternion());
  setWorldQuat(bone, _q.multiply(wq));
}

const wp = (o) => o.getWorldPosition(V());

// Analytic two bone IK with a pole target for the elbow.
function twoBoneIK(upper, lower, end, target, pole) {
  const s = wp(upper);
  const la = s.distanceTo(wp(lower));
  const lb = wp(lower).distanceTo(wp(end));
  const dir = target.clone().sub(s);
  const d = THREE.MathUtils.clamp(dir.length(), Math.abs(la - lb) + 1e-3, (la + lb) * 0.999);
  dir.normalize();
  const cosA = THREE.MathUtils.clamp((la * la + d * d - lb * lb) / (2 * la * d), -1, 1);
  const pv = pole.clone().sub(s);
  pv.sub(dir.clone().multiplyScalar(pv.dot(dir))).normalize();
  const elbow = s.clone().addScaledVector(dir, la * cosA).addScaledVector(pv, la * Math.sqrt(1 - cosA * cosA));
  aim(upper, wp(lower), elbow);
  aim(lower, wp(end), target);
}

// Orthonormal frame quaternion from a primary axis (x) and a secondary hint (y).
function frameQuat(x, yHint) {
  const X = x.clone().normalize();
  const Y = yHint.clone().sub(X.clone().multiplyScalar(yHint.dot(X))).normalize();
  const Z = X.clone().cross(Y);
  return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(X, Y, Z));
}

// Guitar stand: tripod, padded lower cradle and a neck yoke. `slot` is where the guitar's origin sits.
function buildStand(scene, shadow, pos, rotY) {
  const g = new THREE.Group();
  g.name = "guitarStand";
  g.position.copy(pos);
  g.rotation.y = rotY;
  const metal = new THREE.MeshStandardMaterial({ color: 0x17181b, metalness: 0.7, roughness: 0.42 });
  const foam = new THREE.MeshStandardMaterial({ color: 0x0b0b0b, roughness: 0.95 });
  const slot = new THREE.Object3D();
  slot.position.set(0, 0.06, 0.055);
  slot.rotation.x = -0.2; // leaning back into the yoke
  g.add(slot);
  slot.updateMatrix();
  const neck = V(0, 0.74, -0.014).applyMatrix4(slot.matrix);
  const rod = (a, b, r, mat = metal) => {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, a.distanceTo(b), 12), mat);
    m.position.copy(a).lerp(b, 0.5);
    m.quaternion.setFromUnitVectors(V(0, 1, 0), b.clone().sub(a).normalize());
    g.add(m);
  };
  const hub = V(0, 0.17, neck.z - 0.025);
  rod(hub, V(0, neck.y - 0.045, neck.z - 0.025), 0.009);
  for (const a of [-Math.PI / 2, Math.PI / 6, (5 * Math.PI) / 6]) rod(hub, V(Math.cos(a) * 0.23, 0.012, hub.z + Math.sin(a) * 0.23), 0.007);
  for (const s of [-1, 1]) {
    rod(V(s * 0.015, 0.14, hub.z), V(s * 0.09, 0.055, 0.085), 0.007);
    rod(V(s * 0.06, 0.08, 0.055), V(s * 0.1, 0.052, 0.1), 0.013, foam);
    rod(V(s * 0.034, neck.y - 0.045, neck.z), V(s * 0.034, neck.y + 0.03, neck.z), 0.007, foam);
  }
  rod(V(-0.034, neck.y - 0.045, neck.z), V(0.034, neck.y - 0.045, neck.z), 0.008, foam);
  rod(V(0, neck.y - 0.05, neck.z - 0.025), V(0, neck.y - 0.045, neck.z), 0.008);
  shadow(g);
  scene.add(g);
  return { group: g, slot };
}

// Borrows the base body's clips for a Mixamo-rigged avatar. Rotations transfer as they are; the hips
// position track is rescaled to the avatar's own hips height (the two files use different units).
async function mixamoClipsFor(target) {
  if (!(await exists("assets/base_body.glb"))) return [];
  const src = await new GLTFLoader().loadAsync("assets/base_body.glb");
  const hipsOf = (root) => {
    let h = null;
    root.traverse((o) => {
      if (!h && o.isBone && /Hips$/.test(o.name)) h = o;
    });
    return h;
  };
  const sh = hipsOf(src.scene);
  const th = hipsOf(target);
  if (!sh || !th) return [];
  const k = th.position.y / (sh.position.y || 1);
  const prefix = th.name.slice(0, -"Hips".length);
  return src.animations.map((clip) => {
    const c = clip.clone();
    for (const tr of c.tracks) {
      tr.name = tr.name.replace(/^[^.]*?(Hips|Spine|Neck|Head|Left|Right)/, prefix + "$1");
      if (/Hips\.position$/.test(tr.name)) for (let i = 0; i < tr.values.length; i++) tr.values[i] *= k;
    }
    return c;
  });
}

// Humanoid (VRM / Unity style) bone names to the Mixamo names the guitarist code uses.
const HUMANOID_TO_MIXAMO = {
  Chest: "Spine1", UpperChest: "Spine2", HeadEnd: "HeadTop_End",
  UpperArm: "Arm", LowerArm: "ForeArm", UpperLeg: "UpLeg", LowerLeg: "Leg", Toes: "ToeBase", ToesEnd: "Toe_End",
};
const FINGER = { Thumb: "Thumb", Index: "Index", Middle: "Middle", Ring: "Ring", Little: "Pinky" };
const PHALANX = { Proximal: 1, Intermediate: 2, Distal: 3, DistalEnd: 4 };
function mixamoName(n) {
  if (HUMANOID_TO_MIXAMO[n]) return HUMANOID_TO_MIXAMO[n];
  let m = n.match(/^(Left|Right)(UpperArm|LowerArm|UpperLeg|LowerLeg|Toes|ToesEnd)$/);
  if (m) return m[1] + HUMANOID_TO_MIXAMO[m[2]];
  m = n.match(/^(Left|Right)(Thumb|Index|Middle|Ring|Little)(Proximal|Intermediate|Distal|DistalEnd)$/);
  if (m) return `${m[1]}Hand${FINGER[m[2]]}${PHALANX[m[3]]}`;
  return n;
}
// Renames humanoid bones (and the animation tracks that target them) in place. Mixamo rigs pass through.
function toMixamoNames(root, clips) {
  let humanoid = false;
  root.traverse((o) => {
    if (o.isBone && /^(Left|Right)UpperArm$/.test(o.name)) humanoid = true;
  });
  if (!humanoid) return;
  root.traverse((o) => {
    if (o.isBone) o.name = mixamoName(o.name);
  });
  for (const clip of clips) {
    for (const tr of clip.tracks) {
      const dot = tr.name.lastIndexOf(".");
      tr.name = mixamoName(tr.name.slice(0, dot)) + tr.name.slice(dot);
    }
  }
}

async function exists(url) {
  try {
    return (await fetch(url, { method: "HEAD" })).ok;
  } catch {
    return false;
  }
}

export async function createGuitarist({ scene, guitar, placement, shadow, strapMaterial, standPlacement, groundAt = () => 0 }) {
  // 1) a ready avatar, 2) the realistic base body dressed with the user's photo, 3) the mannequin.
  let url = "assets/placeholder_avatar.glb";
  let kind = "placeholder";
  let scanSrc = "assets/me_scan.glb";
  const canRig = (await exists("assets/me.json")) && (await exists("assets/base_body.glb"));
  let preloaded = null;
  // A rigged scan of the user (e.g. Meshy's auto-rig export) wins over everything else.
  let riggedScan = null;
  if (await exists("assets/me_scan.glb")) {
    const sc = await new GLTFLoader().loadAsync("assets/me_scan.glb");
    sc.scene.traverse((o) => {
      if (o.isSkinnedMesh) riggedScan = sc;
    });
  }
  if (riggedScan) {
    preloaded = riggedScan;
    kind = "avatar";
  } else if (await exists("assets/avatar.fbx")) {
    // Avatar rigged by Mixamo (FBX "with skin"). Mixamo bone names match the base body, so its
    // idle and walk clips drive this skeleton directly.
    const fbx = await new FBXLoader().loadAsync("assets/avatar.fbx");
    const clips = await mixamoClipsFor(fbx);
    preloaded = { scene: fbx, animations: [...fbx.animations, ...clips] };
    kind = "avatar";
  } else if (await exists("assets/avatar.glb")) {
    // A rigged avatar is used as is; a static scan (no skeleton) is rigged with the base body.
    const av = await new GLTFLoader().loadAsync("assets/avatar.glb");
    let skinned = false;
    av.scene.traverse((o) => {
      if (o.isSkinnedMesh) skinned = true;
    });
    if (skinned || !canRig) {
      preloaded = av;
      kind = "avatar";
    } else {
      scanSrc = av;
      url = "assets/base_body.glb";
      kind = "scan";
    }
  } else if ((await exists("assets/me_scan.glb")) && (await exists("assets/me.json")) && (await exists("assets/base_body.glb"))) {
    url = "assets/base_body.glb";
    kind = "scan"; // 3D scan from a photo, rigged with the base body's skeleton
  } else if ((await exists("assets/me.json")) && (await exists("assets/base_body.glb"))) {
    url = "assets/base_body.glb";
    kind = "photo";
  }
  const placeholder = kind === "placeholder";
  const gltf = preloaded || (await new GLTFLoader().loadAsync(url));
  const root = gltf.scene;
  toMixamoNames(root, gltf.animations);
  if (kind === "photo") {
    const me = await (await fetch("assets/me.json")).json();
    await dressFromPhoto(root, me);
  }

  // Some rigs face -Z (Mixamo's Soldier does): turn them to face +Z like the rest of the code expects.
  {
    root.updateMatrixWorld(true);
    const find = (n) => {
      let hit = null;
      root.traverse((o) => {
        if (!hit && o.name.replace(/^mixamorig\d*:?/i, "") === n) hit = o;
      });
      return hit;
    };
    const la = find("LeftArm");
    const ra = find("RightArm");
    if (la && ra) {
      const left = la.getWorldPosition(V()).sub(ra.getWorldPosition(V())).setY(0).normalize();
      const facing = left.cross(V(0, 1, 0));
      if (facing.z < 0) root.rotation.y += Math.PI;
    }
  }
  // Normalise height and put the feet on the floor.
  let box = new THREE.Box3().setFromObject(root);
  root.scale.multiplyScalar(AVATAR_HEIGHT / (box.max.y - box.min.y));
  root.updateMatrixWorld(true);
  box = new THREE.Box3().setFromObject(root);
  root.position.y -= box.min.y;
  if (kind === "scan") {
    const me = await (await fetch("assets/me.json")).json();
    const fit = await rigScan(root, scanSrc, me);
    // The hips moved to fit the scan: shift the hips position keys of every clip the same way.
    const { hipsLocalBefore: hb, hipsLocalAfter: ha } = fit;
    const ry = ha.y / (hb.y || 1);
    for (const clip of gltf.animations) {
      for (const tr of clip.tracks) {
        if (!/hips\.position$/i.test(tr.name)) continue;
        const v = tr.values;
        for (let i = 0; i < v.length; i += 3) {
          v[i] += ha.x - hb.x;
          v[i + 1] *= ry;
          v[i + 2] += ha.z - hb.z;
        }
      }
    }
  }

  const rig = new THREE.Group();
  rig.name = "guitarist";
  rig.position.copy(placement.position);
  rig.rotation.y = placement.rotationY;
  rig.add(root);
  // Hidden until it is posed: the rest of the setup is async and the bind pose (arms out) must not show.
  rig.visible = false;
  scene.add(rig);
  shadow(root);
  const skin = new THREE.MeshPhysicalMaterial({ color: 0x9a9ca2, roughness: 0.42, metalness: 0.0, clearcoat: 0.25, clearcoatRoughness: 0.5 });
  root.traverse((o) => {
    if (!o.isMesh) return;
    o.frustumCulled = false; // skinned meshes move outside their bind box
    if (!placeholder) {
      // Sharp textures at grazing angles (face, clothes); three.js clamps this to the GPU maximum.
      for (const m of [].concat(o.material)) {
        for (const key of ["map", "normalMap", "emissiveMap", "aoMap"]) {
          const t = m[key];
          if (t && t.anisotropy < 16) {
            t.anisotropy = 16;
            t.needsUpdate = true;
          }
        }
      }
    }
    if (placeholder) o.material = skin; // neutral studio mannequin until a real avatar is provided
    else if (kind === "avatar") {
      // Scans bake lighting into the colour and often ship glossy or metallic maps: render them as
      // matte cloth and skin so studio spots do not blow out the face and arms.
      for (const m of [].concat(o.material)) {
        if (!m.isMeshStandardMaterial) continue;
        m.metalness = 0;
        m.metalnessMap = null;
        m.roughnessMap = null;
        m.roughness = 0.78;
        m.envMapIntensity = 0.6;
        m.color.setScalar(0.84); // baked-in scan lighting is already bright
        m.needsUpdate = true;
      }
    }
  });

  const bones = [];
  root.traverse((o) => o.isBone && bones.push(o));
  // Rest pose of every bone. Each frame starts from it, so bones the clips do not animate cannot
  // accumulate the procedural rotations added on top (that made the torso spin on some rigs).
  const rest = bones.map((b) => [b.quaternion.clone(), b.position.clone()]);
  const B = (name) => bones.find((b) => b.name.replace(/^mixamorig\d*:?/i, "").toLowerCase() === name.toLowerCase());

  // Sole vertices: the lowest vertices skinned mostly to the feet and toes. Each frame the lowest of
  // them is put on the floor (or the rug), since the clips move the hips up and down on their own and
  // left the shoes sunk a few centimetres into the rug.
  const soles = [];
  {
    rig.updateMatrixWorld(true);
    const v = new THREE.Vector3();
    const cand = [];
    root.traverse((m) => {
      if (!m.isSkinnedMesh) return;
      const { position: pos, skinIndex: si, skinWeight: sw } = m.geometry.attributes;
      if (!si || !sw) return;
      const footIdx = new Set();
      m.skeleton.bones.forEach((b, i) => /(Foot|Toe)/i.test(b.name) && footIdx.add(i));
      for (let i = 0; i < pos.count; i++) {
        let w = 0;
        for (let k = 0; k < 4; k++) if (footIdx.has(si.getComponent(i, k))) w += sw.getComponent(i, k);
        if (w < 0.5) continue;
        m.getVertexPosition(i, v).applyMatrix4(m.matrixWorld);
        cand.push([v.y, m, i]);
      }
    });
    cand.sort((a, b) => a[0] - b[0]);
    for (const [, m, i] of cand.slice(0, 120)) soles.push([m, i]);
  }
  const soleV = new THREE.Vector3();
  const hipsW = new THREE.Vector3();
  const bone = {};
  for (const n of ["Hips", "Spine", "Spine1", "Spine2", "Neck", "Head", "LeftShoulder", "RightShoulder",
    "LeftArm", "LeftForeArm", "LeftHand", "RightArm", "RightForeArm", "RightHand",
    "LeftUpLeg", "LeftLeg", "LeftFoot", "RightUpLeg", "RightLeg", "RightFoot"]) bone[n] = B(n);
  const fingers = (side) => ["Thumb", "Index", "Middle", "Ring", "Pinky"].map((f) => [1, 2, 3].map((i) => B(`${side}Hand${f}${i}`)).filter(Boolean));
  const lf = fingers("Left");
  const rf = fingers("Right");
  const armReach = bone.LeftArm && bone.LeftForeArm && bone.LeftHand
    ? wp(bone.LeftArm).distanceTo(wp(bone.LeftForeArm)) + wp(bone.LeftForeArm).distanceTo(wp(bone.LeftHand))
    : 0.55;
  const canPlay = bone.LeftArm && bone.LeftForeArm && bone.LeftHand && bone.RightArm && bone.RightForeArm && bone.RightHand && lf[2][0] && rf[2][0];

  // No walk clip in the model: retarget the base body's Mixamo walk onto this skeleton.
  if (!gltf.animations.some((a) => /walk/i.test(a.name)) && (await exists("assets/base_body.glb"))) {
    try {
      const hipsH = rig.worldToLocal(wp(B("Hips"))).y;
      const walk = await retargetClip("assets/base_body.glb", /^walk$/i, root, hipsH, "Walk");
      if (walk) gltf.animations.push(walk);
    } catch (err) {
      console.warn("walk retarget failed", err);
    }
  }
  // Finger poses baked into idle clips are often odd (claws, spread fingers): drop them and let
  // the code pose the hands (relaxed when idle, shaped on the guitar when playing).
  const FINGER_TRACK = /Hand(Thumb|Index|Middle|Ring|Pinky)\d/;
  for (const clip of gltf.animations) clip.tracks = clip.tracks.filter((tr) => !FINGER_TRACK.test(tr.name));

  // Base layer: the model's idle clip gives breathing and weight shifts.
  const mixer = new THREE.AnimationMixer(root);
  const idle = gltf.animations.find((a) => /idle/i.test(a.name));
  if (idle) mixer.clipAction(idle).play();
  mixer.update(0);
  rig.updateMatrixWorld(true);

  // Rig directions in world space.
  const rq = rig.getWorldQuaternion(new THREE.Quaternion());
  const LEFT = V(1, 0, 0).applyQuaternion(rq);
  const UP = V(0, 1, 0);
  const FWD = V(0, 0, 1).applyQuaternion(rq);

  // Head forward in head-local space, for look-at.
  const headFwdLocal = FWD.clone().applyQuaternion(bone.Head.getWorldQuaternion(new THREE.Quaternion()).invert());

  // ---------- Guitar on the body ----------
  // Measured from the rest pose: belly depth and belt height.
  const hipsY = rig.worldToLocal(wp(bone.Hips)).y;

  // ---------- Body measurements (rig space, rest pose) ----------
  // Front/back/side extents of the torso at a few heights, so the guitar and the strap sit on the
  // surface of whatever body is loaded (thin mannequin, bulky jacket, ...).
  const body = (() => {
    const inv = rig.matrixWorld.clone().invert();
    const local = (b) => wp(b).applyMatrix4(inv);
    const limb = /(Arm|Hand|Leg|Foot|Toe|Head|Neck|Eye)/;
    const bands = {
      chest: { y: local(bone.Spine2).y + 0.05 },
      waist: { y: local(bone.Spine).y },
      belt: { y: hipsY - 0.05 },
    };
    for (const k in bands) Object.assign(bands[k], { zs: [], xs: [] });
    let shoulderTop = 0;
    const lArmX = local(bone.LeftArm).x;
    const neckY = local(bone.Neck).y;
    const v = V();
    root.traverse((m) => {
      if (!m.isSkinnedMesh || !m.visible) return;
      const si = m.geometry.attributes.skinIndex;
      const sw = m.geometry.attributes.skinWeight;
      for (let i = 0; i < m.geometry.attributes.position.count; i += 2) {
        let best = 0;
        let bi = 0;
        for (let c = 0; c < 4; c++) if (sw.getComponent(i, c) > best) { best = sw.getComponent(i, c); bi = si.getComponent(i, c); }
        const bname = m.skeleton.bones[bi].name;
        m.getVertexPosition(i, v);
        v.applyMatrix4(m.matrixWorld).applyMatrix4(inv);
        // Top of the left shoulder, between the neck and the arm joint.
        if (v.x > lArmX * 0.35 && v.x < lArmX * 0.9 && Math.abs(v.z) < 0.08 && /(Shoulder|Spine2|LeftArm$)/.test(bname) && v.y < neckY + 0.06)
          shoulderTop = Math.max(shoulderTop, v.y);
        const isLimb = limb.test(bname);
        for (const k in bands) {
          // At belt height most of the pelvis is skinned to the thighs: count those, but never arms or hands.
          if (isLimb && !(k === "belt" && /UpLeg/.test(bname))) continue;
          const b = bands[k];
          if (Math.abs(v.y - b.y) > 0.04) continue;
          b.zs.push(v.z);
          b.xs.push(Math.abs(v.x));
        }
      }
    });
    // Percentiles rather than extremes, so pouches, buckles and folds do not push the strap off the body.
    const pct = (a, q) => {
      const s = [...a].sort((x, y) => x - y);
      return s[Math.min(s.length - 1, Math.floor(q * s.length))];
    };
    for (const k in bands) {
      const b = bands[k];
      if (b.zs.length < 20) Object.assign(b, { front: 0.12, back: -0.12, side: 0.16 });
      else Object.assign(b, { front: pct(b.zs, 0.92), back: pct(b.zs, 0.08), side: pct(b.xs, 0.9) });
      delete b.zs;
      delete b.xs;
    }
    return { ...bands, shoulderTop: shoulderTop || local(bone.Neck).y + 0.02 };
  })();
  const holder = new THREE.Group();
  rig.add(holder);
  guitar.removeFromParent();
  holder.add(guitar);
  // Neck to the player's left, raised ~20 degrees and pushed slightly forward; top tilted up a little.
  const neckDir = V(Math.cos(0.38), Math.sin(0.38), 0.1).normalize();
  const topDir = V(-0.05, 0.2, 1).normalize();
  // Guitar basis: Y = neck, Z = top, X = Y x Z (treble side, pointing down).
  guitar.quaternion.copy(new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(
    neckDir.clone().cross(topDir.clone().sub(neckDir.clone().multiplyScalar(topDir.dot(neckDir))).normalize()),
    neckDir,
    topDir.clone().sub(neckDir.clone().multiplyScalar(topDir.dot(neckDir))).normalize(),
  )));
  // Back of the lower bout rests against the belly, just right of centre, at belt height.
  const bodyBack = V(0, 0.22, -0.046).applyQuaternion(guitar.quaternion);
  const restAt = V(-0.035, hipsY - 0.06, body.belt.front + 0.008);
  guitar.position.copy(restAt).sub(bodyBack);
  guitar.updateMatrixWorld(true);

  // ---------- Strap ----------
  // A leather band with real thickness (outer face, inner face and two edges per cross-section) and a
  // stitched seam along both edges. Each frame its path is shrink-wrapped onto the skinned torso.
  const STRAP_N = 96;
  const STRAP_THICK = 0.0035;
  const STRAP_HALF_W = 0.027;
  const strapGeo = new THREE.BufferGeometry();
  strapGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(STRAP_N * 8 * 3), 3));
  strapGeo.setAttribute("normal", new THREE.BufferAttribute(new Float32Array(STRAP_N * 8 * 3), 3));
  {
    const uv = new Float32Array(STRAP_N * 16);
    const idx = [];
    for (let i = 0; i < STRAP_N; i++) {
      const u = i / 7;
      // outer L/R, inner R/L, right edge top/bottom, left edge bottom/top
      uv.set([u, 0, u, 1, u, 1, u, 0, u, 0.97, u, 1, u, 0, u, 0.03], i * 16);
      if (i === STRAP_N - 1) continue;
      for (let f = 0; f < 4; f++) {
        const a = i * 8 + f * 2;
        const b = a + 8;
        idx.push(a, b, a + 1, a + 1, b, b + 1);
      }
    }
    strapGeo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
    strapGeo.setIndex(idx);
  }
  const strap = new THREE.Mesh(strapGeo, strapMaterial);
  strap.frustumCulled = false;
  strap.castShadow = true;
  scene.add(strap);
  // Stitching: two thin dashed ribbons on the outer face, just inside the edges.
  const stitchGeo = new THREE.BufferGeometry();
  stitchGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(STRAP_N * 4 * 3), 3));
  stitchGeo.setAttribute("normal", new THREE.BufferAttribute(new Float32Array(STRAP_N * 4 * 3), 3));
  stitchGeo.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(STRAP_N * 4 * 2), 2));
  {
    const idx = [];
    for (let i = 0; i < STRAP_N - 1; i++) for (const e of [0, 2]) {
      const a = i * 4 + e;
      const b = a + 4;
      idx.push(a, b, a + 1, a + 1, b, b + 1);
    }
    stitchGeo.setIndex(idx);
  }
  const stitchTex = (() => {
    const c = document.createElement("canvas");
    c.width = 64;
    c.height = 8;
    const g = c.getContext("2d");
    g.fillStyle = "#000";
    g.fillRect(0, 0, 64, 8);
    g.fillStyle = "#fff";
    g.fillRect(6, 1, 40, 6);
    const t = new THREE.CanvasTexture(c);
    t.wrapS = THREE.RepeatWrapping;
    return t;
  })();
  const stitch = new THREE.Mesh(stitchGeo, new THREE.MeshStandardMaterial({
    color: 0xd9cfae, roughness: 0.85, alphaMap: stitchTex, alphaTest: 0.5, side: THREE.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  }));
  stitch.frustumCulled = false;
  strap.add(stitch);

  // Body surface (skinned each measurement) that the strap rests on: every triangle above mid-thigh
  // except those clearly on the forearms, hands or head. Rays against the triangles rather than
  // distances to vertices, since the scan's vertices are a few centimetres apart.
  const torsoVerts = [];
  const torsoTris = [];
  {
    const skipBone = /(ForeArm|Hand|Head|Leg|Foot|Toe)/;
    const keepLeg = /UpLeg$/;
    const inv = rig.matrixWorld.clone().invert();
    const v = V();
    root.traverse((m) => {
      if (!m.isSkinnedMesh) return;
      const { position: pos, skinIndex: si, skinWeight: sw } = m.geometry.attributes;
      if (!si || !sw) return;
      const ok = m.skeleton.bones.map((b) => {
        const n = b.name.replace(/^mixamorig\d*:?/i, "");
        return keepLeg.test(n) || !skipBone.test(n);
      });
      const keep = new Uint8Array(pos.count);
      for (let i = 0; i < pos.count; i++) {
        let best = 0;
        let bi = 0;
        for (let c = 0; c < 4; c++) if (sw.getComponent(i, c) > best) { best = sw.getComponent(i, c); bi = si.getComponent(i, c); }
        if (!ok[bi]) continue;
        // Thighs only up to a hand's width below the belt.
        m.getVertexPosition(i, v).applyMatrix4(m.matrixWorld).applyMatrix4(inv);
        if (v.y >= hipsY - 0.16) keep[i] = 1;
      }
      const remap = new Int32Array(pos.count).fill(-1);
      const id = (i) => {
        if (remap[i] < 0) {
          remap[i] = torsoVerts.length;
          torsoVerts.push([m, i]);
        }
        return remap[i];
      };
      const index = m.geometry.index;
      const triCount = index ? index.count / 3 : pos.count / 3;
      for (let t = 0; t < triCount; t++) {
        const a = index ? index.getX(t * 3) : t * 3;
        const b = index ? index.getX(t * 3 + 1) : t * 3 + 1;
        const c = index ? index.getX(t * 3 + 2) : t * 3 + 2;
        if (keep[a] + keep[b] + keep[c] >= 2) torsoTris.push(id(a), id(b), id(c));
      }
    });
  }
  const torsoW = new Float32Array(torsoVerts.length * 3);
  // Uniform grid over triangle centroids, rebuilt with each measurement.
  const CELL = 0.08;
  const cellKey = (x, y, z) => ((Math.floor(x / CELL) + 512) * 1024 + (Math.floor(y / CELL) + 512)) * 1024 + (Math.floor(z / CELL) + 512);
  let triGrid = new Map();
  function buildTriGrid() {
    triGrid = new Map();
    const W = torsoW;
    for (let t = 0; t < torsoTris.length; t += 3) {
      const a = torsoTris[t] * 3;
      const b = torsoTris[t + 1] * 3;
      const c = torsoTris[t + 2] * 3;
      const key = cellKey((W[a] + W[b] + W[c]) / 3, (W[a + 1] + W[b + 1] + W[c + 1]) / 3, (W[a + 2] + W[b + 2] + W[c + 2]) / 3);
      let list = triGrid.get(key);
      if (!list) triGrid.set(key, (list = []));
      list.push(t);
    }
  }
  // Nearest hit distance along the ray (o, d) within maxT, searching the cells around `near`.
  function rayTorso(o, d, maxT, near) {
    const W = torsoW;
    let best = maxT;
    const cx = Math.floor(near.x / CELL);
    const cy = Math.floor(near.y / CELL);
    const cz = Math.floor(near.z / CELL);
    for (let ix = cx - 1; ix <= cx + 1; ix++) for (let iy = cy - 1; iy <= cy + 1; iy++) for (let iz = cz - 1; iz <= cz + 1; iz++) {
      const list = triGrid.get(((ix + 512) * 1024 + (iy + 512)) * 1024 + (iz + 512));
      if (!list) continue;
      for (const t of list) {
        const a = torsoTris[t] * 3;
        const b = torsoTris[t + 1] * 3;
        const c = torsoTris[t + 2] * 3;
        const e1x = W[b] - W[a], e1y = W[b + 1] - W[a + 1], e1z = W[b + 2] - W[a + 2];
        const e2x = W[c] - W[a], e2y = W[c + 1] - W[a + 1], e2z = W[c + 2] - W[a + 2];
        const px = d.y * e2z - d.z * e2y, py = d.z * e2x - d.x * e2z, pz = d.x * e2y - d.y * e2x;
        const det = e1x * px + e1y * py + e1z * pz;
        if (Math.abs(det) < 1e-12) continue;
        const inv = 1 / det;
        const tx = o.x - W[a], ty = o.y - W[a + 1], tz = o.z - W[a + 2];
        const u = (tx * px + ty * py + tz * pz) * inv;
        if (u < 0 || u > 1) continue;
        const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
        const v = (d.x * qx + d.y * qy + d.z * qz) * inv;
        if (v < 0 || u + v > 1) continue;
        const hit = (e2x * qx + e2y * qy + e2z * qz) * inv;
        if (hit > 0 && hit < best) best = hit;
      }
    }
    return best;
  }
  // Strap buttons and leather end tabs.
  const btnMat = new THREE.MeshStandardMaterial({ color: 0xd8d8dc, metalness: 1, roughness: 0.25 });
  const mkButton = () => {
    const b = new THREE.Mesh(new THREE.CylinderGeometry(0.0055, 0.004, 0.012, 16), btnMat);
    guitar.add(b);
    return b;
  };
  const tailBtn = mkButton();
  const hornBtn = mkButton();

  const gUp = () => V(0, 1, 0).transformDirection(guitar.matrixWorld); // along the neck
  // 0: strap hangs loose off the guitar's buttons, 1: strap goes over the shoulder (see carry()).
  let strapBlend = 1;
  const chestRest = rig.worldToLocal(wp(bone.Spine2));
  function strapPoints() {
    const ud = guitar.userData;
    const tail = guitar.localToWorld((ud.endpinLocal || V(0, 0.0, -0.013)).clone().add(V(0, -0.011, 0)));
    // The upper button sticks out of the rim of the bass side bout, pointing towards the headstock.
    const hornN = V(-0.35, 1, 0).normalize();
    const hornBase = ud.hornLocal || V(-0.058, 0.465, -0.013);
    const horn = guitar.localToWorld(hornBase.clone().addScaledVector(hornN, 0.011));
    tailBtn.position.copy(ud.endpinLocal || V(0, 0, -0.013)).add(V(0, -0.005, 0));
    hornBtn.position.copy(hornBase).addScaledVector(hornN, 0.005);
    hornBtn.quaternion.setFromUnitVectors(V(0, -1, 0), hornN);
    tailBtn.rotation.set(0, 0, 0);
    const R = LEFT.clone().negate();
    const BK = FWD.clone().negate();
    const hips = wp(bone.Hips);
    const sp = wp(bone.Spine1);
    const ch = wp(bone.Spine2);
    const toW = (x, y, z) => rig.localToWorld(V(x, y, z));
    // Follow the spine's sway: offset the rest-pose surface points by how far Spine2 moved.
    const chestShift = wp(bone.Spine2).sub(rig.localToWorld(chestRest.clone()));
    // Over the shoulder well clear of the neck and beard, on the trapezius.
    const shoulderTop = toW((body.chest.side * 0.68), body.shoulderTop + 0.008, -0.005).add(chestShift);
    const chestFront = toW(body.chest.side * 0.6, body.chest.y + 0.03, body.chest.front + 0.012).add(chestShift);
    // The last bit before the upper button continues the strap's line down from the chest, so the
    // end tab meets the button without hooking out along the neck.
    const hornApproach = horn.clone().addScaledVector(chestFront.clone().sub(horn).normalize(), 0.05);
    // The guitar's weight pulls the back run taut: from the bottom button it goes round the right flank
    // and then climbs diagonally across the back to the left shoulder blade, always rising, so it never
    // sags into a loop below the button.
    const tailL = rig.worldToLocal(tail.clone());
    const flankY = tailL.y + 0.05;
    const flank = toW(-body.belt.side * 0.97, flankY, body.belt.back * 0.35);
    const bladeY = body.chest.y + 0.08;
    const blade = toW(body.chest.side * 0.55, bladeY, body.chest.back - 0.012).add(chestShift);
    // Back surface depth at a height, from the measured belt, waist and chest bands.
    const backZ = (y) => (y < body.waist.y
      ? THREE.MathUtils.lerp(body.belt.back, body.waist.back, THREE.MathUtils.clamp((y - body.belt.y) / (body.waist.y - body.belt.y), 0, 1))
      : THREE.MathUtils.lerp(body.waist.back, body.chest.back, THREE.MathUtils.clamp((y - body.waist.y) / (body.chest.y - body.waist.y), 0, 1)));
    const across = (t) => {
      const y = THREE.MathUtils.lerp(flankY, bladeY, t);
      const x = THREE.MathUtils.lerp(-body.belt.side * 0.8, body.chest.side * 0.55, t);
      return toW(x, y, backZ(y) - 0.005).add(chestShift.clone().multiplyScalar(t));
    };
    const onBody = [
      [tail, R],
      [tail.clone().lerp(flank, 0.5), R],
      [flank, R.clone().add(BK).normalize()],
      [across(0.3), BK],
      [across(0.65), BK],
      [blade, BK],
      [shoulderTop, UP],
      [chestFront, FWD],
      [hornApproach, FWD],
      [horn, FWD],
    ];
    if (strapBlend >= 1) return onBody;
    // While the guitar is carried, the strap hangs as a loose loop between its two buttons and only
    // goes over the shoulder as the guitar reaches the body (instead of stretching down to the stand).
    const face = V(0, 0, 1).transformDirection(guitar.matrixWorld);
    const last = onBody.length - 1;
    return onBody.map(([pb, nb], i) => {
      const t = i / last;
      const loose = tail.clone().lerp(horn, t).addScaledVector(UP, -0.3 * Math.sin(t * Math.PI));
      loose.y = Math.max(loose.y, 0.02);
      return [loose.lerp(pb, strapBlend), face.clone().lerp(nb, strapBlend).normalize()];
    });
  }
  // Where a guitar cable looped through the strap passes: just past the bottom strap button, a third of
  // the way along the strap as it wraps back around the hip.
  const strapLoop = new THREE.Vector3();
  const SP = Array.from({ length: STRAP_N }, () => ({ p: V(), tan: V(), n: V(), side: V(), w: 0, pull: 0, push: 0 }));
  const hasHit = new Uint8Array(STRAP_N);
  const rawOff = new Float32Array(STRAP_N);
  const offA = new Float32Array(STRAP_N);
  const offB = new Float32Array(STRAP_N);
  const smoothInto = (src, dst, r) => {
    for (let i = 0; i < STRAP_N; i++) {
      let s = 0;
      let ws = 0;
      for (let j = Math.max(0, i - r); j <= Math.min(STRAP_N - 1, i + r); j++) {
        const w = 1 - Math.abs(j - i) / (r + 1);
        s += src[j] * w;
        ws += w;
      }
      dst[i] = s / ws;
    }
  };
  const _q = V();
  let wrapFrame = 0;
  function updateStrap() {
    const pts = strapPoints();
    strapLoop.copy(pts[0][0]).lerp(pts[1][0], 0.35).addScaledVector(gUp(), -0.006);
    const curve = new THREE.CatmullRomCurve3(pts.map((p) => p[0]), false, "centripetal");
    const segs = pts.length - 1;
    for (let i = 0; i < STRAP_N; i++) {
      const t = i / (STRAP_N - 1);
      const s = SP[i];
      curve.getPoint(t, s.p);
      curve.getTangent(t, s.tan);
      const f = t * segs;
      const k = Math.min(segs - 1, Math.floor(f));
      s.n.copy(pts[k][1]).lerp(pts[k + 1][1], f - k);
      s.n.addScaledVector(s.tan, -s.n.dot(s.tan)).normalize();
      s.side.crossVectors(s.tan, s.n).normalize();
      // Narrow at the ends where the leather tabs meet the buttons.
      s.w = STRAP_HALF_W * Math.min(1, 0.45 + Math.min(t, 1 - t) * 14);
      // The part on the body may be pulled onto it; the taut runs to the buttons are only ever pushed out
      // of the body, never pulled into it.
      const on = strapBlend * strapBlend;
      s.pull = THREE.MathUtils.clamp((f - 1.6) / 0.5, 0, 1) * THREE.MathUtils.clamp((segs - 1.4 - f) / 0.5, 0, 1) * on;
      s.push = THREE.MathUtils.clamp((f - 0.4) / 0.4, 0, 1) * THREE.MathUtils.clamp((segs - 0.15 - f) / 0.3, 0, 1) * on;
    }

    // Shrink-wrap: across the strap's width, cast rays down onto the torso along each cross-section's
    // outward normal and rest the inner face on the highest hit. Pulls a floating strap onto the body and
    // pushes it out where it would cut in; smoothing lets it bridge hollows like a strap under tension.
    const measure = wrapFrame++ % 3 === 0;
    if (measure) {
      for (let j = 0; j < torsoVerts.length; j++) {
        const [m, i] = torsoVerts[j];
        m.getVertexPosition(i, _q).applyMatrix4(m.matrixWorld);
        torsoW[j * 3] = _q.x;
        torsoW[j * 3 + 1] = _q.y;
        torsoW[j * 3 + 2] = _q.z;
      }
      buildTriGrid();
      const rest = STRAP_THICK + 0.0015;
      const UPTO = 0.09;
      const o = V();
      const dir = V();
      for (let i = 0; i < STRAP_N; i++) {
        const s = SP[i];
        rawOff[i] = 0;
        hasHit[i] = 0;
        if (s.push <= 0) continue;
        dir.copy(s.n).negate();
        let h = -Infinity;
        for (const k of [-0.9, -0.45, 0, 0.45, 0.9]) {
          o.copy(s.p).addScaledVector(s.side, s.w * k).addScaledVector(s.n, UPTO);
          const t = rayTorso(o, dir, UPTO + 0.07, s.p);
          if (t < UPTO + 0.07) h = Math.max(h, UPTO - t);
        }
        if (h === -Infinity) continue;
        hasHit[i] = 1;
        const want = h + rest;
        rawOff[i] = want > 0 ? want * s.push : want * s.pull;
      }
      // Fill cross-sections whose rays found nothing from their neighbours, but never pull the strap into
      // the body where nothing was seen.
      for (let i = 0; i < STRAP_N; i++) {
        if (hasHit[i] || SP[i].pull <= 0) continue;
        let a = i - 1;
        let b = i + 1;
        while (a >= 0 && !hasHit[a]) a--;
        while (b < STRAP_N && !hasHit[b]) b++;
        if (a >= 0 && b < STRAP_N) rawOff[i] = Math.max(0, rawOff[a] + ((rawOff[b] - rawOff[a]) * (i - a)) / (b - a));
        else if (a >= 0) rawOff[i] = Math.max(0, rawOff[a]);
        else if (b < STRAP_N) rawOff[i] = Math.max(0, rawOff[b]);
      }
      // Smooth widely, allow a little pressing into cloth, smooth again, then make sure no fold of the
      // shirt ever pokes through the strap (the inner face stays at least 2 mm off the surface).
      smoothInto(rawOff, offA, 8);
      for (let i = 0; i < STRAP_N; i++) offA[i] = Math.max(offA[i], rawOff[i] - 0.004);
      smoothInto(offA, offB, 5);
      for (let i = 0; i < STRAP_N; i++) offA[i] = Math.max(offB[i], rawOff[i] - 0.0015);
      smoothInto(offA, offB, 1);
      for (let i = 0; i < STRAP_N; i++) offB[i] = Math.max(offB[i], rawOff[i] - 0.0015);
    }
    for (let i = 0; i < STRAP_N; i++) SP[i].p.addScaledVector(SP[i].n, offB[i]);

    const pos = strapGeo.attributes.position;
    const nrm = strapGeo.attributes.normal;
    const spos = stitchGeo.attributes.position;
    const snrm = stitchGeo.attributes.normal;
    const suv = stitchGeo.attributes.uv;
    const h = STRAP_THICK / 2;
    let arc = 0;
    for (let i = 0; i < STRAP_N; i++) {
      const { p, n, side, w } = SP[i];
      if (i > 0) arc += p.distanceTo(SP[i - 1].p);
      const at = (k, sw, sh) => pos.setXYZ(i * 8 + k, p.x + side.x * sw + n.x * sh, p.y + side.y * sw + n.y * sh, p.z + side.z * sw + n.z * sh);
      const nm = (k, x, y, z) => nrm.setXYZ(i * 8 + k, x, y, z);
      at(0, w, h); at(1, -w, h); nm(0, n.x, n.y, n.z); nm(1, n.x, n.y, n.z);
      at(2, -w, -h); at(3, w, -h); nm(2, -n.x, -n.y, -n.z); nm(3, -n.x, -n.y, -n.z);
      at(4, -w, h); at(5, -w, -h); nm(4, -side.x, -side.y, -side.z); nm(5, -side.x, -side.y, -side.z);
      at(6, w, -h); at(7, w, h); nm(6, side.x, side.y, side.z); nm(7, side.x, side.y, side.z);
      // Seams 4.5 mm inside each edge, 1.2 mm wide, raised a hair above the outer face.
      const u = arc / 0.008;
      let k = 0;
      for (const e of [w - 0.0045, -(w - 0.0045)]) {
        for (const d of [0.0006, -0.0006]) {
          const sw = e + d;
          spos.setXYZ(i * 4 + k, p.x + side.x * sw + n.x * (h + 0.0003), p.y + side.y * sw + n.y * (h + 0.0003), p.z + side.z * sw + n.z * (h + 0.0003));
          snrm.setXYZ(i * 4 + k, n.x, n.y, n.z);
          suv.setXY(i * 4 + k, u, d > 0 ? 1 : 0);
          k++;
        }
      }
    }
    for (const a of [pos, nrm, spos, snrm, suv]) a.needsUpdate = true;
  }

  // ---------- Pick ----------
  const pickShape = new THREE.Shape();
  pickShape.moveTo(0, -0.0135);
  pickShape.quadraticCurveTo(0.0125, 0.002, 0.0095, 0.0105);
  pickShape.quadraticCurveTo(0, 0.0145, -0.0095, 0.0105);
  pickShape.quadraticCurveTo(-0.0125, 0.002, 0, -0.0135);
  const pick = new THREE.Mesh(new THREE.ExtrudeGeometry(pickShape, { depth: 0.0008, bevelEnabled: false }),
    new THREE.MeshPhysicalMaterial({ color: 0xc8551b, roughness: 0.35, clearcoat: 0.8 }));
  scene.add(pick);

  // ---------- Playing ----------
  const G = (x, y, z) => guitar.localToWorld(V(x, y, z));
  const gDir = (x, y, z) => V(x, y, z).transformDirection(guitar.matrixWorld);
  // First position chord shapes: fret-hand height along the neck and finger curl sets.
  const chords = [
    { y: 0.70, curl: [[0.3, 0.3, 0.2], [0.9, 1.1, 0.5], [0.8, 1.2, 0.6], [0.7, 1.2, 0.6], [0.5, 0.7, 0.4]] },
    { y: 0.675, curl: [[0.3, 0.3, 0.2], [0.7, 1.2, 0.7], [0.9, 1.1, 0.5], [0.9, 1.25, 0.6], [0.8, 1.2, 0.6]] },
    { y: 0.65, curl: [[0.3, 0.3, 0.2], [0.8, 1.0, 0.4], [0.8, 1.2, 0.6], [0.6, 1.0, 0.5], [0.4, 0.6, 0.3]] },
    { y: 0.69, curl: [[0.3, 0.3, 0.2], [0.6, 1.1, 0.7], [0.8, 1.2, 0.6], [0.9, 1.2, 0.6], [0.7, 1.1, 0.5]] },
  ];
  const pickCurl = [[0.35, 0.45, 0.3], [1.05, 1.15, 0.75], [1.2, 1.4, 0.9], [1.3, 1.45, 0.9], [1.35, 1.5, 0.9]];
  let chordIdx = 0;
  let fretY = chords[0].y;
  let curlMix = chords[0].curl.map((f) => f.slice());
  const L_FINGER = () => gDir(-0.8, 0.25, 0.45); // across the board, rising over it
  const L_PALM = () => gDir(-0.45, 0.0, -0.8); // perpendicular: facing the neck, so curling lands on the strings

  let strumPhase = 0;
  let lastBeats = audio.beats;

  // ---------- Playing styles ----------
  // Each style is a set of numbers and the player blends towards the chosen one, so a switch never
  // pops. rate/amp: strum speed and width (base, per level, per onset); wristY/wristZ: where the
  // picking hand works (low Y = near the bridge, for palm muting); flick: wrist snap; fingers:
  // fingerpicking instead of a pick; lead: fretting hand roams the neck and bends; lean, sway, bang
  // (nod on each onset) and lookUp (head back during lead lines) shape the body.
  const STYLES = {
    strum: { rate: 1.0, rateL: 14, amp: 0.008, ampL: 0.034, ampBeat: 0.02, wristY: 0.31, wristZ: 0.09, flick: 1, fingers: 0, lead: 0, lean: 0.05, sway: 1, bang: 0.18, lookUp: 0 },
    finger: { rate: 0.8, rateL: 6, amp: 0.003, ampL: 0.008, ampBeat: 0.006, wristY: 0.35, wristZ: 0.08, flick: 0.3, fingers: 1, lead: 0, lean: 0.08, sway: 0.6, bang: 0.08, lookUp: 0 },
    chug: { rate: 2.0, rateL: 22, amp: 0.004, ampL: 0.012, ampBeat: 0.016, wristY: 0.27, wristZ: 0.075, flick: 0.5, fingers: 0, lead: 0, lean: 0.12, sway: 0.5, bang: 0.45, lookUp: 0 },
    lead: { rate: 1.5, rateL: 18, amp: 0.004, ampL: 0.012, ampBeat: 0.01, wristY: 0.3, wristZ: 0.085, flick: 0.6, fingers: 0, lead: 1, lean: 0.02, sway: 1.3, bang: 0.1, lookUp: 1 },
    rock: { rate: 1.2, rateL: 16, amp: 0.012, ampL: 0.05, ampBeat: 0.035, wristY: 0.31, wristZ: 0.1, flick: 1.4, fingers: 0, lead: 0, lean: 0.03, sway: 1.8, bang: 0.3, lookUp: 0.3 },
  };
  // Styles that fit each guitar mode: Clean, Overdrive, Distortion, High Gain.
  const MODE_STYLES = [["strum", "finger", "strum"], ["strum", "lead", "rock"], ["chug", "rock", "lead"], ["chug", "lead", "chug"]];
  const style = { ...STYLES.strum };
  let styleName = "strum";
  let styleUntil = 0;
  let styleBank = -1;
  let styleManual = false;
  let leadFret = 0.62;
  let bend = 0;
  function pickStyle(t, L) {
    const list = MODE_STYLES[studio.timbre?.bank ?? 0] || MODE_STYLES[0];
    let next = list[Math.floor(Math.random() * list.length)];
    // Soft playing suits fingerpicking or lead lines better than big rock moves, and the other way round.
    if (L < 0.15 && next === "rock") next = list.includes("finger") ? "finger" : "lead";
    if (L > 0.6 && next === "finger") next = "strum";
    styleName = next;
    styleUntil = t + 8 + Math.random() * 8;
  }
  function updateStyle(t, dt, L) {
    const bank = studio.timbre?.bank ?? 0;
    if (bank !== styleBank) {
      styleBank = bank;
      styleManual = false;
      pickStyle(t, L);
    } else if (!styleManual && t > styleUntil) pickStyle(t, L);
    const target = STYLES[styleName];
    const k = Math.min(1, dt * 1.5);
    for (const key in target) style[key] += (target[key] - style[key]) * k;
  }

  // A natural resting hand: fingers slightly curled, more towards the little finger.
  const RELAXED = [[0.12, 0.18, 0.1], [0.22, 0.32, 0.18], [0.26, 0.38, 0.2], [0.3, 0.42, 0.22], [0.34, 0.46, 0.24]];
  function relaxHand(list, hand, isLeft, amount) {
    if (!hand || !list[2]?.[0] || !list[1]?.[0]) return;
    const h = wp(hand);
    const f = wp(list[2][0]).sub(h).normalize();
    const across = wp(list[1][0]).sub(wp(list[4]?.[0] || list[3][0])).normalize();
    const palm = (isLeft ? f.clone().cross(across) : across.clone().cross(f)).normalize();
    curlFingers(list, hand, RELAXED.map((r) => r.map((v) => v * amount)), palm, f);
  }

  function curlFingers(fingerList, hand, curls, palm, finger) {
    const axis = finger.clone().cross(palm).normalize();
    fingerList.forEach((chain, fi) => {
      const ax = fi === 0 ? palm.clone().cross(axis).normalize().lerp(axis, 0.5).normalize() : axis;
      chain.forEach((b, j) => rotateWorld(b, ax, curls[fi][j] ?? 0));
    });
  }

  // Points the hand so its fingers run along `finger` and the palm faces `palm`.
  function orientHand(handBone, list, isLeft, finger, palm) {
    const h = wp(handBone);
    const mid = wp(list[2][0]);
    const across = wp(list[1][0]).sub(wp(list[4][0] || list[3][0])).normalize();
    const curF = mid.sub(h).normalize();
    const curP = isLeft ? curF.clone().cross(across) : across.clone().cross(curF);
    const cur = frameQuat(curF, curP);
    const want = frameQuat(finger, palm);
    const delta = want.multiply(cur.invert());
    const wq = handBone.getWorldQuaternion(new THREE.Quaternion());
    const W = delta.multiply(wq); // wanted world rotation of the hand

    // Like a real arm, the roll (pronation / supination) happens along the forearm, not in the
    // wrist: split the wanted rotation into a twist about the forearm axis and a swing (wrist bend).
    const fore = handBone.parent;
    const restQ = rest[bones.indexOf(handBone)][0];
    const local = fore.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(W);
    const rel = local.clone().multiply(restQ.clone().invert()); // rotation away from the rest pose
    const axis = handBone.position.clone().normalize(); // forearm axis in forearm space
    const proj = axis.clone().multiplyScalar(axis.dot(V(rel.x, rel.y, rel.z)));
    const twist = new THREE.Quaternion(proj.x, proj.y, proj.z, rel.w);
    if (twist.lengthSq() < 1e-8) twist.identity();
    else twist.normalize();
    const foreTwist = new THREE.Quaternion().slerp(twist, 0.7);
    fore.quaternion.multiply(foreTwist);
    fore.updateMatrixWorld(true);
    // What is left for the wrist, limited to a natural range.
    const wrist = foreTwist.clone().invert().multiply(rel);
    const ang = 2 * Math.acos(Math.min(1, Math.abs(wrist.w)));
    // The fretting wrist bends a lot more than the picking wrist.
    const MAX_WRIST = isLeft ? 1.4 : 0.95;
    if (ang > MAX_WRIST) wrist.slerp(new THREE.Quaternion(), 1 - MAX_WRIST / ang);
    handBone.quaternion.copy(wrist.multiply(restQ));
    handBone.updateMatrixWorld(true);
  }

  function lookAt(target, amount) {
    const hq = bone.Head.getWorldQuaternion(new THREE.Quaternion());
    const cur = headFwdLocal.clone().applyQuaternion(hq).normalize();
    const want = target.clone().sub(wp(bone.Head)).normalize();
    const full = new THREE.Quaternion().setFromUnitVectors(cur, want);
    const part = new THREE.Quaternion().slerp(full, amount * 0.4);
    setWorldQuat(bone.Neck, part.clone().multiply(bone.Neck.getWorldQuaternion(new THREE.Quaternion())));
    const cur2 = headFwdLocal.clone().applyQuaternion(bone.Head.getWorldQuaternion(new THREE.Quaternion())).normalize();
    const full2 = new THREE.Quaternion().setFromUnitVectors(cur2, want);
    setWorldQuat(bone.Head, new THREE.Quaternion().slerp(full2, amount * 0.7).multiply(bone.Head.getWorldQuaternion(new THREE.Quaternion())));
  }

  // ---------- Guitar stand and the walk to it ----------
  const wornPos = guitar.position.clone();
  const wornQuat = guitar.quaternion.clone();
  const stand = buildStand(scene, shadow, standPlacement.position, standPlacement.rotationY);
  const standFwd = V(Math.sin(standPlacement.rotationY), 0, Math.cos(standPlacement.rotationY));
  const standApproach = standPlacement.position.clone().addScaledVector(standFwd, 0.5).setY(0);
  const standFaceYaw = Math.atan2(-standFwd.x, -standFwd.z);
  const spot = { pos: rig.position.clone(), yaw: rig.rotation.y };
  const WALK_SPEED = 0.7;

  // The guitar starts on the stand; it is worn only while the real guitar is connected.
  stand.slot.add(guitar);
  guitar.position.set(0, 0, 0);
  guitar.quaternion.identity();
  let hasGuitar = false;
  // The player can also pick the guitar up (or put it back) by hand: click it or press G.
  // A manual choice holds until the connection changes, which takes over again.
  let manual = null;
  let want = link.connected;
  let wasConnected = link.connected;
  on("link", () => {
    if (link.connected !== wasConnected) manual = null;
    wasConnected = link.connected;
    want = manual ?? link.connected;
  });
  let state = "idle";
  let phaseT = 0;
  let strapOn = false;
  const setStrap = (v) => {
    strapOn = v;
    strap.visible = v && rig.visible;
  };
  setStrap(false);

  // Animation layers: idle and walk (walk without root motion, the rig is moved by code).
  const walkClip = gltf.animations.find((a) => /walk/i.test(a.name));
  if (walkClip) {
    for (const tr of walkClip.tracks) {
      if (!/hips\.position$/i.test(tr.name)) continue;
      const v = tr.values;
      for (let i = 3; i < v.length; i += 3) {
        v[i] = v[0];
        v[i + 2] = v[2];
      }
    }
  }
  const idleAction = idle ? mixer.existingAction(idle) : null;
  const walkAction = walkClip ? mixer.clipAction(walkClip) : null;
  if (walkAction) {
    walkAction.play();
    walkAction.setEffectiveWeight(0);
  }
  let walkW = 0;
  let gaitPhase = 0;

  const smooth = (x) => {
    const c = THREE.MathUtils.clamp(x, 0, 1);
    return c * c * (3 - 2 * c);
  };
  const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));
  function turnTo(yaw, dt) {
    const diff = wrapAngle(yaw - rig.rotation.y);
    rig.rotation.y += Math.sign(diff) * Math.min(Math.abs(diff), 3.2 * dt);
    return Math.abs(diff) < 0.04;
  }
  // Returns true on arrival; otherwise steps towards the target facing the walking direction.
  function walkTo(target, dt) {
    const d = target.clone().sub(rig.position).setY(0);
    const dist = d.length();
    if (dist < 0.025) return true;
    rig.position.addScaledVector(d.normalize(), Math.min(dist, WALK_SPEED * dt));
    turnTo(Math.atan2(d.x, d.z), dt);
    return false;
  }
  const _m4 = new THREE.Matrix4();
  function wornWorld(pos, quat) {
    holder.updateMatrixWorld(true);
    _m4.compose(wornPos, wornQuat, V(1, 1, 1)).premultiply(holder.matrixWorld).decompose(pos, quat, V());
  }
  function standWorld(pos, quat) {
    stand.slot.updateMatrixWorld(true);
    stand.slot.matrixWorld.decompose(pos, quat, V());
  }
  // Carries the guitar between the stand and the body along a raised arc (strap goes over the head).
  const _p0 = V();
  const _p1 = V();
  const _q0 = new THREE.Quaternion();
  const _q1 = new THREE.Quaternion();
  // Path parameter k: 0 in the stand, 0.25 hovering just above the cradle, 0.65 lifted high with the
  // strap coming over the head, 1 worn. Positions follow a Catmull-Rom curve through those poses.
  const _qm = new THREE.Quaternion();
  const carryCurve = new THREE.CatmullRomCurve3([V(), V(), V(), V()], false, "centripetal");
  const segU = (k) => (k < 0.25 ? (k / 0.25) / 3 : k < 0.65 ? (1 + (k - 0.25) / 0.4) / 3 : (2 + (k - 0.65) / 0.35) / 3);
  let carryK = 0;
  function carry(k) {
    carryK = k;
    standWorld(_p0, _q0);
    wornWorld(_p1, _q1);
    const [S, H, O, W] = carryCurve.points;
    S.copy(_p0);
    H.copy(_p0).addScaledVector(UP, 0.14);
    const toStand = _p0.clone().sub(_p1).setY(0).normalize();
    O.copy(_p1).addScaledVector(UP, 0.3).addScaledVector(toStand, 0.1);
    W.copy(_p1);
    carryCurve.getPoint(Math.min(1, segU(k)), guitar.position);
    _qm.slerpQuaternions(_q0, _q1, 0.5);
    if (k < 0.25) guitar.quaternion.copy(_q0);
    else if (k < 0.65) guitar.quaternion.slerpQuaternions(_q0, _qm, smooth((k - 0.25) / 0.4));
    else guitar.quaternion.slerpQuaternions(_qm, _q1, smooth((k - 0.65) / 0.35));
    strapBlend = THREE.MathUtils.smoothstep(k, 0.6, 1);
  }
  // Piecewise timeline of k over a phase: [t0, t1, k0, k1, ease] segments.
  const easeOut = (x) => 1 - Math.pow(1 - THREE.MathUtils.clamp(x, 0, 1), 3);
  const easeIn = (x) => Math.pow(THREE.MathUtils.clamp(x, 0, 1), 2);
  function timeline(t, segs) {
    for (const [t0, t1, k0, k1, ease] of segs) if (t <= t1) return k0 + (k1 - k0) * ease((t - t0) / (t1 - t0));
    return segs[segs.length - 1][3];
  }
  const PICKUP = [[0.6, 1.2, 0, 0.25, easeIn], [1.2, 2.0, 0.25, 0.65, smooth], [2.0, 2.7, 0.65, 1, smooth]];
  // Putting down: over the head, across to the stand, then slowly into the cradle.
  const PUTDOWN = [[0.35, 1.05, 1, 0.65, smooth], [1.05, 1.85, 0.65, 0.25, smooth], [1.85, 2.55, 0.25, 0, easeOut]];
  const attachWorn = () => {
    strapBlend = 1;
    holder.add(guitar);
    guitar.position.copy(wornPos);
    guitar.quaternion.copy(wornQuat);
    hasGuitar = true;
  };
  const attachStand = () => {
    stand.slot.add(guitar);
    guitar.position.set(0, 0, 0);
    guitar.quaternion.identity();
    hasGuitar = false;
  };

  // ---------- Strap physics: the guitar swings on the body with a damped spring ----------
  const prevPos = rig.position.clone();
  const prevVel = V();
  let prevYaw = rig.rotation.y;
  const swing = { x: 0, z: 0, vx: 0, vz: 0 };
  function strapSpring(dt) {
    if (dt <= 0) return;
    const vel = rig.position.clone().sub(prevPos).divideScalar(dt);
    const acc = vel.clone().sub(prevVel).divideScalar(dt).applyQuaternion(rig.quaternion.clone().invert());
    const yawRate = wrapAngle(rig.rotation.y - prevYaw) / dt;
    prevPos.copy(rig.position);
    prevVel.copy(vel);
    prevYaw = rig.rotation.y;
    const tx = THREE.MathUtils.clamp(-acc.z * 0.035, -0.25, 0.25);
    const tz = THREE.MathUtils.clamp(acc.x * 0.035 + yawRate * 0.06, -0.25, 0.25);
    const K = 38;
    const C = 5.5;
    swing.vx += (K * (tx - swing.x) - C * swing.vx) * dt;
    swing.vz += (K * (tz - swing.z) - C * swing.vz) * dt;
    swing.x += swing.vx * dt;
    swing.z += swing.vz * dt;
  }

  // Two-hand IK towards targets, blended with the animated pose by w (0 = animation, 1 = targets).
  function handsTo(lT, rT, w) {
    if (!canPlay || w <= 0) return;
    const lNow = wp(bone.LeftHand);
    const rNow = wp(bone.RightHand);
    const lPole = wp(bone.LeftArm).addScaledVector(UP, -0.6).addScaledVector(LEFT, 0.25).addScaledVector(FWD, -0.05);
    const rPole = G(-0.26, 0.12, 0.24); // elbow above the upper bout edge, in front of the top
    twoBoneIK(bone.LeftArm, bone.LeftForeArm, bone.LeftHand, lNow.lerp(lT, w), lPole);
    twoBoneIK(bone.RightArm, bone.RightForeArm, bone.RightHand, rNow.lerp(rT, w), rPole);
  }
  // Where the hands grab the guitar: neck behind the fretboard, and the upper bout.
  const grabL = () => G(0.035, 0.6, -0.02);
  const grabR = () => G(-0.12, 0.4, 0.0);

  function update(dt, t) {
    const L = audio.level;
    const beat = audio.beat;

    // ---------- State machine ----------
    let moving = false;
    phaseT += dt;
    const go = (s) => {
      state = s;
      phaseT = 0;
    };
    switch (state) {
      case "idle":
        if (want) go("toStand");
        break;
      case "play":
        if (!want) go("toStand");
        break;
      case "toStand":
        if (!walkTo(standApproach, dt)) moving = true;
        else if (turnTo(standFaceYaw, dt)) go(hasGuitar ? (want ? "toSpot" : "putdown") : want ? "pickup" : "toSpot");
        break;
      case "toSpot":
        if (want !== hasGuitar && phaseT > 0.2) {
          go("toStand");
          break;
        }
        if (!walkTo(spot.pos, dt)) moving = true;
        else if (turnTo(spot.yaw, dt)) go(hasGuitar ? "play" : "idle");
        break;
      case "pickup":
        if (phaseT >= 0.6 && guitar.parent !== scene && !hasGuitar) {
          scene.attach(guitar);
          setStrap(true);
        }
        if (phaseT >= 0.6 && phaseT < 2.7) carry(timeline(phaseT, PICKUP));
        if (phaseT >= 2.7 && !hasGuitar) attachWorn();
        if (phaseT >= 3.0) go("toSpot");
        break;
      case "putdown":
        if (phaseT >= 0.35 && hasGuitar) {
          scene.attach(guitar);
          hasGuitar = false;
          guitar.userData.carrying = true;
        }
        if (phaseT >= 0.35 && phaseT < 2.55) carry(timeline(phaseT, PUTDOWN));
        if (phaseT >= 2.55 && guitar.userData.carrying) {
          guitar.userData.carrying = false;
          carryK = 0;
          attachStand();
          setStrap(false);
        }
        if (phaseT >= 3.2) go("toSpot");
        break;
    }

    // ---------- Animation layers ----------
    walkW += ((moving ? 1 : 0) - walkW) * Math.min(1, dt * 6);
    if (walkAction) {
      walkAction.setEffectiveWeight(walkW);
      walkAction.timeScale = 0.85;
    }
    // Without a walk clip the idle stays fully on (arms down) and the gait is layered on top;
    // fading it out would drop the arms back to the T-pose of the bind pose.
    if (idleAction) idleAction.setEffectiveWeight(walkAction ? 1 - walkW : 1);
    bones.forEach((b, i) => {
      b.quaternion.copy(rest[i][0]);
      b.position.copy(rest[i][1]);
    });
    // AnimationMixer only writes a property when its blended value differs from the previous frame.
    // Constant tracks (e.g. the idle clip's thigh offsets) would then be skipped on most frames and
    // stay at the rest pose we just restored, flickering whenever a fading weight nudges the value.
    // Poison last frame's accumulator slot so the comparison fails and every property is written.
    // (PropertyMixer buffer layout: [incoming | accu0 | accu1 | original | ...]; this update will
    // accumulate into accu[_accuIndex ^ 1] and compare it with accu[_accuIndex].)
    const prevSlot = mixer._accuIndex + 1;
    for (const pm of mixer._bindings) pm.buffer.fill(NaN, pm.valueSize * prevSlot, pm.valueSize * (prevSlot + 1));
    mixer.update(dt);
    rig.updateMatrixWorld(true);
    LEFT.set(1, 0, 0).applyQuaternion(rig.quaternion);
    FWD.set(0, 0, 1).applyQuaternion(rig.quaternion);

    // No walk clip in the model: a simple procedural gait (hip swing, knee bend, light bounce).
    if (!walkAction && walkW > 0.01) {
      gaitPhase += dt * WALK_SPEED * 5.2;
      for (const [up, low, ph] of [[bone.LeftUpLeg, bone.LeftLeg, 0], [bone.RightUpLeg, bone.RightLeg, Math.PI]]) {
        const sn = Math.sin(gaitPhase + ph);
        rotateWorld(up, LEFT, -0.42 * sn * walkW);
        rig.updateMatrixWorld(true);
        rotateWorld(low, LEFT, Math.max(0, Math.cos(gaitPhase + ph + 0.6)) * 0.75 * walkW);
      }
      // Arms swing opposite to the legs (overridden by the hand IK while holding the guitar).
      for (const [arm, ph] of [[bone.LeftArm, Math.PI], [bone.RightArm, 0]]) rotateWorld(arm, LEFT, -0.22 * Math.sin(gaitPhase + ph) * walkW);
      if (bone.Hips) bone.Hips.position.y += Math.abs(Math.sin(gaitPhase)) * 0.012 * walkW / (bone.Hips.parent?.getWorldScale(V()).y || 1);
      rig.updateMatrixWorld(true);
    }

    // ---------- Shoes on the floor ----------
    if (soles.length && bone.Hips) {
      let minY = Infinity;
      let sx = 0;
      let sz = 0;
      for (const [m, i] of soles) {
        m.getVertexPosition(i, soleV).applyMatrix4(m.matrixWorld);
        if (soleV.y < minY) {
          minY = soleV.y;
          sx = soleV.x;
          sz = soleV.z;
        }
      }
      const lift = groundAt(sx, sz) - minY;
      if (Math.abs(lift) > 1e-4) {
        // In world space, since the armature node may be rotated (Blender exports are Z-up inside).
        bone.Hips.getWorldPosition(hipsW).y += lift;
        bone.Hips.position.copy(bone.Hips.parent.worldToLocal(hipsW));
        rig.updateMatrixWorld(true);
      }
    }

    // ---------- Relaxed hands (the playing code shapes them itself) ----------
    if (state !== "play") {
      const holding = hasGuitar || state === "pickup" || state === "putdown";
      relaxHand(lf, bone.LeftHand, true, holding ? 1.5 : 1);
      relaxHand(rf, bone.RightHand, false, holding ? 1.5 : 1);
    }

    // ---------- Guitar on the strap: spring swing and walking bob ----------
    strapSpring(dt);
    const playing = state === "play";
    if (playing) updateStyle(t, dt, L);
    const sway = playing ? Math.sin(t * 1.7) * (0.012 + 0.04 * L) * style.sway : 0;
    const dip = playing ? beat * (0.03 + 0.07 * L) : 0;
    const bob = walkAction ? walkW * Math.sin((walkAction.time / walkClip.duration) * Math.PI * 4) * 0.012 : 0;
    holder.rotation.set(dip * 0.25 + swing.x, sway * 0.6, sway * 0.5 + swing.z);
    holder.position.set(0, -dip * 0.015 + bob, 0);
    rig.updateMatrixWorld(true);

    if (playing) {
      // Posture: a slight forward lean over the guitar, sway and dip with the music.
      rotateWorld(bone.Spine, LEFT, style.lean + dip * 0.5);
      rotateWorld(bone.Spine1, LEFT, 0.04 + dip * 0.4);
      rotateWorld(bone.Spine, FWD, sway);
      rotateWorld(bone.Spine2, UP, -0.06 + sway * 0.6);
      rotateWorld(bone.LeftShoulder, UP, -0.08);
      rig.updateMatrixWorld(true);
    }
    pick.visible = playing && rig.visible && style.fingers < 0.5; // no pick when fingerpicking

    if (canPlay && playing) {
      // Chord changes on every fourth onset.
      // Lead lines: every onset moves to a new spot on the neck, and some of them bend the string.
      if (audio.beats !== lastBeats) {
        if (audio.beats % 4 === 0) chordIdx = (chordIdx + 1) % chords.length;
        leadFret = 0.52 + Math.random() * 0.15;
        if (Math.random() < 0.35) bend = 1;
        lastBeats = audio.beats;
      }
      bend = Math.max(0, bend - dt * 1.6);
      const ch = chords[chordIdx];
      const wantFret = ch.y + (leadFret - ch.y) * style.lead;
      fretY += (wantFret - fretY) * Math.min(1, dt * (9 + 6 * style.lead));
      curlMix = curlMix.map((f, i) => f.map((v, j) => v + (ch.curl[i][j] - v) * Math.min(1, dt * 10)));

      // Fretting hand: wrist below and behind the treble edge of the neck, fingers arching over the board.
      // Never ask for more than ~92% of the arm's length, otherwise the elbow locks and the wrist breaks:
      // slide the fretting position towards the body until the target is comfortably in reach.
      let fy = fretY;
      const lSh = wp(bone.LeftArm);
      while (fy > 0.5 && G(0.058, fy - 0.035, -0.03).distanceTo(lSh) > armReach * 0.92) fy -= 0.01;
      // A bend pushes the fretting hand across the neck (towards the bass side) and lets it back.
      const lWrist = G(0.075 - Math.sin(bend * Math.PI) * 0.012 * style.lead, fy - 0.035, -0.02);
      const lPole = wp(bone.LeftArm).addScaledVector(UP, -0.6).addScaledVector(LEFT, 0.25).addScaledVector(FWD, -0.05);
      twoBoneIK(bone.LeftArm, bone.LeftForeArm, bone.LeftHand, lWrist, lPole);
      // Palm cups the neck from below the treble edge; fingers point up the neck and across the board.
      orientHand(bone.LeftHand, lf, true, L_FINGER(), L_PALM());
      // Scanned hands have fused fingers: bend all four together in one soft arch over the board
      // (separate per-finger bends tear the skin between them). Small offsets keep it from looking rigid.
      const arch = [[0.25, 0.25, 0.15], [0.8, 0.85, 0.4], [0.84, 0.88, 0.4], [0.84, 0.85, 0.38], [0.78, 0.8, 0.35]];
      const press = 0.05 * beat;
      curlFingers(lf, bone.LeftHand, arch.map((f, i) => f.map((v) => (i ? v + press : v))), L_PALM(), L_FINGER());

      // Picking hand: forearm over the upper edge of the body, wrist above the strings near the bridge pickup.
      strumPhase += dt * (style.rate + style.rateL * L);
      const sw = (style.amp + style.ampL * L + style.ampBeat * beat) * Math.sin(strumPhase);
      const rWrist = G(-0.05 + sw, style.wristY + Math.cos(strumPhase) * 0.006, style.wristZ);
      const rPole = G(-0.26, 0.12, 0.24); // elbow above the upper bout edge, in front of the top
      twoBoneIK(bone.RightArm, bone.RightForeArm, bone.RightHand, rWrist, rPole);
      const flick = Math.sin(strumPhase) * (0.2 + 0.4 * L) * style.flick;
      // Fingers continue the forearm with a slight flex towards the strings: a nearly straight wrist.
      const rFore = wp(bone.RightHand).sub(wp(bone.RightForeArm)).normalize();
      const rFinger = rFore.add(gDir(0, 0.08 + flick * 0.15, -0.38)).normalize();
      const rPalm = gDir(-0.15, -0.35, -0.9);
      orientHand(bone.RightHand, rf, false, rFinger, rPalm);
      // Fingerpicking: the fingers open a little and pluck one after another (a rolling arpeggio).
      const curl = style.fingers > 0.01
        ? pickCurl.map((f, i) => f.map((v, j) => {
          const open = v * (1 - 0.45 * style.fingers);
          const pluck = i ? Math.max(0, Math.sin(strumPhase * 0.5 - i * 1.4)) * 0.45 * style.fingers * (j ? 0.7 : 1) : 0;
          return open + pluck;
        }))
        : pickCurl;
      curlFingers(rf, bone.RightHand, curl, rPalm, rFinger);

      // Pick pinched between thumb tip and the side of the index finger.
      const thumbTip = wp(rf[0][rf[0].length - 1]);
      const idx = wp(rf[1][1]);
      pick.position.copy(thumbTip.lerp(idx, 0.5));
      pick.quaternion.copy(guitar.getWorldQuaternion(new THREE.Quaternion())).multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(0.15, 0, Math.PI * 0.55)));

      // Look at the fretting hand now and then, otherwise slightly down at the guitar.
      const look = G(0.0, 0.66 + Math.sin(t * 0.25) * 0.1, 0.05);
      lookAt(look, (0.32 + beat * 0.08) * (1 - 0.5 * style.lookUp));
      // Nod on each onset (a headbang in chug), and in lead lines the head tips back a little.
      rotateWorld(bone.Head, LEFT, beat * style.bang * (0.3 + L) - style.lookUp * (0.08 + 0.1 * L));
    } else if (hasGuitar || state === "pickup" || state === "putdown") {
      // Holding the guitar: reach for it, carry it, or rest the hands on it while walking.
      guitar.updateMatrixWorld(true);
      let w = 1;
      if (state === "pickup") w = smooth(phaseT / 0.6);
      if (state === "putdown") w = phaseT < 2.55 ? smooth(phaseT / 0.35) : 1 - smooth((phaseT - 2.55) / 0.55);
      const worn = hasGuitar && state !== "putdown";
      // Bend at the waist to reach the low stand: the lower the guitar, the deeper the bend.
      if (state === "pickup" || state === "putdown") {
        const low = 1 - smooth((carryK - 0.1) / 0.4);
        const nearStand = state === "pickup" ? (phaseT < 0.6 ? smooth(phaseT / 0.6) : low)
          : (phaseT < 2.55 ? (phaseT < 0.35 ? 0 : low) : 1 - smooth((phaseT - 2.55) / 0.6));
        const bend = 0.42 * nearStand;
        rotateWorld(bone.Spine, LEFT, bend * 0.45);
        rotateWorld(bone.Spine1, LEFT, bend * 0.35);
        rotateWorld(bone.Spine2, LEFT, bend * 0.2);
      }
      handsTo(worn ? G(0.058, 0.64, -0.03) : grabL(), worn ? G(-0.07, 0.33, 0.08) : grabR(), w);
      lookAt(G(0, 0.45, 0.05), 0.35 * w);
    }
    if (strapOn) updateStrap();
  }

  // Fade the whole player when the camera is close or the player blocks the view.
  const mats = new Set();
  const collectMats = () => {
    mats.clear();
    for (const o of [rig, strap, pick]) o.traverse((m) => {
      if (!m.isMesh || m.userData.noFade) return;
      for (const mat of [].concat(m.material)) mats.add(mat);
    });
  };
  collectMats();
  let opacity = 1;
  function setFade(target, dt) {
    if (Math.abs(target - opacity) < 0.004) {
      if (opacity === target) return;
      opacity = target;
    } else opacity += (target - opacity) * Math.min(1, dt * 8);
    // Fully hidden when faded out: transparent skinned meshes confuse the AO pass up close.
    const vis = opacity > 0.05;
    rig.visible = vis;
    strap.visible = vis && strapOn;
    pick.visible = vis && state === "play";
    collectMats();
    for (const m of mats) {
      if (m.userData.baseTransparent === undefined) m.userData.baseTransparent = m.transparent;
      m.transparent = opacity < 0.99 || m.userData.baseTransparent;
      m.opacity = opacity;
      m.depthWrite = opacity > 0.99;
    }
  }

  // Collision capsules for cables: legs and torso.
  const cap = (a, b, r) => ({ a: () => wp(bone[a]), b: () => wp(bone[b]), r });
  const capsules = [
    cap("LeftUpLeg", "LeftLeg", 0.075), cap("LeftLeg", "LeftFoot", 0.055),
    cap("RightUpLeg", "RightLeg", 0.075), cap("RightLeg", "RightFoot", 0.055),
    cap("Hips", "Spine2", 0.14),
  ];

  update(0, 0);
  rig.visible = true;
  return {
    rig, holder, update, setFade, capsules, isPlaceholder: placeholder, kind, bones: bone,
    // Manual control for testing without the guitar: wear(true) fetches it, wear(false) puts it back.
    wear: (v) => {
      manual = v;
      want = v;
    },
    state: () => state,
    // Playing style: read it, or force one (strum, finger, chug, lead, rock) until the mode changes.
    playStyle: (name) => {
      if (name && STYLES[name]) {
        styleName = name;
        styleManual = true;
      }
      return styleName;
    },
    wearing: () => want,
    body,
    // Strap pass-through point for the guitar cable; false while the strap is off.
    strapLoop: (out) => {
      if (!strapOn) return false;
      out.copy(strapLoop);
      return true;
    },
  };
}
