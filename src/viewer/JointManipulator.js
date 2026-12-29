// JointManipulator — grab a link in the viewport and move its joint with the mouse.
//
// • Hinges: drag on a circular track around the joint axis (orbit mode). When the
//   axis points straight at the camera, a screen-space tangential drag is used.
// • Slides: drag along the projected joint axis.
// The manipulator only translates pointer gestures into a requested joint value;
// limits, ground protection and UI read-outs are handled by the application via
// the onChange callback.
import * as THREE from 'three';

const ACCENT = 0xff7a45;
const ACCENT_SELECTED = 0xffb066;
const ACCENT_DRAG = 0xffc699;

const _ndc = new THREE.Vector2();
const _raycaster = new THREE.Raycaster();
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _zAxis = new THREE.Vector3(0, 0, 1);

export class JointManipulator {
  /**
   * @param {object} options
   * @param {import('./Stage.js').Stage} options.stage
   * @param {() => (import('../mjcf/model.js').MJCFModel | null)} options.getModel
   * @param {(joint: any, value: number) => (number | void)} options.onChange
   *        Called with the requested (absolute) joint value. May clamp it.
   * @param {(joint: any) => void} [options.onDragStart]
   * @param {(joint: any) => void} [options.onDragEnd]
   * @param {(joint: any) => void} [options.onHover]
   * @param {(joint: any | null) => void} [options.onSelect]
   */
  constructor({ stage, getModel, onChange, onDragStart = null, onDragEnd = null, onHover = null, onSelect = null }) {
    this.stage = stage;
    this.canvas = stage.canvas;
    this.getModel = getModel;
    this.onChange = onChange;
    this.onDragStart = onDragStart;
    this.onDragEnd = onDragEnd;
    this.onHover = onHover;
    this.onSelect = onSelect;

    /** Whether link-picking and dragging is active (UI mode toggle). */
    this.enabled = false;
    /** Joint currently under the cursor, or the joint being dragged. */
    this.hovered = null;
    /** Joint picked in the viewport: its link is tinted and its ring stays visible. */
    this.selected = null;

    this._model = null;
    this._drag = null;
    this._pointer = null;
    this._hoverDirty = false;
    /** @type {{mesh: THREE.Mesh, original: THREE.Material, clone: THREE.Material}[]} */
    this._highlight = [];

    this._buildGizmo();
    this._bind();
  }

  /* ----------------------------------------------------------------- gizmo */

