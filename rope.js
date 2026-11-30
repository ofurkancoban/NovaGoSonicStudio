// Cable physics: Verlet ropes with distance and bending constraints that collide with the floor,
// oriented boxes (pedals, amps, desk) and capsules (the guitarist's legs and torso).
// Plug models (straight 1/4", pancake 1/4", DC barrel, XLR) sit in jack anchors and pin the rope ends.
import * as THREE from "three";

const GRAVITY = -9.81;
const STEP = 1 / 120;
const _v = new THREE.Vector3();
const _w = new THREE.Vector3();
const _m = new THREE.Matrix4();

// ---------- Anchors and plugs ----------

// An Object3D at `position` (parent space) whose +Z points along `normal` (out of the jack).
export function makeAnchor(parent, position, normal) {
  const a = new THREE.Object3D();
  a.position.copy(position);
  a.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal.clone().normalize());
  parent.add(a);
  return a;
}

const PLUG_MATS = {
  nickel: new THREE.MeshStandardMaterial({ color: 0xc9ccd0, metalness: 1, roughness: 0.22 }),
  black: new THREE.MeshStandardMaterial({ color: 0x0d0d0e, metalness: 0.2, roughness: 0.55 }),
  rubber: new THREE.MeshStandardMaterial({ color: 0x111112, roughness: 0.85 }),
  gold: new THREE.MeshStandardMaterial({ color: 0xd8b25a, metalness: 1, roughness: 0.25 }),
};

function cyl(r1, r2, len, mat, z0, seg = 20) {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(r2, r1, len, seg), mat);
  m.rotation.x = Math.PI / 2; // cylinder axis along +Z
  m.position.z = z0 + len / 2;
  m.castShadow = true;
  return m;
}

// Builds a plug inside `anchor`. Returns where the cable leaves it (anchor space).
export function plug(anchor, kind) {
  const g = new THREE.Group();
  let exit;
  if (kind === "straight") {
    // Neutrik-style 1/4" plug: nickel barrel with a knurled grip and a rubber strain relief.
    g.add(cyl(0.0062, 0.0062, 0.046, PLUG_MATS.nickel, 0.001, 24));
    for (let i = 0; i < 5; i++) {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.0063, 0.0006, 6, 24), PLUG_MATS.nickel);
      ring.position.z = 0.022 + i * 0.0045;
      g.add(ring);
    }
    g.add(cyl(0.0052, 0.0034, 0.03, PLUG_MATS.rubber, 0.047));
    exit = { point: new THREE.Vector3(0, 0, 0.077), dir: new THREE.Vector3(0, 0, 1) };
  } else if (kind === "angled") {
    // Low profile right angle 1/4" plug (L): a short sleeve into the jack, then the housing turns 90
    // degrees and lies along the instrument's rim (anchor -Y), so the cable follows the body line.
    g.add(cyl(0.0062, 0.0062, 0.006, PLUG_MATS.nickel, 0.0, 24));
    const housing = new THREE.Mesh(new THREE.CapsuleGeometry(0.0072, 0.026, 6, 20), PLUG_MATS.nickel);
    housing.position.set(0, -0.007, 0.0128);
    housing.castShadow = true;
    const band = new THREE.Mesh(new THREE.CylinderGeometry(0.0075, 0.0075, 0.005, 20), PLUG_MATS.black);
    band.position.set(0, -0.013, 0.0128);
    const relief = new THREE.Mesh(new THREE.CylinderGeometry(0.0052, 0.0036, 0.026, 16), PLUG_MATS.rubber);
    relief.position.set(0, -0.034, 0.0128);
    g.add(housing, band, relief);
    exit = { point: new THREE.Vector3(0, -0.047, 0.0128), dir: new THREE.Vector3(0, -1, 0) };
  } else if (kind === "pancake") {
    // Low profile right angle patch plug: a flat disc against the pedal, cable leaving downwards.
    const disc = cyl(0.0105, 0.0105, 0.0085, PLUG_MATS.black, 0.0015, 28);
    const cap = new THREE.Mesh(new THREE.CircleGeometry(0.0085, 28), PLUG_MATS.nickel);
    cap.position.z = 0.0101;
    const relief = new THREE.Mesh(new THREE.CylinderGeometry(0.0034, 0.0042, 0.012, 14), PLUG_MATS.rubber);
    relief.position.set(0, -0.0145, 0.0058);
    g.add(disc, cap, relief);
    exit = { point: new THREE.Vector3(0, -0.0205, 0.0058), dir: new THREE.Vector3(0, -1, 0) };
  } else if (kind === "dc") {
    // 2.1 mm barrel with a right angle boot.
    g.add(cyl(0.0038, 0.0038, 0.012, PLUG_MATS.black, 0.0005, 16));
    const boot = new THREE.Mesh(new THREE.BoxGeometry(0.0075, 0.012, 0.0075), PLUG_MATS.black);
    boot.position.set(0, -0.004, 0.016);
    g.add(boot);
    exit = { point: new THREE.Vector3(0, -0.011, 0.016), dir: new THREE.Vector3(0, -1, 0) };
  } else if (kind === "xlr") {
    g.add(cyl(0.0098, 0.0098, 0.048, PLUG_MATS.nickel, 0.0, 24));
    const latch = new THREE.Mesh(new THREE.BoxGeometry(0.004, 0.002, 0.012), PLUG_MATS.black);
    latch.position.set(0, 0.0098, 0.01);
    g.add(latch, cyl(0.0068, 0.0036, 0.028, PLUG_MATS.rubber, 0.048));
    exit = { point: new THREE.Vector3(0, 0, 0.075), dir: new THREE.Vector3(0, 0, 1) };
  }
  g.traverse((o) => {
    o.userData.noFade = true;
    o.userData.noCollide = true;
  });
  anchor.add(g);
  return { anchor, group: g, exit };
}

