// Geometry builders: MuJoCo primitives + STL / OBJ mesh files.
import * as THREE from 'three';
import { mergeVertices, mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';

const smoothCache = new WeakMap();

function isFinitePositive(n) {
  return Number.isFinite(n) && n > 0;
}

export function extensionOf(file) {
  const m = /\.([a-z0-9]+)$/i.exec(file ?? '');
  return m ? m[1].toLowerCase() : '';
}

/** Build a THREE geometry for a non-mesh MuJoCo geom. Returns null if unsupported. */
export function createPrimitiveGeometry(geom) {
  const s = geom.size ?? [];
  const at = (i, fallback) => (Number.isFinite(s[i]) ? s[i] : fallback);
  let g = null;
  switch (geom.type) {
    case 'sphere':
      g = new THREE.SphereGeometry(Math.max(at(0, 0.01), 1e-5), 32, 24);
      break;
    case 'ellipsoid': {
      g = new THREE.SphereGeometry(1, 40, 28);
      g.scale(Math.max(at(0, 0.01), 1e-5), Math.max(at(1, 0.01), 1e-5), Math.max(at(2, 0.01), 1e-5));
      g.computeVertexNormals();
      break;
    }
    case 'capsule': {
      const r = Math.max(at(0, 0.01), 1e-5);
      const half = Math.max(at(1, 0), 0);
      g = new THREE.CapsuleGeometry(r, half * 2, 12, 32, 1);
      g.rotateX(Math.PI / 2);
      break;
    }
    case 'cylinder': {
      const r = Math.max(at(0, 0.01), 1e-5);
      const half = Math.max(at(1, 0.005), 0);
      g = new THREE.CylinderGeometry(r, r, half * 2, 48, 1, false);
      g.rotateX(Math.PI / 2);
      break;
    }
    case 'box':
      g = new THREE.BoxGeometry(
        Math.max(at(0, 0.01), 1e-5) * 2,
        Math.max(at(1, 0.01), 1e-5) * 2,
        Math.max(at(2, 0.01), 1e-5) * 2,
      );
      break;
    case 'plane': {
      const sx = s[0] ?? 0;
      const sy = s[1] ?? 0;
      // MuJoCo renders a zero-sized plane as infinite; here we cover a large
      // studio footprint so that custom floors look continuous.
      const w = isFinitePositive(sx) ? sx * 2 : 80;
      const h = isFinitePositive(sy) ? sy * 2 : 80;
      g = new THREE.PlaneGeometry(w, h, 1, 1);
      break;
    }
    default:
      return null;
  }
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return g;
}

/** Weld identical vertices so computeVertexNormals() produces smooth shading. */
export function smoothGeometry(geometry, tolerance = 1e-5) {
  const cached = smoothCache.get(geometry);
  if (cached) return cached;
  geometry.deleteAttribute('normal');
  geometry.deleteAttribute('uv');
  geometry.deleteAttribute('color');
  geometry.deleteAttribute('uv1');
  geometry.deleteAttribute('tangent');
  let out = geometry;
  try {
    out = mergeVertices(geometry, tolerance);
  } catch {
    out = geometry; // merging is best-effort
  }
  out.computeVertexNormals();
  out.computeBoundingBox();
  out.computeBoundingSphere();
  smoothCache.set(geometry, out);
  return out;
}

function checkNonEmpty(geometry, label) {
  if (!geometry || !geometry.getAttribute('position') || geometry.getAttribute('position').count === 0) {
    throw new Error(`网格 "${label}" 不包含任何几何数据`);
  }
}

function parseOBJ(text) {
  const root = new OBJLoader().parse(text);
  const geometries = [];
  root.updateMatrixWorld(true);
  root.traverse((child) => {
    if (!child.isMesh || !child.geometry) return;
    let g = child.geometry.clone();
    g.applyMatrix4(child.matrixWorld);
    g.deleteAttribute('uv');
    g.deleteAttribute('normal');
    g.deleteAttribute('color');
    if (g.index) g = g.toNonIndexed();
    geometries.push(g);
  });
  if (geometries.length === 0) throw new Error('OBJ 文件中没有可用的 mesh');
  if (geometries.length === 1) return geometries[0];
  const merged = mergeGeometries(geometries, false);
  if (!merged) throw new Error('OBJ 内多个 mesh 的属性不一致，无法合并');
  return merged;
}

/**
 * Parse a mesh file into a BufferGeometry. By default STL meshes are welded
 * and smoothed; OBJ files are merged into a single geometry. Pass
 * `smooth = false` to keep the file's own normals instead.
 * @param {ArrayBuffer|string} data
 * @param {string} ext lower-case extension without dot
 * @param {string} [label]
 * @param {boolean} [smooth]
 */
export function parseMeshGeometry(data, ext, label = 'mesh', smooth = true) {
  let g;
  switch (ext) {
    case 'stl': {
      g = new STLLoader().parse(data);
      checkNonEmpty(g, label);
      if (smooth) g = smoothGeometry(g);
      break;
    }
    case 'obj': {
      const text = typeof data === 'string' ? data : new TextDecoder().decode(data);
      g = parseOBJ(text);
      checkNonEmpty(g, label);
      if (smooth) g = smoothGeometry(g);
      break;
    }
    default:
      throw new Error(`暂不支持 .${ext || '?'} 网格格式（支持 .stl / .obj）`);
  }
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return g;
}

/** Apply the mesh asset's scale (MuJoCo applies this to the asset geometry). */
export function scaleGeometry(geometry, scale) {
  if (!geometry) return geometry;
  const s = scale ?? [1, 1, 1];
  if (s[0] === 1 && s[1] === 1 && s[2] === 1) return geometry;
  const g = geometry.clone();
  g.scale(s[0] ?? 1, s[1] ?? 1, s[2] ?? 1);
  g.computeVertexNormals();
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return g;
}

export { THREE };
