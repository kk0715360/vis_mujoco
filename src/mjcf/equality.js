// Kinematic coupling for MuJoCo <equality> constraints (connect / joint).
//
// MuJoCo enforces these equations inside its physics solver. This viewer is a
// pure kinematics page, so a closed-chain mechanism such as the xArm7 four-bar
// gripper would fall apart when its joints are moved one by one. EqualitySolver
// projects the remaining joints back onto the constraint manifold with a small
// damped least-squares (Levenberg–Marquardt) iteration, keeping the driven
// joint fixed.
//
//   <equality><connect body1="a" body2="b" anchor="x y z"/>   a, b coincide
//   <equality><joint joint1="a" joint2="b" polycoef="0 1 0 0 0"/>  a == b
//
// The connect anchor is given in body1's frame; the matching point in body2 is
// the point that coincides with it in the reference configuration (qpos0) —
// the same rule the MuJoCo compiler uses.
import * as THREE from 'three';

const TOL = 1e-7; // metres (connect) / radians (joint equality)
const MAX_ITER = 30;
const FD_HINGE = 1e-4; // rad
const FD_SLIDE = 1e-5; // m
const MAX_STEP = 0.3; // per-iteration joint change limit

function isScalar(joint) {
  return joint && (joint.type === 'hinge' || joint.type === 'slide');
}

/** Row-major n×n Gaussian elimination with partial pivoting. Returns x or null. */
function solveLinear(A, b, n) {
  const M = A.slice();
  const y = Float64Array.from(b);
  for (let col = 0; col < n; col += 1) {
    let piv = col;
    for (let r = col + 1; r < n; r += 1) {
      if (Math.abs(M[r * n + col]) > Math.abs(M[piv * n + col])) piv = r;
    }
    if (Math.abs(M[piv * n + col]) < 1e-14) return null;
    if (piv !== col) {
      for (let c = col; c < n; c += 1) {
        const t = M[col * n + c];
        M[col * n + c] = M[piv * n + c];
        M[piv * n + c] = t;
      }
      const ty = y[col];
      y[col] = y[piv];
      y[piv] = ty;
    }
    const d = M[col * n + col];
    for (let r = col + 1; r < n; r += 1) {
      const f = M[r * n + col] / d;
      if (f === 0) continue;
      for (let c = col; c < n; c += 1) M[r * n + c] -= f * M[col * n + c];
      y[r] -= f * y[col];
    }
  }
  const x = new Float64Array(n);
  for (let r = n - 1; r >= 0; r -= 1) {
    let s = y[r];
    for (let c = r + 1; c < n; c += 1) s -= M[r * n + c] * x[c];
    x[r] = s / M[r * n + r];
  }
  return x;
}

export class EqualitySolver {
  /** @param {import('./model.js').MJCFModel} model */
  constructor(model) {
    this.model = model;
    /** @type {Array<object>} */
    this.constraints = [];
    /** Numeric joints whose value takes part in some constraint. */
    this.variables = [];
    this.variableNames = new Set();
    this.warnings = [];
    /** @type {Map<string,string|null>} */
    this._parents = new Map();
    for (const body of model.spec?.bodies ?? []) this._parents.set(body.name, body.parentName ?? null);
    this._p1 = new THREE.Vector3();
    this._p2 = new THREE.Vector3();

    const specs = model.spec?.equalities ?? [];
    if (specs.length === 0) return;
    const saved = model.getPose();
    try {
      // Connect anchors are defined by the reference configuration (qpos0).
      if (specs.some((s) => s.type === 'connect')) model.resetPose();
      model.updateMatrixWorld(true);
      for (const eq of specs) {
        if (eq.type === 'joint') this._addJoint(eq);
        else if (eq.type === 'connect') this._addConnect(eq);
      }
    } finally {
      model.setPose(saved);
      model.updateMatrixWorld(true);
    }
  }

  get active() {
    return this.constraints.length > 0;
  }

  /** True when the joint takes part in (or drives) an equality constraint. */
  involves(joint) {
    return Boolean(joint) && this.variableNames.has(joint.name);
  }

  _warn(message) {
    this.warnings.push(message);
    if (Array.isArray(this.model.diagnostics) && !this.model.diagnostics.includes(message)) {
      this.model.diagnostics.push(message);
    }
  }

