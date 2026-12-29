// Runtime model: holds the Three.js scene graph and exposes a small joint API.
import * as THREE from 'three';

const RAD2DEG = 180 / Math.PI;

/** A single movable joint (hinge / slide / ball / free) with its transform rig. */
export class MJCFJoint {
  /**
   * @param {object} desc joint descriptor from the parser
   * @param {{kind:string, pivot?:THREE.Group, inner?:THREE.Group, axis?:THREE.Vector3,
   *          anchor?:THREE.Vector3, frame?:THREE.Group}} rig
   */
  constructor(desc, rig) {
    this.desc = desc;
    this.name = desc.name;
    this.type = desc.type;
    this.bodyName = desc.bodyName;
    this.qposAddress = desc.qposAddress;
    this.dof = desc.dof;
    this.limited = Boolean(desc.limited && Array.isArray(desc.range));
    /** Raw range from the model (radians for angles), even when not enforced. */
    this.range = Array.isArray(desc.range) ? desc.range.slice() : null;
    this.axis = desc.axis ? new THREE.Vector3().fromArray(desc.axis) : null;
    this.anchor = new THREE.Vector3().fromArray(desc.anchor ?? [0, 0, 0]);
    this.rig = rig;
    this._base = desc.qpos0.slice();
    this._qpos = desc.qpos0.slice();
    this._apply();
  }

  /** Degrees for hinge joints, metres for slides, raw quaternion for ball/free. */
  get value() {
    if (this.type === 'hinge' || this.type === 'slide') return this._qpos[0];
    return this._qpos.slice();
  }

  get valueDegrees() {
    return this.type === 'hinge' ? this._qpos[0] * RAD2DEG : this._qpos[0];
  }

  setValue(value) {
    switch (this.type) {
      case 'hinge':
      case 'slide': {
        const v = Number(value);
        if (!Number.isFinite(v)) throw new Error(`关节 ${this.name} 需要数值`);
        this._qpos[0] = v;
        break;
      }
      case 'ball': {
        if (value instanceof THREE.Quaternion) {
          const q = value.clone().normalize();
          this._qpos = [q.w, q.x, q.y, q.z];
        } else if (Array.isArray(value) && value.length >= 4) {
          const q = new THREE.Quaternion(value[1], value[2], value[3], value[0]);
          if (q.lengthSq() < 1e-16) q.identity();
          q.normalize();
          this._qpos = [q.w, q.x, q.y, q.z];
        } else {
          throw new Error(`球关节 ${this.name} 需要四元数 [w, x, y, z]`);
        }
        break;
      }
      case 'free': {
        if (Array.isArray(value) && value.length >= 7) {
          this._qpos = value.slice(0, 7).map(Number);
          const q = new THREE.Quaternion(this._qpos[4], this._qpos[5], this._qpos[6], this._qpos[3]);
          if (q.lengthSq() < 1e-16) q.identity();
          q.normalize();
          this._qpos[3] = q.w;
          this._qpos[4] = q.x;
          this._qpos[5] = q.y;
          this._qpos[6] = q.z;
        } else if (value && typeof value === 'object') {
          const p = value.position;
          const qIn = value.quaternion;
          if (p) this._qpos[0] = p.x ?? p[0];
          if (p) this._qpos[1] = p.y ?? p[1];
          if (p) this._qpos[2] = p.z ?? p[2];
          if (qIn) {
            const q = qIn.isQuaternion ? qIn.clone().normalize() : new THREE.Quaternion(qIn[1], qIn[2], qIn[3], qIn[0]).normalize();
            this._qpos[3] = q.w;
            this._qpos[4] = q.x;
            this._qpos[5] = q.y;
            this._qpos[6] = q.z;
          }
        } else {
          throw new Error(`自由关节 ${this.name} 需要 7 元数组或 {position, quaternion}`);
        }
        break;
      }
      default:
        throw new Error(`未知关节类型 ${this.type}`);
    }
    this._apply();
    return this;
  }

  setValueDegrees(deg) {
    if (this.type !== 'hinge') return this.setValue(deg);
    return this.setValue(Number(deg) / RAD2DEG);
  }

  /** Set a slice of MuJoCo qpos (length = dof). */
  setQpos(segment) {
    if (!Array.isArray(segment) || segment.length !== this.dof) {
      throw new Error(`关节 ${this.name} 的 qpos 片段长度应为 ${this.dof}`);
    }
    if (this.type === 'hinge' || this.type === 'slide') {
      return this.setValue(segment[0]);
    }
    if (this.type === 'ball') return this.setValue(segment);
    if (this.type === 'free') return this.setValue(segment);
    return this;
  }

  getQpos() {
    return this._qpos.slice();
  }

  /** Restore the reference configuration (qpos0). */
  reset() {
    this._qpos = this._base.slice();
    this._apply();
    return this;
  }

