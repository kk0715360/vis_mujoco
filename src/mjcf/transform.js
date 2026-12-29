// Small math helpers that translate MuJoCo's orientation conventions
// (quat wxyz, axisangle, euler, xyaxes, zaxis, fromto) into THREE.js values.
import { Matrix4, Quaternion, Vector3 } from 'three';

const AXIS = {
  x: new Vector3(1, 0, 0),
  y: new Vector3(0, 1, 0),
  z: new Vector3(0, 0, 1),
};
const UP_Z = new Vector3(0, 0, 1);

export function isSet(value) {
  return value !== undefined && value !== null && value !== '';
}

/** Split a whitespace / comma separated numeric attribute into an array of numbers. */
export function numbersOf(value) {
  if (!isSet(value)) return null;
  if (Array.isArray(value)) return value.map((v) => Number(v));
  const parts = String(value).trim().split(/[\s,]+/).filter(Boolean);
  if (parts.length === 0) return null;
  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => !Number.isFinite(n))) return null;
  return nums;
}

export function numbersOr(value, count, fallback) {
  const nums = numbersOf(value);
  if (!nums) return fallback.slice();
  if (nums.length === 1 && count > 1) return new Array(count).fill(nums[0]);
  const out = fallback.slice();
  for (let i = 0; i < Math.min(count, nums.length); i++) out[i] = nums[i];
  return out;
}

/** Convert MJCF quaternion order (w x y z) to a THREE quaternion. */
export function quatFromWXYZ(w, x, y, z) {
  const q = new Quaternion(Number(x), Number(y), Number(z), Number(w));
  if (q.lengthSq() < 1e-16) return new Quaternion();
  return q.normalize();
}

/**
 * Euler angles following MuJoCo's convention: lower-case letters are intrinsic
 * (axes rotate with the frame), upper-case letters are extrinsic (fixed parent axes).
 * The default sequence is "xyz" (intrinsic).
 */
export function quatFromEuler(angles, sequence, angleScale) {
  const seq = (sequence && sequence.length === 3 ? sequence : 'xyz');
  const q = new Quaternion();
  for (let i = 0; i < 3; i++) {
    const ch = seq[i];
    const axis = AXIS[ch.toLowerCase()] ?? AXIS.z;
    const qi = new Quaternion().setFromAxisAngle(axis, (angles[i] ?? 0) * angleScale);
    if (ch === ch.toLowerCase()) {
      q.multiply(qi); // intrinsic: rotate around the new local axes
    } else {
      q.premultiply(qi); // extrinsic: rotate around the fixed parent axes
    }
  }
  return q.normalize();
}

/**
 * Resolve the orientation of a frame from its MJCF attributes.
 * Precedence follows the XML reference: quat, axisangle, euler, xyaxes, zaxis.
 */
export function frameQuaternion(attrs, ctx) {
  const angleScale = ctx?.angleScale ?? Math.PI / 180;
  const eulerseq = ctx?.eulerseq ?? 'xyz';

  const quat = numbersOf(attrs.quat);
  if (quat && quat.length >= 4) {
    return quatFromWXYZ(quat[0], quat[1], quat[2], quat[3]);
  }

  const axisangle = numbersOf(attrs.axisangle);
  if (axisangle && axisangle.length >= 4) {
    const axis = new Vector3(axisangle[0], axisangle[1], axisangle[2]);
    if (axis.lengthSq() < 1e-16) return new Quaternion();
    axis.normalize();
    return new Quaternion().setFromAxisAngle(axis, axisangle[3] * angleScale);
  }

  const euler = numbersOf(attrs.euler);
  if (euler && euler.length >= 3) {
    return quatFromEuler(euler, eulerseq, angleScale);
  }

  const xyaxes = numbersOf(attrs.xyaxes);
  if (xyaxes && xyaxes.length >= 6) {
    const x = new Vector3(xyaxes[0], xyaxes[1], xyaxes[2]);
    if (x.lengthSq() < 1e-16) x.set(1, 0, 0);
    x.normalize();
    const y = new Vector3(xyaxes[3], xyaxes[4], xyaxes[5]);
    y.addScaledVector(x, -y.dot(x));
    if (y.lengthSq() < 1e-16) {
      // pick any vector perpendicular to x
      y.set(0, 0, 1).cross(x);
      if (y.lengthSq() < 1e-16) y.set(1, 0, 0).cross(x);
    }
    y.normalize();
    const z = new Vector3().crossVectors(x, y);
    const m = new Matrix4().makeBasis(x, y, z);
    return new Quaternion().setFromRotationMatrix(m);
  }

  const zaxis = numbersOf(attrs.zaxis);
  if (zaxis && zaxis.length >= 3) {
    const dir = new Vector3(zaxis[0], zaxis[1], zaxis[2]);
    if (dir.lengthSq() < 1e-16) return new Quaternion();
    dir.normalize();
    return new Quaternion().setFromUnitVectors(UP_Z, dir);
  }

  return new Quaternion();
}

export function framePosition(attrs, fallback = [0, 0, 0]) {
  const pos = numbersOf(attrs.pos);
  if (!pos) return new Vector3(fallback[0], fallback[1], fallback[2]);
  return new Vector3(pos[0] ?? 0, pos[1] ?? 0, pos[2] ?? 0);
}

/**
 * fromto gives the two endpoints of a geom's long (z) axis.
 * Returns the midpoint, orientation and length of the segment, or null.
 */
export function fromtoTransform(fromto) {
  const v = numbersOf(fromto);
  if (!v || v.length < 6) return null;
  const a = new Vector3(v[0], v[1], v[2]);
  const b = new Vector3(v[3], v[4], v[5]);
  const dir = b.clone().sub(a);
  const length = dir.length();
  const position = a.clone().add(b).multiplyScalar(0.5);
  const quaternion =
    length > 1e-12 ? new Quaternion().setFromUnitVectors(UP_Z, dir.divideScalar(length)) : new Quaternion();
  return { position, quaternion, length };
}

/** Convert a THREE quaternion to the flat [w, x, y, z] array MuJoCo uses. */
export function quatToWXYZ(q) {
  return [q.w, q.x, q.y, q.z];
}