// ---------- Colliders ----------

// Oriented box covering `obj` (in obj space), following obj as it moves.
export function boxCollider(obj, pad = 0) {
  obj.updateWorldMatrix(true, true);
  const inv = new THREE.Matrix4().copy(obj.matrixWorld).invert();
  const box = new THREE.Box3();
  obj.traverse((o) => {
    if (!o.isMesh || !o.geometry || o.userData.noCollide) return;
    if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
    const b = o.geometry.boundingBox.clone().applyMatrix4(_m.multiplyMatrices(inv, o.matrixWorld));
    box.union(b);
  });
  const center = box.getCenter(new THREE.Vector3());
  const half = box.getSize(new THREE.Vector3()).multiplyScalar(0.5).addScalar(pad);
  return { kind: "box", obj, center, half, inv: new THREE.Matrix4() };
}

// Capsule between two points supplied by getters (e.g. bone positions).
export function capsuleCollider(getA, getB, radius) {
  return { kind: "capsule", getA, getB, radius, a: new THREE.Vector3(), b: new THREE.Vector3() };
}

// ---------- Rope ----------

class Rope {
  constructor(world, { from, to, length, radius = 0.0035, material, stiffness = 0.5, segment = 0.025 }) {
    this.world = world;
    this.from = from;
    this.to = to;
    this.radius = radius;
    this.stiffness = stiffness;
    const n = Math.max(6, Math.round(length / segment) + 1);
    this.n = n;
    this.seg = length / (n - 1);
    // Minimum bend radius grows with stiffness; thin patch cables (short segments) bend tighter.
    const R = (0.02 + 0.11 * stiffness) * Math.min(1, segment / 0.025);
    this.bendSpans = [2, 4, 8]
      .filter((k) => k < n - 1)
      .map((k) => {
        const half = Math.min(Math.PI / 2, (k * this.seg) / (2 * R));
        return [k, 2 * R * Math.sin(half) * 0.97];
      });
    // The strain relief keeps the first few centimetres after a plug roughly in line with it: the two
    // free points next to each end are pulled gently towards that line, then gravity takes over.
    this.guide = [0.55, 0.2].slice(0, Math.max(0, Math.floor((n - 4) / 2)));
    // Optional pass-through point (e.g. the cable looped through a guitar strap): node `via.at` is pulled
    // onto `via.get(out)` while that returns true, fading in and out so the cable never snaps.
    this.via = null;
    this.viaW = 0;
    // Fixed rest points (node index -> world position): where a cable lies over an edge, e.g. it
    // drops off the side of the pedalboard instead of draping across it.
    this.rests = new Map();
    this.restsVersion = 0; // bump after moving pinned points so a sleeping cable wakes up
    this.sleeping = false;
    this.still = 0;
    this.sleepEnds = [new THREE.Vector3(), new THREE.Vector3()];
    this.sleepRestsVersion = -1;
    this.sleepBox = new THREE.Box3();
    this.viaPos = new THREE.Vector3();
    this.pos = new Float32Array(n * 3);
    this.prev = new Float32Array(n * 3);
    this.ends = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
    this.updateEnds();
    // Start as a line between the ends with a slight sag; the simulation settles it.
    const [a, , b] = [this.ends[0], null, this.ends[2]];
    for (let i = 0; i < n; i++) {
      const t = i / (n - 1);
      _v.lerpVectors(a, b, t);
      _v.y -= Math.sin(t * Math.PI) * length * 0.25;
      _v.y = Math.max(_v.y, radius + 0.01);
      this.pos.set([_v.x, _v.y, _v.z], i * 3);
    }
    this.prev.set(this.pos);
    this.mesh = new TubeMesh(n, radius, material);
    world.group.add(this.mesh.mesh);
  }