  _buildGizmo() {
    const material = () =>
      new THREE.MeshBasicMaterial({
        color: ACCENT,
        transparent: true,
        opacity: 0.92,
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
        side: THREE.DoubleSide,
        fog: false,
      });
    const ringMat = material();
    const slideMat = material();

    const group = new THREE.Group();
    group.name = 'joint-manipulator';
    group.visible = false;

    // Hinge ring: a torus in the local XY plane — its axis is local +Z.
    const ring = new THREE.Mesh(new THREE.TorusGeometry(1, 0.022, 8, 72), ringMat);
    ring.visible = false;
    ring.renderOrder = 30;
    ring.frustumCulled = false;

    // Slide handle: shaft with an arrow head at both ends, along local ±Z.
    const slide = new THREE.Group();
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.011, 1.7, 10), slideMat);
    shaft.rotation.x = Math.PI / 2;
    const tip = 0.05;
    const len = 0.16;
    const headA = new THREE.Mesh(new THREE.ConeGeometry(tip, len, 14), slideMat);
    headA.rotation.x = Math.PI / 2;
    headA.position.z = 0.85 + len / 2;
    const headB = new THREE.Mesh(new THREE.ConeGeometry(tip, len, 14), slideMat);
    headB.rotation.x = -Math.PI / 2;
    headB.position.z = -(0.85 + len / 2);
    slide.add(shaft, headA, headB);
    for (const mesh of slide.children) {
      mesh.renderOrder = 30;
      mesh.frustumCulled = false;
    }
    slide.visible = false;

    group.add(ring, slide);
    this.stage.scene.add(group);

    this._gizmo = group;
    this._gizmoRing = ring;
    this._gizmoSlide = slide;
    this._gizmoMaterials = [ringMat, slideMat];
  }

  _hideGizmo() {
    this._gizmo.visible = false;
  }

  _showGizmoFor(joint) {
    const hinge = joint.type === 'hinge';
    this._gizmoRing.visible = hinge;
    this._gizmoSlide.visible = !hinge;
    const dragging = this._drag?.joint === joint;
    const selected = joint === this.selected;
    for (const m of this._gizmoMaterials) {
      m.color.setHex(dragging ? ACCENT_DRAG : selected ? ACCENT_SELECTED : ACCENT);
      m.opacity = dragging ? 1 : selected ? 0.98 : 0.85;
    }
    this._gizmo.visible = true;
    this._syncGizmo(joint);
  }

  _syncGizmo(joint = this._drag?.joint || this.hovered) {
    if (!joint || !this.enabled || !this._model) return;
    const pivot = joint.rig?.pivot;
    if (!pivot) return;
    pivot.getWorldPosition(_v1);
    pivot.getWorldQuaternion(_quat);
    _v2.copy(joint.axis).applyQuaternion(_quat);
    if (_v2.lengthSq() < 1e-10) return;
    _v2.normalize();
    const scale = Math.max(0.04, Math.min(0.2, (this.stage.modelRadius || 0.6) * 0.16));
    this._gizmo.position.copy(_v1);
    this._gizmo.quaternion.setFromUnitVectors(_zAxis, _v2);
    this._gizmo.scale.setScalar(scale);
  }

  /* ---------------------------------------------------------------- events */

  _bind() {
    // Capture on the stage container so a grabbed link wins over OrbitControls
    // (which listens on the canvas) before the pointerdown reaches the canvas.
    this._down = (event) => this._handlePointerDown(event);
    this._move = (event) => {
      this._pointer = { x: event.clientX, y: event.clientY, pointerId: event.pointerId };
      this._hoverDirty = true;
    };
    this._up = (event) => {
      if (!this._drag || event.pointerId !== this._drag.pointerId) return;
      this._endDrag();
    };
    this._blur = () => this._endDrag();
    this._leave = () => {
      if (this._drag) return;
      this._pointer = null;
      this._hoverDirty = true;
    };
    this.stage.container.addEventListener('pointerdown', this._down, true);
    window.addEventListener('pointermove', this._move, { passive: true });
    window.addEventListener('pointerup', this._up);
    window.addEventListener('pointercancel', this._up);
    window.addEventListener('blur', this._blur);
    this.canvas.addEventListener('pointerleave', this._leave);
  }

  _handlePointerDown(event) {
    if (!this.enabled) return;
    const model = this.getModel();
    if (!model) return;
    if (event.target !== this.canvas) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;

    this._ensureModel(model);
    const hit = this._pick(event.clientX, event.clientY);
    if (!hit) {
      this._setSelected(null);
      return;
    }
    const joint = this._jointForMesh(hit.object);
    if (!joint) {
      this._setSelected(null);
      return;
    }

    // Picking a link selects its joint: the link is tinted until another joint
    // is picked (or the mode is switched off).
    this._setSelected(joint);

    // Take over the gesture from OrbitControls.
    event.stopPropagation();
    event.preventDefault();

    this._pointer = { x: event.clientX, y: event.clientY, pointerId: event.pointerId };
    if (!this._beginDrag(joint, hit, event)) return;
  }

  _pointerNdc(x, y) {
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const nx = ((x - rect.left) / rect.width) * 2 - 1;
    const ny = -((y - rect.top) / rect.height) * 2 + 1;
    if (nx < -1 || nx > 1 || ny < -1 || ny > 1) return null;
    return { nx, ny, rect };
  }

  _rayAt(x, y) {
    const p = this._pointerNdc(x, y);
    if (!p) return null;
    _ndc.set(p.nx, p.ny);
    _raycaster.setFromCamera(_ndc, this.stage.camera);
    return _raycaster.ray;
  }

  _pick(x, y) {
    const model = this._model;
    if (!model) return null;
    const ray = this._rayAt(x, y);
    if (!ray) return null;
    const visual = model._visualMeshes.filter((m) => m.geometry && m.visible);
    const meshes = visual.length ? visual : model._allMeshes.filter((m) => m.geometry && m.visible);
    model.updateMatrixWorld(true);
    const hits = _raycaster.intersectObjects(meshes, false);
    return hits.length ? hits[0] : null;
  }

  /** Nearest ancestor body (walking up the three.js tree) that owns a hinge/slide. */
  _jointForMesh(mesh) {
    const model = this._model;
    if (!model) return null;
    const seen = new Set();
    let node = mesh;
    while (node) {
      const name = node.userData?.bodyName;
      if (name && !seen.has(name) && (node.userData?.isMJCFBody || node === mesh)) {
        seen.add(name);
        const joint = model.joints.find(
          (j) => j.bodyName === name && (j.type === 'hinge' || j.type === 'slide'),
        );
        if (joint) return joint;
      }
      node = node.parent;
    }
    return null;
  }

  /** Convert a world point to canvas-relative pixels (null when behind the camera). */
  _toScreen(point, rect) {
    _v3.copy(point).project(this.stage.camera);
    if (_v3.z < -1 || _v3.z > 1) return null;
    return {
      x: (_v3.x * 0.5 + 0.5) * rect.width,
      y: (-_v3.y * 0.5 + 0.5) * rect.height,
    };
  }

  /* ------------------------------------------------------------------ drag */

  _beginDrag(joint, hit, event) {
    const model = this._model;
    const pivot = joint.rig?.pivot;
    if (!pivot) return false;
    const anchor = new THREE.Vector3();
    pivot.getWorldPosition(anchor);
    const quat = new THREE.Quaternion();
    pivot.getWorldQuaternion(quat);
    const axis = joint.axis.clone().applyQuaternion(quat).normalize();
    if (axis.lengthSq() < 1e-10) return false;

    const rect = this.canvas.getBoundingClientRect();
    const drag = {
      joint,
      pointerId: event.pointerId,
      anchor,
      axis,
      lastX: event.clientX,
      lastY: event.clientY,
      travel: 0,
      mode: joint.type === 'hinge' ? 'orbit' : 'slide',
      lastAngle: 0,
      target: joint.value,
    };

    if (joint.type === 'hinge') {
      // Orbit around the joint axis in the plane through the anchor.
      const ray = this._rayAt(event.clientX, event.clientY);
      let ready = false;
      if (ray && Math.abs(ray.direction.dot(axis)) > 0.14) {
        const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(axis, anchor);
        const p = ray.intersectPlane(plane, _v1);
        if (p) {
          const radial = _v2.copy(p).sub(anchor);
          radial.addScaledVector(axis, -radial.dot(axis));
          if (radial.lengthSq() > 1e-8) {
            drag.plane = plane;
            drag.startRadial = radial.clone().normalize();
            ready = true;
          }
        }
      }
      if (!ready) {
        // Axis points at the camera: rotate by dragging tangentially on screen.
        const radial = _v2.copy(hit.point).sub(anchor);
        radial.addScaledVector(axis, -radial.dot(axis));
        if (radial.lengthSq() < 1e-8) {
          // Grabbed exactly on the axis: pick any perpendicular radial.
          radial.set(1, 0, 0);
          if (Math.abs(axis.x) > 0.9) radial.set(0, 1, 0);
          radial.addScaledVector(axis, -radial.dot(axis));
        }
        const tangent = _v3.crossVectors(axis, radial); // world units per radian
        const step = Math.max(0.03, 0.06 / Math.max(1e-6, Math.hypot(tangent.x, tangent.y, tangent.z)));
        const p0 = this._toScreen(anchor, rect);
        const p1 = this._toScreen(new THREE.Vector3().copy(anchor).addScaledVector(tangent, step), rect);
        if (!p0 || !p1) return false;
        const gx = (p1.x - p0.x) / step;
        const gy = (p1.y - p0.y) / step;
        const len2 = gx * gx + gy * gy;
        if (!Number.isFinite(len2) || Math.sqrt(len2) < 8) return false; // too edge-on
        drag.mode = 'screen';
        drag.gain = { x: gx, y: gy, len2 };
      }
    } else {
      // Slide: drag along the projected axis.
      const p0 = this._toScreen(anchor, rect);
      const p1 = this._toScreen(new THREE.Vector3().copy(anchor).addScaledVector(axis, 0.1), rect);
      if (!p0 || !p1) return false;
      const gx = (p1.x - p0.x) / 0.1;
      const gy = (p1.y - p0.y) / 0.1;
      const len2 = gx * gx + gy * gy;
      if (!Number.isFinite(len2) || Math.sqrt(len2) < 12) return false; // axis points at the camera
      drag.gain = { x: gx, y: gy, len2 };
    }

    this._drag = drag;
    this.hovered = joint;
    this._hoverDirty = false;
    this.stage.controls.enabled = false;
    this.canvas.style.cursor = 'grabbing';
    this._showGizmoFor(joint);
    try {
      this.canvas.setPointerCapture(event.pointerId);
    } catch {
      /* synthetic pointers have no active capture */
    }
    this.onDragStart?.(joint);
    return true;
  }

  _updateDrag(dt = 1 / 60) {
    const d = this._drag;
    if (!d) return;

    const p = this._pointer;
    if (p) {
      const dx = p.x - d.lastX;
      const dy = p.y - d.lastY;
      if (dx !== 0 || dy !== 0) {
        d.lastX = p.x;
        d.lastY = p.y;
        d.travel += Math.abs(dx) + Math.abs(dy);
        if (d.travel >= 1.5) {
          // ignore the jitter of a plain click
          let delta = 0;
          if (d.mode === 'orbit') {
            const ray = this._rayAt(p.x, p.y);
            const hitPoint = ray ? ray.intersectPlane(d.plane, _v1) : null;
            if (hitPoint) {
              const radial = _v2.copy(hitPoint).sub(d.anchor);
              radial.addScaledVector(d.axis, -radial.dot(d.axis));
              if (radial.lengthSq() > 1e-10) {
                radial.normalize();
                const angle = Math.atan2(d.axis.dot(_v3.crossVectors(d.startRadial, radial)), d.startRadial.dot(radial));
                let da = angle - d.lastAngle;
                da = Math.atan2(Math.sin(da), Math.cos(da));
                d.lastAngle = angle;
                delta = da;
              }
            }
          } else {
            const g = d.gain;
            delta = (dx * g.x + dy * g.y) / g.len2;
          }
          // The drag accumulates an absolute target; the joint follows it with
          // a short exponential ease so motion stays silky between pointer
          // events / frames.
          if (Number.isFinite(delta)) d.target += delta;
        }
      }
    }

    const current = d.joint.value;
    if (typeof current !== 'number' || !Number.isFinite(d.target)) return;
    const remaining = d.target - current;
    if (Math.abs(remaining) > 1e-5) {
      const alpha = 1 - Math.exp(-Math.max(0, dt) / 0.05);
      this.onChange?.(d.joint, current + remaining * alpha);
      // If the guard refuses the move, stop pushing against it: re-anchor the
      // target at the reached value so reversing the pointer responds at once.
      if (d.joint.value === current) {
        d.stalled = (d.stalled || 0) + 1;
        if (d.stalled >= 3) d.target = current;
      } else {
        d.stalled = 0;
      }
      this._syncGizmo(d.joint);
    } else {
      d.stalled = 0;
    }
  }

  _endDrag(apply = true) {
    const d = this._drag;
    if (!d) return;
    this._drag = null;
    try {
      if (this.canvas.hasPointerCapture?.(d.pointerId)) this.canvas.releasePointerCapture(d.pointerId);
    } catch {
      /* ignore */
    }
    this.stage.controls.enabled = true;
    this.canvas.style.cursor = '';
    this._hoverDirty = true;
    // Settle on the requested target (skipped when the model is being replaced).
    if (apply && typeof d.joint.value === 'number' && Number.isFinite(d.target) && Math.abs(d.target - d.joint.value) > 1e-9) {
      this.onChange?.(d.joint, d.target);
    }
    this.onDragEnd?.(d.joint);
    if (this.enabled && this.hovered === d.joint) this._syncGizmo(d.joint);
  }

  /* --------------------------------------------------------------- per frame */

  update(dt = 1 / 60) {
    const model = this.getModel();
    if (model !== this._model) this._ensureModel(model);

    if (!this.enabled) {
      if (this._gizmo.visible) this._hideGizmo();
      return;
    }
    if (!this._model) {
      if (this._gizmo.visible) this._hideGizmo();
      return;
    }

    if (this._drag) {
      this._updateDrag(dt);
      return;
    }

    if (this._pointer && this._hoverDirty) {
      this._hoverDirty = false;
      const hit = this._pick(this._pointer.x, this._pointer.y);
      const joint = hit ? this._jointForMesh(hit.object) : null;
      if (joint !== this.hovered) {
        this.hovered = joint;
        this.onHover?.(joint);
      }
      this.canvas.style.cursor = joint ? 'grab' : '';
    }

    // The hovered ring previews what a press would grab; without hover the
    // selected joint keeps its ring so the selection stays visible. This also
    // follows joints moved by animation or the sliders.
    const focus = this.hovered || this.selected;
    if (focus) this._showGizmoFor(focus);
    else this._hideGizmo();
  }

  _ensureModel(model) {
    if (this._drag) this._endDrag(false);
    this._model = model || null;
    this._setSelected(null);
    this.hovered = null;
    this._pointer = null;
    this._hoverDirty = false;
    this._hideGizmo();
    this.canvas.style.cursor = '';
    if (this.stage.controls) this.stage.controls.enabled = true;
  }

  /* ---------------------------------------------------------------- control */

  setEnabled(on) {
    on = Boolean(on);
    if (this.enabled === on) return;
    this.enabled = on;
    if (!on) {
      this._endDrag();
      this._setSelected(null);
      this.hovered = null;
      this._hideGizmo();
      this.canvas.style.cursor = '';
      this._hoverDirty = Boolean(this._pointer);
    } else {
      this._hoverDirty = true;
    }
  }

  /* -------------------------------------------------------------- selection */

  _setSelected(joint) {
    const next = joint || null;
    if (next === this.selected) return;
    this.selected = next;
    this._applyHighlight();
    this.onSelect?.(next);
  }

  /** Tint the visual meshes of the selected joint's link (clones materials). */
  _applyHighlight() {
    this._clearHighlight();
    const joint = this.selected;
    if (!joint || !this._model) return;
    const accent = new THREE.Color(ACCENT);
    for (const mesh of this._model._visualMeshes) {
      if (!mesh.geometry || mesh.userData?.bodyName !== joint.bodyName) continue;
      const original = mesh.material;
      if (!original || Array.isArray(original) || typeof original.clone !== 'function') continue;
      const clone = original.clone();
      if (clone.color) clone.color.lerp(accent, 0.55);
      if (clone.emissive) {
        clone.emissive.lerp(accent, 0.65);
        clone.emissiveIntensity = Math.max(clone.emissiveIntensity || 0, 0.32);
      }
      clone.needsUpdate = true;
      mesh.material = clone;
      this._highlight.push({ mesh, original, clone });
    }
  }

  _clearHighlight() {
    for (const h of this._highlight) {
      if (h.mesh.material === h.clone) h.mesh.material = h.original;
      h.clone.dispose();
    }
    this._highlight = [];
  }

  /** Rebuild the tint from the current materials (e.g. after wireframe toggles). */
  refreshHighlight() {
    if (this.selected) this._applyHighlight();
  }

  clearSelection() {
    this._setSelected(null);
  }

  /** Re-evaluate hover from the last known pointer position. */
  refresh() {
    this._hoverDirty = true;
  }

  dispose() {
    this._endDrag();
    this.stage.container.removeEventListener('pointerdown', this._down, true);
    window.removeEventListener('pointermove', this._move);
    window.removeEventListener('pointerup', this._up);
    window.removeEventListener('pointercancel', this._up);
    window.removeEventListener('blur', this._blur);
    this.canvas.removeEventListener('pointerleave', this._leave);
    this.stage.scene.remove(this._gizmo);
    this._gizmo.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
    });
    for (const m of this._gizmoMaterials) m.dispose();
    this._clearHighlight();
  }
}
