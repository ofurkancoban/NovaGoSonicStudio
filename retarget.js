// Retargets an animation clip from one Mixamo-named skeleton to another whose rest pose and bone
// axes differ (e.g. a T-posed base body exported from Blender onto an A-posed scan rig).
//
// 1. Both skeletons are brought into the same facing (+Z) and up (+Y) space.
// 2. The target is posed like the source's rest pose by aiming each bone at its child.
// 3. Per bone, the offset between the source rest rotation and that aligned target rotation is kept.
// 4. Every sampled frame: target world rotation = source world rotation * offset.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

const strip = (n) => n.replace(/^mixamorig\d*:?/i, "");

// Bones driven by the clip, parents first, with the child each one aims at.
const CHAIN = [
  ["Hips", "Spine"], ["Spine", "Spine1"], ["Spine1", "Spine2"], ["Spine2", "Neck"], ["Neck", "Head"], ["Head", null],
  ["LeftShoulder", "LeftArm"], ["LeftArm", "LeftForeArm"], ["LeftForeArm", "LeftHand"], ["LeftHand", "LeftHandMiddle1"],
  ["RightShoulder", "RightArm"], ["RightArm", "RightForeArm"], ["RightForeArm", "RightHand"], ["RightHand", "RightHandMiddle1"],
  ["LeftUpLeg", "LeftLeg"], ["LeftLeg", "LeftFoot"], ["LeftFoot", "LeftToeBase"], ["LeftToeBase", "LeftToe_End"],
  ["RightUpLeg", "RightLeg"], ["RightLeg", "RightFoot"], ["RightFoot", "RightToeBase"], ["RightToeBase", "RightToe_End"],
];

const V = () => new THREE.Vector3();
const Q = () => new THREE.Quaternion();

function bonesByName(root) {
  const map = {};
  root.traverse((o) => {
    if (o.isBone) map[strip(o.name)] = o;
  });
  return map;
}

// Rotation about +Y that makes the skeleton's left side point to +X (i.e. it faces +Z).
function facingFix(bones, spaceQ) {
  const l = bones.LeftArm.getWorldPosition(V()).sub(bones.RightArm.getWorldPosition(V())).applyQuaternion(spaceQ);
  return Q().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -Math.atan2(-l.z, l.x));
}

// Frame from an up vector and a side vector, for aligning the hips (direction alone misses the yaw).
function frame(up, side) {
  const y = up.clone().normalize();
  const x = side.clone().addScaledVector(y, -side.dot(y)).normalize();
  const z = V().crossVectors(x, y);
  return Q().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
}

/**
 * @param {string} srcUrl GLB with the source skeleton and clip
 * @param {RegExp} clipName which clip to take
 * @param {THREE.Object3D} root target model root (already in the scene, standing at rest)
 * @param {number} targetHipsHeight hips height of the target above its feet (metres)
 * @param {string} [name] name for the new clip
 */