  updateEnds() {
    const s = this.from;
    const e = this.to;
    s.anchor.updateWorldMatrix(true, false);
    e.anchor.updateWorldMatrix(true, false);
    s.anchor.localToWorld(this.ends[0].copy(s.exit.point));
    this.ends[1].copy(s.exit.dir).transformDirection(s.anchor.matrixWorld).multiplyScalar(this.seg).add(this.ends[0]);
    e.anchor.localToWorld(this.ends[2].copy(e.exit.point));
    this.ends[3].copy(e.exit.dir).transformDirection(e.anchor.matrixWorld).multiplyScalar(this.seg).add(this.ends[2]);
  }

  // Fades the pass-through point in or out (called once per step).
  updateVia(h) {
    if (!this.via) return;
    const on = this.via.get(this.viaPos);
    this.viaW = on ? Math.min(1, this.viaW + h * 1.5) : Math.max(0, this.viaW - h * 3);
  }

  pin() {
    const p = this.pos;
    const n = this.n;
    if (this.viaW > 0) {
      const k = this.via.at * 3;
      const w = this.viaW;
      p[k] += (this.viaPos.x - p[k]) * w;
      p[k + 1] += (this.viaPos.y - p[k + 1]) * w;
      p[k + 2] += (this.viaPos.z - p[k + 2]) * w;
    }
    for (const [i, v] of this.rests) p.set([v.x, v.y, v.z], i * 3);
    p.set([this.ends[0].x, this.ends[0].y, this.ends[0].z], 0);
    p.set([this.ends[1].x, this.ends[1].y, this.ends[1].z], 3);
    p.set([this.ends[2].x, this.ends[2].y, this.ends[2].z], (n - 1) * 3);
    p.set([this.ends[3].x, this.ends[3].y, this.ends[3].z], (n - 2) * 3);
  }

  // Pulls the free points next to each plug towards the plug's exit line (see `guide`).
  guideEnds() {
    const p = this.pos;
    const n = this.n;
    for (const [e0, e1, first, stepDir] of [[this.ends[0], this.ends[1], 2, 1], [this.ends[2], this.ends[3], n - 3, -1]]) {
      _w.subVectors(e1, e0);
      const len = _w.length() || 1e-6;
      _w.multiplyScalar(this.seg / len);
      for (let k = 0; k < this.guide.length; k++) {
        const i = (first + stepDir * k) * 3;
        const w = this.guide[k];
        const tx = e1.x + _w.x * (k + 1);
        const ty = e1.y + _w.y * (k + 1);
        const tz = e1.z + _w.z * (k + 1);
        p[i] += (tx - p[i]) * w;
        p[i + 1] += (ty - p[i + 1]) * w;
        p[i + 2] += (tz - p[i + 2]) * w;
      }
    }
  }

