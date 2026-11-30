// Auto-rigs a static 3D scan of a person (e.g. an image-to-3D GLB) with the skeleton of a rigged
// base body: the base body is posed like the photo (arms and legs from assets/me.json), the scan is
// fitted over it, and every scan vertex copies the skin weights of the nearest base body vertices.
// The result is a SkinnedMesh that the guitarist code animates like any other rigged avatar.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

export async function rigScan(root, scanUrl, me) {
  root.updateMatrixWorld(true);
  const bones = [];
  const baseMeshes = [];
  root.traverse((o) => {
    if (o.isBone) bones.push(o);
    if (o.isSkinnedMesh) baseMeshes.push(o);
  });
  const B = (n) => bones.find((b) => b.name.replace(/^mixamorig\d*:?/i, "") === n);
  const wp = (o) => o.getWorldPosition(V());

  // ---------- Pose the base body like the photo ----------
  // Photo x grows to the person's left (+X here, the body faces +Z), photo y grows downwards.
  const aim = (bone, child, from, to) => {
    if (!bone || !child || !me[from] || !me[to]) return;
    const want = V(me[to][0] - me[from][0], -(me[to][1] - me[from][1]), 0).normalize();
    const p = wp(bone);
    const cur = wp(child).sub(p).normalize();
    const q = new THREE.Quaternion().setFromUnitVectors(cur, want);
    const wq = bone.getWorldQuaternion(new THREE.Quaternion());
    const pq = bone.parent.getWorldQuaternion(new THREE.Quaternion()).invert();
    bone.quaternion.copy(pq.multiply(q.multiply(wq)));
    bone.updateMatrixWorld(true);
  };
  aim(B("LeftArm"), B("LeftForeArm"), "shoulderL", "elbowL");
  aim(B("LeftForeArm"), B("LeftHand"), "elbowL", "wristL");
  aim(B("RightArm"), B("RightForeArm"), "shoulderR", "elbowR");
  aim(B("RightForeArm"), B("RightHand"), "elbowR", "wristR");
  aim(B("LeftUpLeg"), B("LeftLeg"), "hipL", "kneeL");
  aim(B("LeftLeg"), B("LeftFoot"), "kneeL", "ankleL");
  aim(B("RightUpLeg"), B("RightLeg"), "hipR", "kneeR");
  aim(B("RightLeg"), B("RightFoot"), "kneeR", "ankleR");
  root.updateMatrixWorld(true);

  // Base body vertices in this pose (world space) with their skin weights.
  const base = [];
  const box = new THREE.Box3();
  const v = V();
  for (const m of baseMeshes) {
    if (!m.visible) continue;
    const si = m.geometry.attributes.skinIndex;
    const sw = m.geometry.attributes.skinWeight;
    for (let i = 0; i < m.geometry.attributes.position.count; i++) {
      m.getVertexPosition(i, v);
      const w = v.clone().applyMatrix4(m.matrixWorld);
      box.expandByPoint(w);
      const infl = [];
      for (let c = 0; c < 4; c++) {
        const wt = sw.getComponent(i, c);
        if (wt > 0) infl.push([bones.indexOf(m.skeleton.bones[si.getComponent(i, c)]), wt]);
      }
      base.push({ p: w, infl });
    }
  }

  // ---------- Load and fit the scan ----------
  const gltf = typeof scanUrl === "string" ? await new GLTFLoader().loadAsync(scanUrl) : scanUrl;
  gltf.scene.updateMatrixWorld(true);
  let scanMesh = null;
  gltf.scene.traverse((o) => {
    if (o.isMesh && !scanMesh) scanMesh = o;
  });
  if (!scanMesh) throw new Error("scan has no mesh");
  const geo = scanMesh.geometry.clone();
  geo.applyMatrix4(scanMesh.matrixWorld);
  geo.computeBoundingBox();
  const sb = geo.boundingBox;
  const scale = (box.max.y - box.min.y) / (sb.max.y - sb.min.y);
  const sc = sb.getCenter(V());
  const bc = box.getCenter(V());
  // Feet on the base body's feet, centred over its hips.
  const hips = wp(B("Hips"));
  geo.translate(-sc.x, -sb.min.y, -sc.z);
  geo.scale(scale, scale, scale);
  geo.translate(hips.x, box.min.y, (bc.z + hips.z) / 2);

  // ---------- Fit the skeleton to the scan ----------
  // The scan was made from the same front photo, so the photo keypoints map onto it: x/y by
  // scaling the photo's head-to-sole span to the scan's height, depth from the middle of the scan's
  // cross section at that point. Every joint is then moved there (rotations are kept, so the
  // animation clips still drive the bones the same way).
  geo.computeBoundingBox();
  const gb = geo.boundingBox;
  const pTop = me.head.top;
  const pBottom = Math.max(me.toeL[1], me.toeR[1]) + 8;
  const k = (gb.max.y - gb.min.y) / (pBottom - pTop);
  const cxW = (gb.min.x + gb.max.x) / 2;
  const sp = geo.attributes.position;
  const depthAt = (x, y) => {
    for (const r of [0.035, 0.07, 0.12]) {
      let zmin = Infinity;
      let zmax = -Infinity;
      for (let i = 0; i < sp.count; i += 2) {
        if (Math.abs(sp.getX(i) - x) > r || Math.abs(sp.getY(i) - y) > r) continue;
        const z = sp.getZ(i);
        if (z < zmin) zmin = z;
        if (z > zmax) zmax = z;
      }
      if (zmin < zmax) return (zmin + zmax) / 2;
    }
    return (gb.min.z + gb.max.z) / 2;
  };
  const J = (pt) => {
    const x = cxW + (pt[0] - me.hipCenter[0]) * k;
    const y = gb.min.y + (pBottom - pt[1]) * k;
    return V(x, y, depthAt(x, y));
  };
  const joint = {
    hips: J(me.hipCenter), neck: J(me.neckBase), head: J(me.headBase),
    headTop: J([me.headBase[0], me.head.top]),
    shL: J(me.shoulderL), elL: J(me.elbowL), wrL: J(me.wristL),
    shR: J(me.shoulderR), elR: J(me.elbowR), wrR: J(me.wristR),
    hipL: J(me.hipL), knL: J(me.kneeL), anL: J(me.ankleL),
    hipR: J(me.hipR), knR: J(me.kneeR), anR: J(me.ankleR),
  };
  // The hips joint sits a little above the hip sockets.
  joint.hips.y += 0.06;
  const hipsBone = B("Hips");
  const hipsLocalBefore = hipsBone.position.clone();
  const setJoint = (name, target) => {
    const b = B(name);
    if (!b || !target) return;
    b.parent.updateMatrixWorld(true);
    b.position.copy(b.parent.worldToLocal(target.clone()));
    b.updateMatrixWorld(true);
  };
  // Spine joints keep their relative heights between the hips and the neck.
  const spineT = ["Spine", "Spine1", "Spine2"].map((n) => {
    const y0 = wp(hipsBone).y;
    return (wp(B(n)).y - y0) / (wp(B("Neck")).y - y0);
  });
  setJoint("Hips", joint.hips);
  ["Spine", "Spine1", "Spine2"].forEach((n, i) => setJoint(n, joint.hips.clone().lerp(joint.neck, spineT[i])));
  setJoint("Neck", joint.neck);
  setJoint("Head", joint.head);
  setJoint("HeadTop_End", joint.headTop);
  for (const [S, sh, el, wr, hip, kn, an] of [["Left", "shL", "elL", "wrL", "hipL", "knL", "anL"], ["Right", "shR", "elR", "wrR", "hipR", "knR", "anR"]]) {
    const clav = joint.neck.clone().lerp(joint[sh], 0.3);
    clav.y = joint[sh].y - 0.01;
    setJoint(`${S}Shoulder`, clav);
    setJoint(`${S}Arm`, joint[sh]);
    setJoint(`${S}ForeArm`, joint[el]);
    setJoint(`${S}Hand`, joint[wr]);
    setJoint(`${S}UpLeg`, joint[hip]);
    setJoint(`${S}Leg`, joint[kn]);
    setJoint(`${S}Foot`, joint[an]);
  }
  root.updateMatrixWorld(true);
  const hipsLocalAfter = hipsBone.position.clone();

  // ---------- Skin weights: envelope skinning over bone segments ----------
  // Each vertex is weighted by its distance to every bone segment, divided by that segment's
  // typical thickness (measured on the base body). This separates an arm hanging next to the torso
  // much better than copying the weights of the nearest base vertex.
  const segOf = (name, childName, fallbackDir) => {
    const b = B(name);
    if (!b) return null;
    const c = childName && B(childName);
    const a = wp(b);
    const e = c ? wp(c) : a.clone().add(fallbackDir);
    return { bone: bones.indexOf(b), a, e, r: 0 };
  };
  const segs = [
    ["Hips", "Spine"], ["Spine", "Spine1"], ["Spine1", "Spine2"], ["Spine2", "Neck"], ["Neck", "Head"], ["Head", "HeadTop_End", V(0, 0.18, 0)],
    ["LeftShoulder", "LeftArm"], ["LeftArm", "LeftForeArm"], ["LeftForeArm", "LeftHand"], ["LeftHand", "LeftHandMiddle2", V(0, -0.08, 0)],
    ["RightShoulder", "RightArm"], ["RightArm", "RightForeArm"], ["RightForeArm", "RightHand"], ["RightHand", "RightHandMiddle2", V(0, -0.08, 0)],
    ["LeftUpLeg", "LeftLeg"], ["LeftLeg", "LeftFoot"], ["LeftFoot", "LeftToeBase"], ["LeftToeBase", "LeftToe_End", V(0, 0, 0.06)],
    ["RightUpLeg", "RightLeg"], ["RightLeg", "RightFoot"], ["RightFoot", "RightToeBase"], ["RightToeBase", "RightToe_End", V(0, 0, 0.06)],
  ].map(([a, c, d]) => segOf(a, c, d || V(0, 0.05, 0))).filter(Boolean);
  const _ab = V();
  const _ap = V();
  const segDist = (sg, q) => {
    _ab.subVectors(sg.e, sg.a);
    _ap.subVectors(q, sg.a);
    const t = THREE.MathUtils.clamp(_ap.dot(_ab) / (_ab.lengthSq() || 1e-9), 0, 1);
    return _ap.addScaledVector(_ab, -t).length();
  };
  // Typical limb thickness (metres) for a 1.78 m body.
  const thickness = (name) => {
    const n = bones[name].name.replace(/^mixamorig\d*:?/i, "");
    if (/Spine|Hips/.test(n)) return 0.14;
    if (/Neck/.test(n)) return 0.06;
    if (/Head/.test(n)) return 0.1;
    if (/Shoulder/.test(n)) return 0.07;
    if (/ForeArm/.test(n)) return 0.04;
    if (/Arm/.test(n)) return 0.05;
    if (/Hand/.test(n)) return 0.045;
    if (/UpLeg/.test(n)) return 0.08;
    if (/Leg/.test(n)) return 0.055;
    return 0.045;
  };
  for (const sg of segs) sg.r = thickness(sg.bone);
  // Colour hint from the scan's own texture: denim never belongs to an arm, bare skin below the
  // waist (a hand resting on the thigh) never belongs to a leg.
  const srcMap = [].concat(scanMesh.material)[0]?.map;
  let sampleColor = null;
  if (srcMap?.image && geo.attributes.uv) {
    const img = srcMap.image;
    const cw = Math.min(1024, img.width);
    const ch = Math.round((cw * img.height) / img.width);
    const cv = document.createElement("canvas");
    cv.width = cw;
    cv.height = ch;
    const g2 = cv.getContext("2d", { willReadFrequently: true });
    g2.drawImage(img, 0, 0, cw, ch);
    const data = g2.getImageData(0, 0, cw, ch).data;
    const flip = srcMap.flipY;
    sampleColor = (u, v) => {
      const x = Math.min(cw - 1, Math.max(0, Math.floor((u - Math.floor(u)) * cw)));
      const yy = flip ? 1 - (v - Math.floor(v)) : v - Math.floor(v);
      const y = Math.min(ch - 1, Math.max(0, Math.floor(yy * ch)));
      const o = (y * cw + x) * 4;
      return [data[o], data[o + 1], data[o + 2]];
    };
  }
  const isArmBone = (bi) => /(Arm|Hand)/.test(bones[bi].name);
  const isLegBone = (bi) => /(UpLeg|Leg$|Foot|Toe)/.test(bones[bi].name.replace(/^mixamorig\d*:?/i, ""));
  const waistY = joint.hips.y + 0.05;

  const pos = geo.attributes.position;
  const skinIndex = new Uint16Array(pos.count * 4);
  const skinWeight = new Float32Array(pos.count * 4);
  const p = V();
  const nd = new Float32Array(segs.length);
  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i);
    let denim = false;
    let skin = false;
    if (sampleColor && p.y < waistY) {
      const [r, g, b] = sampleColor(geo.attributes.uv.getX(i), geo.attributes.uv.getY(i));
      denim = b > r + 12 && b > 70;
      skin = r > b + 35 && r > 95 && g > 55;
    }
    let min = Infinity;
    for (let k = 0; k < segs.length; k++) {
      const bi = segs[k].bone;
      if ((denim && isArmBone(bi)) || (skin && isLegBone(bi))) {
        nd[k] = Infinity;
        continue;
      }
      nd[k] = segDist(segs[k], p) / segs[k].r;
      if (nd[k] < min) min = nd[k];
    }
    // Soft assignment: only segments almost as close as the best one share the vertex.
    const acc = new Map();
    for (let k = 0; k < segs.length; k++) {
      const w = Math.exp(-14 * (nd[k] - min));
      if (w < 0.02) continue;
      acc.set(segs[k].bone, (acc.get(segs[k].bone) || 0) + w);
    }
    const top = [...acc].sort((a, b) => b[1] - a[1]).slice(0, 4);
    const sum = top.reduce((s2, [, w]) => s2 + w, 0) || 1;
    top.forEach(([bi, w], c) => {
      skinIndex[i * 4 + c] = bi;
      skinWeight[i * 4 + c] = w / sum;
    });
  }
  // ---------- Cut the webs where limbs touch in the scan ----------
  // A scan is one closed surface: hands resting on the thighs or arms against the torso are fused.
  // Triangles bridging two body parts that move independently would stretch into sheets, so drop them.
  const partOf = (bi) => {
    const n = bones[bi].name.replace(/^mixamorig\d*:?/i, "");
    if (/^Left(ForeArm|Hand)/.test(n)) return "Llow";
    if (/^Right(ForeArm|Hand)/.test(n)) return "Rlow";
    if (/^LeftArm$/.test(n)) return "Lup";
    if (/^RightArm$/.test(n)) return "Rup";
    if (/^Left(UpLeg|Leg|Foot|Toe)/.test(n)) return "Lleg";
    if (/^Right(UpLeg|Leg|Foot|Toe)/.test(n)) return "Rleg";
    return "core";
  };
  const part = new Array(pos.count);
  for (let i = 0; i < pos.count; i++) part[i] = partOf(skinIndex[i * 4]);
  const compatible = (a, b) => {
    if (a === b) return true;
    const pair = [a, b].sort().join("-");
    // Neighbouring parts of one chain may share triangles; anything else is a fused contact.
    return ["Llow-Lup", "Rlow-Rup", "Lup-core", "Rup-core", "Lleg-core", "Rleg-core"].includes(pair);
  };
  {
    const idx = geo.index ? Array.from(geo.index.array) : [...Array(pos.count).keys()];
    const keep = [];
    let cut = 0;
    for (let f = 0; f < idx.length; f += 3) {
      const a = part[idx[f]];
      const b = part[idx[f + 1]];
      const c = part[idx[f + 2]];
      if (compatible(a, b) && compatible(b, c) && compatible(a, c)) keep.push(idx[f], idx[f + 1], idx[f + 2]);
      else cut++;
    }
    geo.setIndex(keep);
    console.info(`[autorig] removed ${cut} bridging triangles of ${idx.length / 3}`);
  }

  geo.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(skinIndex, 4));
  geo.setAttribute("skinWeight", new THREE.Float32BufferAttribute(skinWeight, 4));
  if (!geo.attributes.normal) geo.computeVertexNormals();

  // ---------- Build the skinned mesh in root space and bind it in this pose ----------
  geo.applyMatrix4(root.matrixWorld.clone().invert());
  const srcMat = [].concat(scanMesh.material)[0];
  const mat = new THREE.MeshStandardMaterial({ map: srcMat.map || null, color: srcMat.map ? 0xffffff : srcMat.color, roughness: 0.82, metalness: 0 });
  if (mat.map) mat.map.colorSpace = THREE.SRGBColorSpace;
  const skinned = new THREE.SkinnedMesh(geo, mat);
  skinned.name = "scan";
  root.add(skinned);
  skinned.updateMatrixWorld(true);
  skinned.bind(new THREE.Skeleton(bones));
  for (const m of baseMeshes) m.visible = false;
  return { mesh: skinned, hipsLocalBefore, hipsLocalAfter };
}
