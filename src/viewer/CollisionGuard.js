// CollisionGuard — triangle-accurate self-collision checks for articulated models.
//
// The viewer has no physics engine, so continuous joint motion (sliders, the demo
// animation, viewport dragging) is guarded with a lightweight "would this pose
// make two separate links interpenetrate?" test:
//
//   • every visual mesh is assigned to its owning body (mesh.userData.bodyName);
//   • pairs of bodies are skipped when they are the same body or direct
//     parent/child (adjacent links normally touch at their joint);
//   • pairs that already overlap in the pose the model was loaded with are
//     treated as intentional (e.g. parallel-link gripper parts) and ignored;
//   • a broad-phase AABB pass rejects most pairs cheaply, and only pairs whose
//     bounds overlap are checked with three-mesh-bvh triangle intersection.
//
// The guard only answers "does the current pose contain a collision?" — the
// application decides whether to reject or scale back a joint change.
import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';

/** BVH trees are expensive to build; geometries are shared so cache globally. */
const bvhCache = new WeakMap();
const _rel = new THREE.Matrix4();
const _box = new THREE.Box3();

const BVH_OPTIONS = { maxLeafTris: 8 };

// Both meshes need a tree: MeshBVH#intersectsGeometry only recurses through the
// second geometry's tree when `otherGeometry.boundsTree` exists — without it,
// every triangle of the other link is tested one by one (~40x slower).
function bvhFor(geometry) {
  let bvh = bvhCache.get(geometry);
  if (!bvh) {
    bvh = geometry.boundsTree || new MeshBVH(geometry, BVH_OPTIONS);
    bvhCache.set(geometry, bvh);
  }
  if (geometry.boundsTree !== bvh) geometry.boundsTree = bvh;
  return bvh;
}

function pairKey(a, b) {
  return a.name < b.name ? `${a.name}|${b.name}` : `${b.name}|${a.name}`;
}

export class CollisionGuard {
  /**
   * The model must already be in its initial (loaded / home) pose: pairs that
   * intersect right now are remembered as "designed overlaps" and never block.
   * @param {import('../mjcf/model.js').MJCFModel} model
   */
  constructor(model) {
    this.model = model;
    /** @type {{name: string, parentName: string|null, meshes: THREE.Mesh[], box: THREE.Box3}[]} */
    this.bodies = [];
    this.pairs = [];
    this.initialOverlaps = [];
    this._byName = new Map();
    this._build();

    const started = performance.now();
    this._markInitialOverlaps();
    this.buildMs = performance.now() - started;
  }

  _build() {
    const model = this.model;
    const descByName = new Map();
    for (const b of model.spec?.bodies || []) descByName.set(b.name, b);

    for (const mesh of model._visualMeshes) {
      const name = mesh.userData?.bodyName;
      if (!name || !mesh.geometry) continue;
      if (mesh.userData?.kind && mesh.userData.kind !== 'visual') continue;
      let body = this._byName.get(name);
      if (!body) {
        if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
        body = {
          name,
          parentName: descByName.get(name)?.parentName ?? null,
          meshes: [],
          box: new THREE.Box3(),
        };
        this._byName.set(name, body);
        this.bodies.push(body);
      }
      body.meshes.push(mesh);
    }
    for (const body of this.bodies) {
      for (const mesh of body.meshes) {
        if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      }
    }
    const bodies = this.bodies;
    for (let i = 0; i < bodies.length; i += 1) {
      for (let j = i + 1; j < bodies.length; j += 1) {
        const a = bodies[i];
        const b = bodies[j];
        if (a.parentName === b.name || b.parentName === a.name) continue; // adjacent links
        this.pairs.push({ a, b, key: pairKey(a, b), ignored: false });
      }
    }
  }

  _updateBoxes() {
    for (const body of this.bodies) {
      body.box.makeEmpty();
      for (const mesh of body.meshes) {
        if (!mesh.visible) continue;
        const g = mesh.geometry;
        if (!g?.boundingBox) continue;
        _box.copy(g.boundingBox).applyMatrix4(mesh.matrixWorld);
        body.box.union(_box);
      }
    }
  }

  _meshesIntersect(ma, mb) {
    if (!ma.visible || !mb.visible) return false;
    _rel.copy(ma.matrixWorld).invert().multiply(mb.matrixWorld);
    // A true dual-tree descent. intersectsGeometry() only iterates the leaves of
    // the first tree and re-traverses the second for each one, which is noticeably
    // slower for the dense meshes used by robot links.
    return bvhFor(ma.geometry).bvhcast(bvhFor(mb.geometry), _rel, {
      intersectsTriangles: (triA, triB) => triA.intersectsTriangle(triB),
    });
  }

  _pairIntersects(pair) {
    const { a, b } = pair;
    if (a.box.isEmpty() || b.box.isEmpty()) return false;
    if (!a.box.intersectsBox(b.box)) return false;
    for (const ma of a.meshes) {
      if (!ma.visible || ma.geometry.boundingBox.isEmpty?.()) continue;
      for (const mb of b.meshes) {
        if (!mb.visible) continue;
        if (this._meshesIntersect(ma, mb)) return true;
      }
    }
    return false;
  }

  _markInitialOverlaps() {
    this.model.updateMatrixWorld(true);
    this._updateBoxes();
    for (const pair of this.pairs) {
      if (this._pairIntersects(pair)) {
        pair.ignored = true;
        this.initialOverlaps.push(pair.key);
      }
    }
  }

  /**
   * Scan the current pose. Returns the list of colliding pairs (excluding
   * overlaps that already existed in the initial pose).
   */
  scan() {
    this.model.updateMatrixWorld(true);
    this._updateBoxes();
    const hits = [];
    for (const pair of this.pairs) {
      if (pair.ignored) continue;
      if (this._pairIntersects(pair)) hits.push(pair.key);
    }
    return hits;
  }

  /** Fast version when only a yes/no answer is needed. */
  hasCollision() {
    this.model.updateMatrixWorld(true);
    this._updateBoxes();
    for (const pair of this.pairs) {
      if (pair.ignored) continue;
      if (this._pairIntersects(pair)) return true;
    }
    return false;
  }

  /** Re-baseline the ignored set at the current pose (after a canonical pose switch). */
  rebase() {
    for (const pair of this.pairs) pair.ignored = false;
    this.initialOverlaps = [];
    this._markInitialOverlaps();
  }
}