  step(h) {
    const p = this.pos;
    const q = this.prev;
    const n = this.n;
    const g = GRAVITY * h * h;
    for (let i = 2; i < n - 2; i++) {
      const k = i * 3;
      for (let c = 0; c < 3; c++) {
        const cur = p[k + c];
        const vel = (cur - q[k + c]) * 0.985;
        q[k + c] = cur;
        p[k + c] = cur + vel + (c === 1 ? g : 0);
      }
    }
    for (let it = 0; it < 14; it++) {
      this.pin();
      for (let i = 0; i < n - 1; i++) this.solveDistance(i, i + 1, this.seg, false);
      // Bending: a real cable has a minimum bend radius, so points k apart along it can never be
      // closer than the chord of that radius. Several spans stop both kinks and short zig-zags.
      for (const [k, minD] of this.bendSpans) for (let i = 0; i < n - k; i++) this.solveDistance(i, i + k, minD, true);
      this.guideEnds();
      this.collide();
    }
    this.pin();
  }

  solveDistance(i, j, rest, onlyPush) {
    const p = this.pos;
    const a = i * 3;
    const b = j * 3;
    const dx = p[b] - p[a];
    const dy = p[b + 1] - p[a + 1];
    const dz = p[b + 2] - p[a + 2];
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-6;
    if (onlyPush && d >= rest) return;
    const viaAt = this.viaW >= 1 ? this.via.at : -1;
    const wa = i < 2 || i > this.n - 3 || i === viaAt || this.rests.has(i) ? 0 : 1;
    const wb = j < 2 || j > this.n - 3 || j === viaAt || this.rests.has(j) ? 0 : 1;
    if (wa + wb === 0) return;
    const diff = ((d - rest) / d) * (onlyPush ? 0.35 : 1);
    const fa = wa / (wa + wb);
    const fb = wb / (wa + wb);
    p[a] += dx * diff * fa;
    p[a + 1] += dy * diff * fa;
    p[a + 2] += dz * diff * fa;
    p[b] -= dx * diff * fb;
    p[b + 1] -= dy * diff * fb;
    p[b + 2] -= dz * diff * fb;
  }

  collide() {
    const p = this.pos;
    const q = this.prev;
    const r = this.radius;
    const floor = this.world.floorY + r;
    for (let i = 2; i < this.n - 2; i++) {
      const k = i * 3;
      _v.set(p[k], p[k + 1], p[k + 2]);
      let hit = false;
      let ground = false;
      if (_v.y < floor) {
        _v.y = floor;
        hit = ground = true;
      }
      for (const c of this.world.colliders) {
        if (c.kind === "box") {
          _w.copy(_v).applyMatrix4(c.inv).sub(c.center);
          const ox = c.half.x + r - Math.abs(_w.x);
          const oy = c.half.y + r - Math.abs(_w.y);
          const oz = c.half.z + r - Math.abs(_w.z);
          if (ox <= 0 || oy <= 0 || oz <= 0) continue;
          if (oy <= ox && oy <= oz) {
            _w.y += Math.sign(_w.y || 1) * oy;
            if (_w.y > 0) ground = true;
          } else if (ox <= oz) _w.x += Math.sign(_w.x || 1) * ox;
          else _w.z += Math.sign(_w.z || 1) * oz;
          _v.copy(_w.add(c.center).applyMatrix4(c.obj.matrixWorld));
          hit = true;
        } else {
          // Closest point on segment ab.
          _w.subVectors(c.b, c.a);
          const len2 = _w.lengthSq() || 1e-6;
          const t = Math.max(0, Math.min(1, ((_v.x - c.a.x) * _w.x + (_v.y - c.a.y) * _w.y + (_v.z - c.a.z) * _w.z) / len2));
          const cx = c.a.x + _w.x * t;
          const cy = c.a.y + _w.y * t;
          const cz = c.a.z + _w.z * t;
          let dx = _v.x - cx;
          let dy = _v.y - cy;
          let dz = _v.z - cz;
          const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
          const min = c.radius + r;
          if (d >= min) continue;
          if (d < 1e-5) {
            dx = 0;
            dy = 0;
            dz = 1;
          } else {
            dx /= d;
            dy /= d;
            dz /= d;
          }
          _v.set(cx + dx * min, cy + dy * min, cz + dz * min);
          hit = true;
        }
      }
      if (!hit) continue;
      p[k] = _v.x;
      p[k + 1] = _v.y;
      p[k + 2] = _v.z;
      if (ground) {
        // Friction: a cable resting on something barely slides.
        q[k] += (p[k] - q[k]) * 0.6;
        q[k + 2] += (p[k + 2] - q[k + 2]) * 0.6;
      }
    }
  }