  _chain(bodyName) {
    const names = new Set();
    let current = bodyName;
    while (current) {
      names.add(current);
      current = this._parents.get(current) ?? null;
    }
    return names;
  }

  _addVariables(joints) {
    for (const joint of joints) {
      if (!this.variableNames.has(joint.name)) {
        this.variableNames.add(joint.name);
        this.variables.push(joint);
      }
    }
  }

  _addConnect(eq) {
    const body1 = eq.body1 === 'world' ? null : this.model.getBodyFrame(eq.body1);
    const body2 = !eq.body2 || eq.body2 === 'world' ? null : this.model.getBodyFrame(eq.body2);
    if ((eq.body1 !== 'world' && !body1) || (eq.body2 && eq.body2 !== 'world' && !body2)) {
      this._warn(`equality/connect "${eq.name}" 引用了不存在的 body，已跳过`);
      return;
    }
    const chain1 = eq.body1 === 'world' ? new Set() : this._chain(eq.body1);
    const chain2 = !eq.body2 || eq.body2 === 'world' ? new Set() : this._chain(eq.body2);
    // Joints above both bodies move them together and do not affect the
    // constraint; only the symmetric difference of the two chains matters.
    const relevant = this.model.joints.filter((j) => chain1.has(j.bodyName) !== chain2.has(j.bodyName));
    const unsupported = relevant.find((j) => !isScalar(j));
    if (unsupported) {
      this._warn(
        `equality/connect "${eq.name}" 涉及非铰链/滑动的关节 "${unsupported.name}"，当前仅支持铰链与滑动关节，已跳过`,
      );
      return;
    }
    const anchor1 = new THREE.Vector3().fromArray(eq.anchor);
    this.model.updateMatrixWorld(true);
    const world = body1 ? body1.localToWorld(anchor1.clone()) : anchor1.clone();
    const anchor2 = body2 ? body2.worldToLocal(world.clone()) : null;
    this.constraints.push({
      kind: 'connect',
      name: eq.name,
      frame1: body1,
      frame2: body2,
      anchor1,
      anchor2,
      target: world, // used when body2 is the world frame
      joints: relevant,
    });
    this._addVariables(relevant);
  }

  _addJoint(eq) {
    const j1 = this.model.getJoint(eq.joint1);
    const j2 = eq.joint2 ? this.model.getJoint(eq.joint2) : null;
    if (!j1 || (eq.joint2 && !j2)) {
      this._warn(`equality/joint "${eq.name}" 引用了不存在的关节，已跳过`);
      return;
    }
    if (!isScalar(j1) || (j2 && !isScalar(j2))) {
      this._warn(`equality/joint "${eq.name}" 只支持铰链与滑动关节，已跳过`);
      return;
    }
    const poly = Array.isArray(eq.polycoef) && eq.polycoef.length >= 2 ? eq.polycoef : [0, 1, 0, 0, 0];
    this.constraints.push({ kind: 'joint', name: eq.name, j1, j2, poly });
    this._addVariables([j1]);
    if (j2) this._addVariables([j2]);
  }

  _residualCount() {
    let n = 0;
    for (const c of this.constraints) n += c.kind === 'connect' ? 3 : 1;
    return n;
  }

  /** Fill out[] with the current constraint violations. Returns the count. */
  _residual(out) {
    this.model.updateMatrixWorld(true);
    const p1 = this._p1;
    const p2 = this._p2;
    let n = 0;
    for (const c of this.constraints) {
      if (c.kind === 'connect') {
        if (c.frame1) p1.copy(c.anchor1).applyMatrix4(c.frame1.matrixWorld);
        else p1.copy(c.anchor1);
        if (c.frame2) p2.copy(c.anchor2).applyMatrix4(c.frame2.matrixWorld);
        else p2.copy(c.target);
        out[n] = p1.x - p2.x;
        out[n + 1] = p1.y - p2.y;
        out[n + 2] = p1.z - p2.z;
        n += 3;
      } else {
        const q1 = c.j1.value;
        const q2 = c.j2 ? c.j2.value : 0;
        const a = c.poly;
        const rhs = a[0] + q2 * (a[1] + q2 * (a[2] + q2 * (a[3] + q2 * (a[4] ?? 0))));
        out[n] = q1 - rhs;
        n += 1;
      }
    }
    return n;
  }

