// Dresses a rigged human body with a single front photo of a person.
// Every vertex is mapped into the photo through the body segment (bone) it belongs to:
// torso, neck, head, upper arms, forearms, hands, thighs, shins and feet each have a 2D frame
// in the model (front view) and a matching frame from keypoints in the photo (assets/me.json).
// Mappings are blended with the skin weights so there are no seams between segments.
// Everything runs locally in the browser.
import * as THREE from "three";

const V3 = () => new THREE.Vector3();

export async function dressFromPhoto(root, me) {
  const img = new Image();
  img.src = me.photo;
  await img.decode();
  const W = img.width;
  const H = img.height;
  const cv = document.createElement("canvas");
  cv.width = W;
  cv.height = H;
  const g = cv.getContext("2d", { willReadFrequently: true });
  g.drawImage(img, 0, 0);
  const px = g.getImageData(0, 0, W, H).data;
  // Studio background: bright and unsaturated.
  const isBg = (x, y) => {
    const xi = Math.max(0, Math.min(W - 1, Math.round(x)));
    const yi = Math.max(0, Math.min(H - 1, Math.round(y)));
    const i = (yi * W + xi) * 4;
    const r = px[i];
    const gg = px[i + 1];
    const b = px[i + 2];
    return Math.min(r, gg, b) > 218 && Math.max(r, gg, b) - Math.min(r, gg, b) < 20;
  };

  root.updateMatrixWorld(true);
  const meshes = [];
  root.traverse((o) => {
    if (!o.isSkinnedMesh) return;
    if (/visor|helmet|goggle|glasses/i.test(o.name)) o.visible = false;
    else meshes.push(o);
  });
  if (!meshes.length) throw new Error("no skinned mesh to dress");
  const skel = meshes[0].skeleton;
  // End joints (e.g. HeadTop_End, Toe_End) are often plain nodes outside the skin, so search the whole tree.
  const nodes = [];
  root.traverse((o) => nodes.push(o));
  const boneByName = (n) => skel.bones.find((b) => b.name.replace(/^mixamorig\d*:?/i, "") === n)
    || nodes.find((o) => o.name.replace(/^mixamorig\d*:?/i, "") === n);

  // Model front frame: left = right arm -> left arm, up = +Y, facing = left x up.
  const bw = (n) => boneByName(n).getWorldPosition(V3());
  const left = bw("LeftArm").sub(bw("RightArm")).setY(0).normalize();
  const up = new THREE.Vector3(0, 1, 0);
  const facing = left.clone().cross(up).normalize();
  const to2 = (p) => new THREE.Vector2(p.dot(left), p.y);

  const tipOf = (prefix, suffixes = ["4", "3", "2", "1"]) => suffixes.map((x) => prefix + x).find((n) => boneByName(n));
  const P = (k) => new THREE.Vector2(me[k][0], me[k][1]);
  const mid = (a, b) => a.clone().add(b).multiplyScalar(0.5);

  // Photo segments (person's R/L). Photo x grows to the person's left, y grows downwards.
  const seg = (a, b, aP, bP, halfP) => ({ a: to2(bw(a)), b: to2(bw(b)), aP, bP, halfP });
  const hw = me.halfWidth;
  const shoulderScale = P("shoulderL").distanceTo(P("shoulderR")) / bw("LeftArm").distanceTo(bw("RightArm"));
  const neckM = to2(bw("Neck"));
  const hipsM = to2(bw("Hips"));
  const torso = { a: hipsM, b: neckM, aP: P("hipCenter"), bP: P("neckBase"), lateral: shoulderScale };
  const neck = { a: neckM, b: to2(bw("Head")), aP: P("neckBase"), bP: P("headBase"), lateral: shoulderScale };
  const segments = {
    LeftArm: seg("LeftArm", "LeftForeArm", P("shoulderL"), P("elbowL"), hw.upperArm),
    LeftForeArm: seg("LeftForeArm", "LeftHand", P("elbowL"), P("wristL"), hw.foreArm),
    LeftHand: { ...seg("LeftHand", tipOf("LeftHandMiddle"), P("wristL"), P("handTipL"), hw.hand) },
    RightArm: seg("RightArm", "RightForeArm", P("shoulderR"), P("elbowR"), hw.upperArm),
    RightForeArm: seg("RightForeArm", "RightHand", P("elbowR"), P("wristR"), hw.foreArm),
    RightHand: seg("RightHand", tipOf("RightHandMiddle"), P("wristR"), P("handTipR"), hw.hand),
    LeftUpLeg: seg("LeftUpLeg", "LeftLeg", P("hipL"), P("kneeL"), hw.thigh),
    LeftLeg: seg("LeftLeg", "LeftFoot", P("kneeL"), P("ankleL"), hw.shin),
    LeftFoot: seg("LeftFoot", tipOf("LeftToe", ["_End", "Base"]), P("ankleL"), P("toeL"), hw.foot),
    RightUpLeg: seg("RightUpLeg", "RightLeg", P("hipR"), P("kneeR"), hw.thigh),
    RightLeg: seg("RightLeg", "RightFoot", P("kneeR"), P("ankleR"), hw.shin),
    RightFoot: seg("RightFoot", tipOf("RightToe", ["_End", "Base"]), P("ankleR"), P("toeR"), hw.foot),
  };

  // Which segment a bone's vertices use.
  const regionOf = (name) => {
    const n = name.replace(/^mixamorig\d*:?/i, "");
    if (/^(Hips|Spine|Spine1|Spine2|LeftShoulder|RightShoulder)$/.test(n)) return "torso";
    if (n === "Neck") return "neck";
    if (/^(Head|HeadTop_End|LeftEye|RightEye)$/.test(n)) return "head";
    if (/^(Left|Right)Hand/.test(n)) return n.startsWith("Left") ? "LeftHand" : "RightHand";
    if (/^(Left|Right)(Foot|ToeBase|Toe_End)$/.test(n)) return n.startsWith("Left") ? "LeftFoot" : "RightFoot";
    return segments[n] ? n : "torso";
  };

  // ---------- Slim the torso to human proportions ----------
  // Base bodies often wear gear (vests, pouches, backpacks, shoulder pads) that a T-shirt does not have.
  // Torso vertices are pulled inside an anatomical envelope around the spine, in the rest pose, and the
  // change is written back into bind space through the inverse of each vertex's skinning matrix.
  {
    const sw = bw("LeftArm").distanceTo(bw("RightArm"));
    const spine = ["Hips", "Spine", "Spine1", "Spine2", "Neck"].map((n) => bw(n)).sort((a, b) => a.y - b.y);
    const axisAt = (y) => {
      if (y <= spine[0].y) return spine[0].clone().setY(y);
      for (let k = 0; k < spine.length - 1; k++) {
        if (y <= spine[k + 1].y) return spine[k].clone().lerp(spine[k + 1], (y - spine[k].y) / (spine[k + 1].y - spine[k].y || 1));
      }
      return spine[spine.length - 1].clone().setY(y);
    };
    const soft = (d, lim) => (Math.abs(d) <= lim ? d : Math.sign(d) * (lim + (Math.abs(d) - lim) * 0.12));
    const hipsY = bw("Hips").y;
    const neckY = bw("Neck").y;
    const sk = V3();
    const K = new THREE.Matrix4();
    const Mi = new THREE.Matrix4();
    for (const mesh of meshes) {
      const pos = mesh.geometry.attributes.position;
      const si = mesh.geometry.attributes.skinIndex;
      const swt = mesh.geometry.attributes.skinWeight;
      const toLocal = mesh.matrixWorld.clone().invert();
      const bmInv = mesh.bindMatrix.clone().invert();
      const bmiInv = mesh.bindMatrixInverse.clone().invert();
      for (let i = 0; i < pos.count; i++) {
        // Dominant region of this vertex.
        let best = 0;
        let bi = 0;
        for (let c = 0; c < 4; c++) if (swt.getComponent(i, c) > best) { best = swt.getComponent(i, c); bi = si.getComponent(i, c); }
        const region = regionOf(mesh.skeleton.bones[bi].name);
        if (region !== "torso") continue;
        mesh.getVertexPosition(i, sk);
        const w = sk.clone().applyMatrix4(mesh.matrixWorld);
        const ax = axisAt(w.y);
        const rel = w.clone().sub(ax);
        const h = THREE.MathUtils.clamp((w.y - hipsY) / (neckY - hipsY), 0, 1); // 0 at hips, 1 at neck
        const front = sw * (0.36 + 0.06 * Math.sin(h * Math.PI * 0.8)); // belly to chest
        const back = sw * 0.3;
        const lat = sw * (0.5 + 0.12 * h);
        let d = rel.dot(facing);
        let l = rel.dot(left);
        d = d >= 0 ? soft(d, front) : -soft(-d, back);
        l = soft(l, lat);
        // Shoulder pads: nothing of the torso rises much above the neck joint.
        let y = w.y;
        if (y > neckY + sw * 0.08) y = neckY + sw * 0.08 + (y - neckY - sw * 0.08) * 0.15;
        const nw = ax.clone().setY(y).addScaledVector(facing, d).addScaledVector(left, l);
        if (nw.distanceToSquared(w) < 1e-10) continue;
        // Back into bind space. three.js skins as s = BMI * K * BM * p, and loaders do not always keep
        // BMI equal to BM^-1, so invert each factor: p = BM^-1 * K^-1 * BMI^-1 * s.
        K.set(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
        for (let c = 0; c < 4; c++) {
          const wt = swt.getComponent(i, c);
          if (!wt) continue;
          const b = si.getComponent(i, c);
          Mi.multiplyMatrices(mesh.skeleton.bones[b].matrixWorld, mesh.skeleton.boneInverses[b]);
          for (let e = 0; e < 16; e++) K.elements[e] += Mi.elements[e] * wt;
        }
        const local = nw.applyMatrix4(toLocal).applyMatrix4(bmiInv).applyMatrix4(K.invert()).applyMatrix4(bmInv);
        pos.setXYZ(i, local.x, local.y, local.z);
      }
      pos.needsUpdate = true;
      mesh.geometry.computeVertexNormals();
      mesh.geometry.computeBoundingBox();
      mesh.geometry.computeBoundingSphere();
    }
  }

  // Model widths per segment (median distance of its vertices from the axis) for limbs.
  const tmp = V3();
  const verts = [];
  for (const mesh of meshes) {
    const pos = mesh.geometry.attributes.position;
    const si = mesh.geometry.attributes.skinIndex;
    const sw = mesh.geometry.attributes.skinWeight;
    const nrm = mesh.geometry.attributes.normal;
    const nm = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld);
    for (let i = 0; i < pos.count; i++) {
      mesh.getVertexPosition(i, tmp);
      const wpos = tmp.clone().applyMatrix4(mesh.matrixWorld);
      const n = new THREE.Vector3().fromBufferAttribute(nrm, i).applyMatrix3(nm).normalize();
      const infl = [];
      for (let k = 0; k < 4; k++) {
        const w = sw.getComponent(i, k);
        if (w > 0.01) infl.push([regionOf(mesh.skeleton.bones[si.getComponent(i, k)].name), w]);
      }
      verts.push({ mesh, i, p2: to2(wpos), facing: n.dot(facing), infl });
    }
  }
  const axisFrame = (s) => {
    const d = s.b.clone().sub(s.a);
    const len = d.length() || 1e-6;
    const dir = d.clone().divideScalar(len);
    return { len, dir, perp: new THREE.Vector2(-dir.y, dir.x) };
  };
  for (const [name, s] of Object.entries(segments)) {
    const f = axisFrame(s);
    const ds = verts.filter((v) => v.infl.some(([r, w]) => r === name && w > 0.5)).map((v) => Math.abs(v.p2.clone().sub(s.a).dot(f.perp)));
    ds.sort((x, y) => x - y);
    s.halfM = ds.length ? ds[Math.floor(ds.length * 0.8)] : 0.05;
  }

  // Head box in the model: all head vertices.
  const hb = new THREE.Box2();
  for (const v of verts) if (v.infl.some(([r, w]) => r === "head" && w > 0.6)) hb.expandByPoint(v.p2);
  const head = me.head;

  // Maps a model point to the photo through one region; also returns the axis point for clean-up.
  function mapRegion(region, p) {
    if (region === "head") {
      const u = (p.x - hb.min.x) / (hb.max.x - hb.min.x);
      const v = (p.y - hb.min.y) / (hb.max.y - hb.min.y);
      const x = head.left + u * (head.right - head.left);
      const y = head.bottom - v * (head.bottom - head.top);
      return { pt: new THREE.Vector2(x, y), axis: new THREE.Vector2((head.left + head.right) / 2, y) };
    }
    const s = region === "torso" ? torso : region === "neck" ? neck : segments[region];
    const f = axisFrame(s);
    const rel = p.clone().sub(s.a);
    const t = rel.dot(f.dir) / f.len;
    const off = rel.dot(f.perp);
    const dP = s.bP.clone().sub(s.aP);
    // Photo y points down: rotate the model's perpendicular consistently by flipping y.
    const lenP = dP.length();
    const dirP = dP.clone().divideScalar(lenP);
    const perpP = new THREE.Vector2(dirP.y, -dirP.x); // model perp (left of the axis) in image space
    // The axis point is kept on the segment so the clean-up walk always ends on the body.
    const axis = s.aP.clone().addScaledVector(dP, THREE.MathUtils.clamp(t, 0, 1));
    const lateral = s.lateral ?? s.halfP / s.halfM;
    return { pt: axis.clone().addScaledVector(perpP, off * lateral), axis };
  }

  // Walk from the mapped point towards the axis until the photo shows the person, plus a margin.
  // Nearest pixel of the person around `c` (spiral search), for points whose axis is off the body too.
  function nearestPerson(c) {
    for (let r = 3; r <= 60; r += 3) {
      for (let a = 0; a < 16; a++) {
        const x = c.x + Math.cos((a / 16) * Math.PI * 2) * r;
        const y = c.y + Math.sin((a / 16) * Math.PI * 2) * r;
        // Step a few pixels past the edge so the sample is not an anti-aliased border pixel.
        if (!isBg(x, y)) return new THREE.Vector2(x, y).addScaledVector(new THREE.Vector2(x - c.x, y - c.y).normalize(), 4);
      }
    }
    return c;
  }
  function onPerson(pt, axis) {
    if (!isBg(pt.x, pt.y)) return pt;
    for (let k = 1; k <= 16; k++) {
      const q = pt.clone().lerp(axis, k / 16);
      if (!isBg(q.x, q.y)) return q.lerp(axis, 0.08);
    }
    return nearestPerson(axis);
  }

  const logo = me.logo;
  for (const mesh of meshes) {
    const pos = mesh.geometry.attributes.position;
    mesh.geometry.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(pos.count * 2), 2));
  }
  for (const v of verts) {
    // Blend region mappings with skin weights (same region weights are merged).
    const acc = new Map();
    for (const [r, w] of v.infl) acc.set(r, (acc.get(r) || 0) + w);
    let sum = 0;
    const pt = new THREE.Vector2();
    const ax = new THREE.Vector2();
    let main = null;
    let mainW = 0;
    for (const [r, w] of acc) {
      const m = mapRegion(r, v.p2);
      pt.addScaledVector(m.pt, w);
      ax.addScaledVector(m.axis, w);
      sum += w;
      if (w > mainW) {
        mainW = w;
        main = r;
      }
    }
    pt.divideScalar(sum || 1);
    ax.divideScalar(sum || 1);
    let q = onPerson(pt, ax);
    const back = v.facing < -0.25;
    if (back && main === "head") {
      // Back of the head: cap above the brim line, skin below.
      q = q.y < head.capLine ? new THREE.Vector2(me.capPatch[0], me.capPatch[1]) : new THREE.Vector2(me.backHeadSkin[0], me.backHeadSkin[1]);
    } else if (back && main === "neck") {
      q = new THREE.Vector2(me.neckSkin[0], me.neckSkin[1]);
    } else if (back && main === "torso" && q.x > logo.left && q.x < logo.right && q.y > logo.top && q.y < logo.bottom) {
      q = new THREE.Vector2(q.x, q.y + 90); // plain shirt instead of the chest print on the back
    }
    v.mesh.geometry.attributes.uv.setXY(v.i, q.x / W, 1 - q.y / H);
  }

  const tex = new THREE.Texture(img);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.78, metalness: 0 });
  for (const mesh of meshes) {
    for (const k of Object.keys(mesh.geometry.attributes)) if (/^uv\d$/.test(k)) mesh.geometry.deleteAttribute(k);
    mesh.geometry.attributes.uv.needsUpdate = true;
    mesh.material = mat;
  }
  return { meshes };
}