  dispose() {
    this.mesh.mesh.removeFromParent();
    this.mesh.mesh.geometry.dispose();
  }
}

// Tube with fixed topology whose vertices follow the rope particles (Catmull-Rom smoothed).
class TubeMesh {
  constructor(n, radius, material, sub = 3, radial = 10) {
    this.n = n;
    this.sub = sub;
    this.radial = radial;
    this.radius = radius;
    this.m = (n - 1) * sub + 1;
    const verts = this.m * (radial + 1);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(verts * 3), 3));
    geo.setAttribute("normal", new THREE.BufferAttribute(new Float32Array(verts * 3), 3));
    const uv = new Float32Array(verts * 2);
    const idx = [];
    for (let i = 0; i < this.m; i++) {
      for (let j = 0; j <= radial; j++) {
        uv.set([i / 8, j / radial], (i * (radial + 1) + j) * 2);
        if (i < this.m - 1 && j < radial) {
          const a = i * (radial + 1) + j;
          const b = a + radial + 1;
          idx.push(a, b, a + 1, b, b + 1, a + 1);
        }
      }
    }
    geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
    geo.setIndex(idx);
    this.mesh = new THREE.Mesh(geo, material);
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false;
    this.pts = Array.from({ length: this.m }, () => new THREE.Vector3());
    this.T = new THREE.Vector3();
    this.N = new THREE.Vector3();
    this.B = new THREE.Vector3();
  }

  update(pos) {
    const n = this.n;
    const P = (i, out) => out.set(pos[Math.min(n - 1, Math.max(0, i)) * 3], pos[Math.min(n - 1, Math.max(0, i)) * 3 + 1], pos[Math.min(n - 1, Math.max(0, i)) * 3 + 2]);
    const p0 = new THREE.Vector3();
    const p1 = new THREE.Vector3();
    const p2 = new THREE.Vector3();
    const p3 = new THREE.Vector3();
    let k = 0;
    for (let i = 0; i < n - 1; i++) {
      P(i - 1, p0);
      P(i, p1);
      P(i + 1, p2);
      P(i + 2, p3);
      for (let s = 0; s < this.sub; s++) {
        const t = s / this.sub;
        const t2 = t * t;
        const t3 = t2 * t;
        this.pts[k++].set(
          0.5 * (2 * p1.x + (-p0.x + p2.x) * t + (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 + (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3),
          0.5 * (2 * p1.y + (-p0.y + p2.y) * t + (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 + (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3),
          0.5 * (2 * p1.z + (-p0.z + p2.z) * t + (2 * p0.z - 5 * p1.z + 4 * p2.z - p3.z) * t2 + (-p0.z + 3 * p1.z - 3 * p2.z + p3.z) * t3),
        );
      }
    }
    P(n - 1, this.pts[k]);
    const posAttr = this.mesh.geometry.attributes.position;
    const nrmAttr = this.mesh.geometry.attributes.normal;
    const { T, N, B } = this;
    // Parallel transport frame.
    T.subVectors(this.pts[1], this.pts[0]).normalize();
    N.set(0, 1, 0);
    if (Math.abs(T.y) > 0.9) N.set(1, 0, 0);
    B.crossVectors(T, N).normalize();
    N.crossVectors(B, T).normalize();
    const prevT = new THREE.Vector3().copy(T);
    const q = new THREE.Quaternion();
    for (let i = 0; i < this.m; i++) {
      const a = this.pts[Math.max(0, i - 1)];
      const b = this.pts[Math.min(this.m - 1, i + 1)];
      T.subVectors(b, a);
      if (T.lengthSq() < 1e-12) T.copy(prevT);
      T.normalize();
      q.setFromUnitVectors(prevT, T);
      N.applyQuaternion(q);
      B.crossVectors(T, N).normalize();
      N.crossVectors(B, T).normalize();
      prevT.copy(T);
      const c = this.pts[i];
      for (let j = 0; j <= this.radial; j++) {
        const ang = (j / this.radial) * Math.PI * 2;
        const cs = Math.cos(ang);
        const sn = Math.sin(ang);
        const nx = N.x * cs + B.x * sn;
        const ny = N.y * cs + B.y * sn;
        const nz = N.z * cs + B.z * sn;
        const vi = i * (this.radial + 1) + j;
        posAttr.setXYZ(vi, c.x + nx * this.radius, c.y + ny * this.radius, c.z + nz * this.radius);
        nrmAttr.setXYZ(vi, nx, ny, nz);
      }
    }
    posAttr.needsUpdate = true;
    nrmAttr.needsUpdate = true;
  }
}

export class CableWorld {
  constructor(scene, { floorY = 0.004 } = {}) {
    this.group = new THREE.Group();
    this.group.name = "cables";
    scene.add(this.group);
    this.floorY = floorY;
    this.colliders = [];
    this.ropes = [];
    this.acc = 0;
  }

  add(opts, settle = 360) {
    const r = new Rope(this, opts);
    this.ropes.push(r);
    this.refreshColliders();
    for (let i = 0; i < settle; i++) r.step(STEP);
    r.mesh.update(r.pos);
    return r;
  }

  remove(rope) {
    rope.dispose();
    this.ropes = this.ropes.filter((r) => r !== rope);
  }

  clear() {
    for (const r of this.ropes) r.dispose();
    this.ropes = [];
  }

  refreshColliders() {
    for (const c of this.colliders) {
      if (c.kind === "box") {
        c.obj.updateWorldMatrix(true, false);
        c.inv.copy(c.obj.matrixWorld).invert();
      } else {
        c.getA(c.a);
        c.getB(c.b);
      }
    }
  }

  // Cables at rest sleep: once nothing has moved for a moment they are no longer simulated (they
  // look exactly the same), and they wake when an end moves, they are looped through the strap, or
  // a moving body (the player) comes near them. This removes most of the per-frame cost.
  wakeCheck(r) {
    if (r.via && r.viaW > 0) return true;
    if (r.ends[0].distanceToSquared(r.sleepEnds[0]) > 1e-8 || r.ends[2].distanceToSquared(r.sleepEnds[1]) > 1e-8) return true;
    if (r.restsVersion !== r.sleepRestsVersion) return true;
    for (const c of this.colliders) {
      if (c.kind !== "capsule") continue;
      if (r.sleepBox.distanceToPoint(c.a) < c.r + 0.06 || r.sleepBox.distanceToPoint(c.b) < c.r + 0.06) return true;
    }
    return false;
  }

  update(dt) {
    this.acc = Math.min(this.acc + dt, STEP * 4);
    let stepped = false;
    const moved = new Set();
    while (this.acc >= STEP) {
      this.acc -= STEP;
      this.refreshColliders();
      for (const r of this.ropes) {
        r.updateEnds();
        if (r.sleeping) {
          if (!this.wakeCheck(r)) continue;
          r.sleeping = false;
          r.still = 0;
        }
        r.updateVia(STEP);
        r.step(STEP);
        moved.add(r);
        // Largest node movement this step decides when the cable has come to rest.
        let max = 0;
        const p = r.pos;
        const q = r.prev;
        // (Only the simulated nodes: the two at each end are set from the plugs, not integrated.)
        for (let i = 6; i < p.length - 6; i++) max = Math.max(max, Math.abs(p[i] - q[i]));
        r.still = max < 2e-5 ? r.still + 1 : 0;
        if (r.still > 45) {
          r.sleeping = true;
          r.sleepEnds[0].copy(r.ends[0]);
          r.sleepEnds[1].copy(r.ends[2]);
          r.sleepRestsVersion = r.restsVersion;
          r.sleepBox.makeEmpty();
          for (let i = 0; i < p.length; i += 3) r.sleepBox.expandByPoint(_v.set(p[i], p[i + 1], p[i + 2]));
        }
      }
      stepped = true;
    }
    if (stepped) for (const r of moved) r.mesh.update(r.pos);
  }
}