  /**
   * Satisfy the constraints.
   * @param {import('./model.js').MJCFJoint|null} fixed joint the user drives —
   *   it stays at its current value while every other coupled joint adapts.
   *   Pass null to project the whole pose onto the manifold (nearest solution).
   * @returns {boolean} true when the constraints could be satisfied.
   */
  solve(fixed = null) {
    if (this.constraints.length === 0) return true;
    // Moving a joint that is not part of any constraint cannot break them.
    if (fixed && !this.variableNames.has(fixed.name)) return true;
    const vars = fixed ? this.variables.filter((j) => j !== fixed) : this.variables.slice();
    const n = vars.length;
    const m = this._residualCount();
    const r = new Float64Array(m);
    const rr = new Float64Array(m);
    if (n === 0) {
      this._residual(r);
      for (let k = 0; k < m; k += 1) if (Math.abs(r[k]) > 1e-5) return false;
      return true;
    }

    const initial = vars.map((j) => j.value);
    const x = initial.slice();
    let count = this._residual(r);
    let err = 0;
    let maxErr = 0;
    for (let k = 0; k < count; k += 1) {
      err += r[k] * r[k];
      maxErr = Math.max(maxErr, Math.abs(r[k]));
    }
    if (maxErr <= TOL) return true;

    const J = new Float64Array(m * n);
    const A = new Float64Array(n * n);
    const g = new Float64Array(n);
    let lambda = 1e-8;
    let converged = false;

    for (let iter = 0; iter < MAX_ITER && !converged; iter += 1) {
      // Forward-difference Jacobian. Joint setter also updates the transform.
      for (let i = 0; i < n; i += 1) {
        const joint = vars[i];
        const base = joint.value;
        const h = joint.type === 'hinge' ? FD_HINGE : FD_SLIDE;
        joint.setValue(base + h);
        count = this._residual(rr);
        joint.setValue(base);
        for (let k = 0; k < count; k += 1) J[k * n + i] = (rr[k] - r[k]) / h;
      }

      let accepted = false;
      for (let attempt = 0; attempt < 7 && !accepted; attempt += 1) {
        // Normal equations: (JᵀJ + λI) δ = −Jᵀr
        for (let i = 0; i < n; i += 1) {
          for (let j = 0; j < n; j += 1) {
            let s = 0;
            for (let k = 0; k < count; k += 1) s += J[k * n + i] * J[k * n + j];
            A[i * n + j] = s + (i === j ? lambda : 0);
          }
          let s = 0;
          for (let k = 0; k < count; k += 1) s += J[k * n + i] * r[k];
          g[i] = -s;
        }
        const delta = solveLinear(A, g, n);
        if (!delta) {
          lambda *= 10;
          continue;
        }
        let maxStep = 0;
        for (let i = 0; i < n; i += 1) maxStep = Math.max(maxStep, Math.abs(delta[i]));
        const scale = maxStep > MAX_STEP ? MAX_STEP / maxStep : 1;
        for (let i = 0; i < n; i += 1) vars[i].setValue(x[i] + delta[i] * scale);
        count = this._residual(rr);
        let errNew = 0;
        let maxNew = 0;
        for (let k = 0; k < count; k += 1) {
          errNew += rr[k] * rr[k];
          maxNew = Math.max(maxNew, Math.abs(rr[k]));
        }
        if (errNew < err) {
          for (let i = 0; i < n; i += 1) x[i] += delta[i] * scale;
          r.set(rr);
          err = errNew;
          maxErr = maxNew;
          lambda = Math.max(lambda * 0.3, 1e-12);
          accepted = true;
        } else {
          for (let i = 0; i < n; i += 1) vars[i].setValue(x[i]);
          lambda *= 10;
        }
      }
      if (!accepted) break;
      converged = maxErr <= TOL;
    }

    if (!converged) {
      for (let i = 0; i < n; i += 1) vars[i].setValue(initial[i]);
      return false;
    }
    return true;
  }
}