  _apply() {
    const rig = this.rig;
    if (!rig) return;
    const q = this._qpos;
    switch (this.type) {
      case 'hinge':
        rig.pivot.quaternion.setFromAxisAngle(rig.axis, q[0]);
        break;
      case 'slide':
        rig.pivot.position.copy(rig.anchor).addScaledVector(rig.axis, q[0]);
        break;
      case 'ball': {
        const quat = new THREE.Quaternion(q[1], q[2], q[3], q[0]);
        if (quat.lengthSq() < 1e-16) quat.identity();
        rig.pivot.quaternion.copy(quat.normalize());
        break;
      }
      case 'free':
        rig.frame.position.set(q[0], q[1], q[2]);
        rig.frame.quaternion.set(q[4], q[5], q[6], q[3]);
        break;
      default:
        break;
    }
  }
}

/**
 * MJCFModel extends THREE.Group. Add it to any scene and drive it through
 * joints (setJointValue) or whole poses (setPose / applyKeyframe).
 */
export class MJCFModel extends THREE.Group {
  constructor(spec, meta = {}) {
    super();
    this.isMJCFModel = true;
    this.type = 'MJCFModel';
    this.spec = spec;
    this.modelName = spec.modelName;
    this.name = spec.modelName;
    this.stats = spec.stats;
    this.compiler = spec.compiler;
    this.actuators = spec.actuators ?? [];
    this.keyframes = (spec.keyframes ?? []).map((k) => ({ name: k.name, qpos: k.qpos.slice(), ctrl: k.ctrl.slice() }));
    this.diagnostics = meta.diagnostics ?? spec.warnings ?? [];
    this.fileName = meta.fileName ?? '';
    this.sourcePath = meta.sourcePath ?? null;
    this.meta = meta;
    this.triangleCount = meta.triangleCount ?? 0;

    /** @type {MJCFJoint[]} ordered by qpos address */
    this.joints = [];
    /** @type {Map<object, THREE.Group>} body descriptor → frame group */
    this.bodyFrames = new Map();
    /** @type {Map<string, THREE.Group>} */
    this.bodyFrameByName = new Map();

    this._visualMeshes = [];
    this._collisionMeshes = [];
    this._allMeshes = [];
    this._siteMeshes = [];
    this._visualMaterials = new Set();
    this._wireframe = false;
    this._collisionVisible = false;
    this._sitesVisible = false;
    this._boundsDirty = true;
  }

  /** @param {MJCFJoint} joint */
  addJoint(joint) {
    this.joints.push(joint);
    this.joints.sort((a, b) => a.qposAddress - b.qposAddress);
    return joint;
  }

  /** @param {string|number} id name or index in qpos order */
  getJoint(id) {
    if (typeof id === 'number') return this.joints[id] ?? null;
    return this.joints.find((j) => j.name === id) ?? null;
  }

  getJointNames() {
    return this.joints.map((j) => j.name);
  }

  getBodyFrame(name) {
    return this.bodyFrameByName.get(name) ?? null;
  }

  /** @param {string|number|MJCFJoint} ref @param {number|number[]} value */
  setJointValue(ref, value) {
    const joint = ref instanceof MJCFJoint ? ref : this.getJoint(ref);
    if (!joint) throw new Error(`未知关节 "${ref}"`);
    joint.setValue(value);
    // Closed chains defined by <equality> follow the joint that was set.
    if (this.equalitySolver?.active) this.equalitySolver.solve(joint);
    return this;
  }

  setJointValueDegrees(ref, degrees) {
    const joint = ref instanceof MJCFJoint ? ref : this.getJoint(ref);
    if (!joint) throw new Error(`未知关节 "${ref}"`);
    joint.setValueDegrees(degrees);
    if (this.equalitySolver?.active) this.equalitySolver.solve(joint);
    return this;
  }

  /** Flat MuJoCo qpos vector. */
  getPose() {
    const flat = [];
    for (const j of this.joints) flat.push(...j._qpos);
    return flat;
  }

  /**
   * Set the full pose.
   * - array: flat qpos in MuJoCo order (length = total DoF)
   * - object: { jointName: value }
   */
  setPose(pose) {
    if (Array.isArray(pose)) {
      for (const j of this.joints) {
        const seg = pose.slice(j.qposAddress, j.qposAddress + j.dof);
        if (seg.length === j.dof) j.setQpos(seg);
      }
    } else if (pose && typeof pose === 'object') {
      for (const [name, value] of Object.entries(pose)) {
        const joint = this.getJoint(name);
        if (joint) joint.setValue(value);
      }
    }
    return this;
  }

  resetPose() {
    for (const j of this.joints) j.reset();
    return this;
  }

  getKeyframe(ref) {
    if (typeof ref === 'number') return this.keyframes[ref] ?? null;
    return this.keyframes.find((k) => k.name === ref) ?? null;
  }

  /** Apply a <keyframe> qpos vector. Returns the keyframe, or null if not found/invalid. */
  applyKeyframe(ref) {
    const kf = this.getKeyframe(ref);
    if (!kf) return null;
    if (kf.qpos.length === 0) {
      this.resetPose();
    } else if (kf.qpos.length === this.getPose().length) {
      this.setPose(kf.qpos);
    } else {
      return null;
    }
    return kf;
  }