export async function retargetClip(srcUrl, clipName, root, targetHipsHeight, name = "Walk") {
  const src = await new GLTFLoader().loadAsync(srcUrl);
  const clip = src.animations.find((a) => clipName.test(a.name));
  if (!clip) return null;
  const S = bonesByName(src.scene);
  const T = bonesByName(root);
  const list = CHAIN.filter(([n]) => S[n] && T[n]);
  if (!list.length || !S.Hips || !T.Hips) return null;

  src.scene.updateMatrixWorld(true);
  root.updateMatrixWorld(true);

  // Common space: source scene space and target parent (rig) space, both turned to face +Z.
  const srcSpace = facingFix(S, Q()).multiply(src.scene.getWorldQuaternion(Q()).invert());
  const parentQ = root.parent ? root.parent.getWorldQuaternion(Q()) : Q();
  const tgtSpace0 = parentQ.clone().invert();
  const tgtSpace = facingFix(T, tgtSpace0).multiply(tgtSpace0);
  const tgtSpaceInv = tgtSpace.clone().invert();

  const srcW = (b) => srcSpace.clone().multiply(b.getWorldQuaternion(Q()));
  const tgtW = (b) => tgtSpace.clone().multiply(b.getWorldQuaternion(Q()));
  const srcP = (b) => b.getWorldPosition(V()).applyQuaternion(srcSpace);
  const tgtP = (b) => b.getWorldPosition(V()).applyQuaternion(tgtSpace);
  const setTgtW = (b, w) => {
    const pw = b.parent.getWorldQuaternion(Q()).invert();
    b.quaternion.copy(pw.multiply(tgtSpaceInv.clone().multiply(w)));
    b.updateMatrixWorld(true);
  };

  // Remember the target pose so it can be restored afterwards.
  const saved = Object.values(T).map((b) => [b, b.quaternion.clone(), b.position.clone()]);

  // Source rest pose.
  const restMixer = new THREE.AnimationMixer(src.scene);
  restMixer.update(0);
  src.scene.updateMatrixWorld(true);
  const srcRestQ = {};
  const srcRestDir = {};
  for (const [n, c] of list) {
    srcRestQ[n] = srcW(S[n]);
    if (c && S[c]) srcRestDir[n] = srcP(S[c]).sub(srcP(S[n])).normalize();
  }
  const srcHipsRest = srcP(S.Hips);
  const srcSide = srcP(S.LeftUpLeg).sub(srcP(S.RightUpLeg));
  const srcFeetY = Math.min(srcP(S.LeftFoot).y, srcP(S.RightFoot).y);

  // Pose the target like the source rest, parents first.
  for (const [n, c] of list) {
    const b = T[n];
    if (n === "Hips") {
      const tf = frame(tgtP(T.Spine).sub(tgtP(b)), tgtP(T.LeftUpLeg).sub(tgtP(T.RightUpLeg)));
      const sf = frame(srcRestDir.Hips, srcSide);
      setTgtW(b, sf.multiply(tf.invert()).multiply(tgtW(b)));
      continue;
    }
    if (!c || !T[c] || !srcRestDir[n]) continue;
    const cur = tgtP(T[c]).sub(tgtP(b)).normalize();
    setTgtW(b, Q().setFromUnitVectors(cur, srcRestDir[n]).multiply(tgtW(b)));
  }
  const offset = {};
  for (const [n] of list) offset[n] = srcRestQ[n].clone().invert().multiply(tgtW(T[n]));
  for (const [b, q, p] of saved) {
    b.quaternion.copy(q);
    b.position.copy(p);
  }
  root.updateMatrixWorld(true);
  const tgtHipsRest = tgtP(T.Hips);
  const srcHipsHeight = srcHipsRest.y - srcFeetY;
  const k = srcHipsHeight > 0 ? targetHipsHeight / srcHipsHeight : 1;

  // Sample the source clip and bake target tracks.
  const fps = 30;
  const frames = Math.max(2, Math.round(clip.duration * fps) + 1);
  const times = new Float32Array(frames);
  const qv = Object.fromEntries(list.map(([n]) => [n, new Float32Array(frames * 4)]));
  const hv = new Float32Array(frames * 3);
  const mixer = new THREE.AnimationMixer(src.scene);
  mixer.clipAction(clip).play();
  for (let f = 0; f < frames; f++) {
    const t = Math.min(clip.duration, f / fps);
    times[f] = t;
    mixer.setTime(t);
    src.scene.updateMatrixWorld(true);
    for (const [n] of list) {
      setTgtW(T[n], srcW(S[n]).multiply(offset[n]));
      T[n].quaternion.toArray(qv[n], f * 4);
    }
    // Hips translation: the source's motion relative to its rest, scaled to the target's size.
    const d = srcP(S.Hips).sub(srcHipsRest).multiplyScalar(k);
    const wpos = tgtHipsRest.clone().add(d).applyQuaternion(tgtSpaceInv);
    T.Hips.parent.updateMatrixWorld(true);
    const local = T.Hips.parent.worldToLocal(wpos);
    local.toArray(hv, f * 3);
  }
  for (const [b, q, p] of saved) {
    b.quaternion.copy(q);
    b.position.copy(p);
  }
  root.updateMatrixWorld(true);

  const tracks = list.map(([n]) => new THREE.QuaternionKeyframeTrack(`${T[n].name}.quaternion`, times, qv[n]));
  tracks.push(new THREE.VectorKeyframeTrack(`${T.Hips.name}.position`, times, hv));
  return new THREE.AnimationClip(name, clip.duration, tracks);
}