  /* --------------------------------------------------------------- display */

  /** Toggle a low-contrast CAD wireframe on all visual materials. */
  setWireframe(enabled) {
    enabled = Boolean(enabled);
    if (this._wireframe === enabled) return;
    this._wireframe = enabled;
    for (const m of this._visualMaterials) {
      if (!m.userData.restState) {
        m.userData.restState = {
          color: m.color.getHex(),
          wireframe: m.wireframe,
          roughness: m.roughness,
          metalness: m.metalness,
          clearcoat: m.clearcoat,
        };
      }
      const rest = m.userData.restState;
      if (enabled) {
        m.wireframe = true;
        m.color.setHex(0xd6deea);
        m.roughness = 0.85;
        m.metalness = 0;
        m.clearcoat = 0;
      } else {
        m.color.setHex(rest.color);
        m.wireframe = rest.wireframe;
        m.roughness = rest.roughness;
        m.metalness = rest.metalness;
        m.clearcoat = rest.clearcoat;
      }
      m.needsUpdate = true;
    }
  }

  get wireframe() {
    return this._wireframe;
  }

  setCollisionVisible(visible) {
    visible = Boolean(visible);
    this._collisionVisible = visible;
    for (const mesh of this._collisionMeshes) mesh.visible = visible;
  }

  get collisionVisible() {
    return this._collisionVisible;
  }

  setSitesVisible(visible) {
    visible = Boolean(visible);
    this._sitesVisible = visible;
    for (const mesh of this._siteMeshes) mesh.visible = visible;
  }

  get sitesVisible() {
    return this._sitesVisible;
  }

  /* ---------------------------------------------------------------- bounds */

  _boxFrom(meshes) {
    const box = new THREE.Box3();
    const tmp = new THREE.Box3();
    this.updateMatrixWorld(true);
    for (const mesh of meshes) {
      const g = mesh.geometry;
      if (!g) continue;
      if (!g.boundingBox) g.computeBoundingBox();
      if (!g.boundingBox) continue;
      tmp.copy(g.boundingBox).applyMatrix4(mesh.matrixWorld);
      box.union(tmp);
    }
    return box;
  }

  /** World-space bounds of the visible geometry (all geometry if none visible). */
  computeBounds() {
    let meshes = this._visualMeshes.filter((m) => m.geometry);
    if (meshes.length === 0) meshes = this._allMeshes;
    const box = this._boxFrom(meshes);
    if (box.isEmpty()) return this._boxFrom(this._allMeshes);
    return box;
  }

  /**
   * Lowest world-space Z occupied by the visible geometry (Infinity when the
   * model has no geometry). Used by the viewer's ground guard to keep joints
   * from sinking through the floor while dragging or animating.
   */
  getLowestZ() {
    let meshes = this._visualMeshes.filter((m) => m.geometry);
    if (meshes.length === 0) meshes = this._allMeshes;
    if (meshes.length === 0) return Infinity;
    this.updateMatrixWorld(true);
    let lowest = Infinity;
    for (const mesh of meshes) {
      const g = mesh.geometry;
      if (!g) continue;
      if (!g.boundingBox) g.computeBoundingBox();
      if (!g.boundingBox) continue;
      // The world matrix is affine: the lowest corner of the transformed box
      // is found by checking all eight corners (Box3.applyMatrix4 does this).
      const box = new THREE.Box3().copy(g.boundingBox).applyMatrix4(mesh.matrixWorld);
      if (box.min.z < lowest) lowest = box.min.z;
    }
    return lowest;
  }

  /** World-space bounds of one body and everything attached below it. */
  computeBodyBounds(bodyName) {
    const frame = this.getBodyFrame(bodyName);
    if (!frame) return null;
    const meshes = [];
    frame.traverse((o) => {
      if (o.isMesh && o.geometry && this._visualMeshes.includes(o)) meshes.push(o);
    });
    if (meshes.length === 0) {
      frame.traverse((o) => {
        if (o.isMesh && o.geometry && this._allMeshes.includes(o)) meshes.push(o);
      });
    }
    if (meshes.length === 0) {
      const b = new THREE.Box3().setFromObject(frame);
      return b.isEmpty() ? null : b;
    }
    return this._boxFrom(meshes);
  }

  /* --------------------------------------------------------------- cleanup */

  dispose() {
    const geometries = new Set();
    const materials = new Set(this._visualMaterials);
    this.traverse((o) => {
      if (o.isMesh) {
        if (o.geometry) geometries.add(o.geometry);
        if (o.material) {
          if (Array.isArray(o.material)) o.material.forEach((m) => materials.add(m));
          else materials.add(o.material);
        }
      }
    });
    for (const g of geometries) g.dispose();
    for (const m of materials) m.dispose();
    this.clear();
    this.joints = [];
    this._visualMeshes = [];
    this._collisionMeshes = [];
    this._allMeshes = [];
  }
}
