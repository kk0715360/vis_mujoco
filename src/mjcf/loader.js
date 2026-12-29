// MJCFLoader — loads a MuJoCo XML model from a URL or from local files and
// builds a Three.js scene graph (MJCFModel).
import * as THREE from 'three';
import { parseMJCF } from './parser.js';
import { expandIncludes, MapResolver, UrlResolver, basename, dirname, joinPath, normalizePath } from './xml.js';
import { createPrimitiveGeometry, parseMeshGeometry, scaleGeometry, extensionOf } from './geometry.js';
import { createVisualMaterial, createCollisionMaterial, createSiteMaterial } from './materials.js';
import { MJCFModel, MJCFJoint } from './model.js';
import { EqualitySolver } from './equality.js';

/* ------------------------------------------------------------ file helpers */

/** Normalize FileList / File[] / {path,file}[] / Map into [{path, file}]. */
export function normalizeFileEntries(input) {
  const out = [];
  if (input instanceof Map) {
    for (const [path, file] of input) out.push({ path: normalizePath(path), file });
    return out;
  }
  if (input && typeof input !== 'string' && typeof input.length === 'number') {
    for (const item of Array.from(input)) {
      if (item && item.file && item.path !== undefined) {
        out.push({ path: normalizePath(item.path), file: item.file });
      } else if (item) {
        const path = item.webkitRelativePath || item.name || 'unnamed';
        out.push({ path: normalizePath(path), file: item });
      }
    }
    return out;
  }
  throw new Error('无法识别的文件列表');
}

/**
 * Rank XML files by how likely they are to be the main model file.
 * A file matching its parent folder name wins (xarm7/xarm7.xml); scene.xml is
 * de-prioritized when other candidates exist.
 * @param {Map<string, any>|FileList|Array} input
 * @returns {{path:string, score:number}[]}
 */
export function rankMainFiles(input) {
  const files = input instanceof Map ? input : new Map(normalizeFileEntries(input).map((e) => [e.path, e.file]));
  const scored = [];
  for (const path of files.keys()) {
    if (!/\.xml$/i.test(path)) continue;
    const base = basename(path).replace(/\.xml$/i, '').toLowerCase();
    const parent = basename(dirname(path)).toLowerCase();
    let score = 0;
    if (base === parent) score += 4;
    else if (parent && base && parent.includes(base)) score += 2;
    if (base === 'scene') score -= 1;
    scored.push({ path, score });
  }
  scored.sort((a, b) => b.score - a.score || a.path.length - b.path.length || a.path.localeCompare(b.path));
  return scored;
}

export function pickMainFile(input) {
  return rankMainFiles(input)[0]?.path ?? null;
}

/* ----------------------------------------------------------------- loader */

export class MJCFLoader {
  constructor(options = {}) {
    this.options = {
      smoothShading: true,
      onProgress: null,
      ...options,
    };
  }

  setOptions(options = {}) {
    Object.assign(this.options, options);
    return this;
  }

  /** Load a model from an http(s) URL (or a same-origin path). */
  async load(url, options = {}) {
    const abs = new URL(url, document.baseURI).href;
    const baseUrl = new URL('.', abs).href;
    const resolver = new UrlResolver(baseUrl);
    let res;
    try {
      res = await fetch(abs);
    } catch (err) {
      throw new Error(`无法加载模型 "${url}"（${err?.message ?? '网络错误'}）`);
    }
    if (!res.ok) throw new Error(`无法加载模型 "${url}"（HTTP ${res.status}）`);
    const xmlText = await res.text();
    let pathname = '';
    try {
      pathname = decodeURIComponent(new URL(abs).pathname);
    } catch {
      pathname = basename(abs);
    }
    return this._build({
      xmlText,
      resolver,
      fileName: basename(pathname),
      sourcePath: abs,
      options,
    });
  }

  /**
   * Load a model from local files. Provide a FileList / File[] / directory
   * entries [{path, file}] / Map. The main XML is picked automatically unless
   * options.mainPath is given.
   */
  async loadFiles(input, options = {}) {
    const entries = normalizeFileEntries(input);
    if (entries.length === 0) throw new Error('没有可用的文件');
    const files = new Map();
    for (const e of entries) files.set(e.path, e.file);
    let mainPath = options.mainPath ? normalizePath(options.mainPath) : pickMainFile(files);
    if (!mainPath) throw new Error('所选文件中没有找到 MJCF 的 .xml 文件');
    if (!files.has(mainPath)) {
      const alt = [...files.keys()].find((k) => basename(k) === basename(mainPath));
      if (!alt) throw new Error(`找不到指定的模型文件 "${mainPath}"`);
      mainPath = alt;
    }
    const resolver = new MapResolver(files, dirname(mainPath));
    const xmlText = await resolver.readText(basename(mainPath));
    return this._build({
      xmlText,
      resolver,
      fileName: basename(mainPath),
      sourcePath: mainPath,
      options,
    });
  }

  async _build({ xmlText, resolver, fileName, sourcePath, options }) {
    const onProgress = options.onProgress ?? this.options.onProgress;
    onProgress?.({ phase: 'parse', loaded: 0, total: 0, label: '解析 MJCF' });
    const doc = await expandIncludes(xmlText, resolver);
    const spec = parseMJCF(doc);
    return buildMJCFModel(spec, resolver, {
      ...this.options,
      ...options,
      fileName,
      sourcePath,
      onProgress,
    });
  }
}

/* --------------------------------------------------------------- builder */

async function buildMJCFModel(spec, resolver, meta) {
  const diagnostics = [...spec.warnings];
  const onProgress = meta.onProgress;
  const model = new MJCFModel(spec, {
    diagnostics,
    fileName: meta.fileName,
    sourcePath: meta.sourcePath,
  });

  /* ---- mesh assets ---------------------------------------------------- */
  const usedNames = new Set();
  for (const b of spec.bodies) {
    for (const g of b.geoms) if (g.type === 'mesh' && g.mesh) usedNames.add(g.mesh);
  }
  const assetByName = new Map(spec.meshAssets.map((a) => [a.name, a]));
  for (const n of usedNames) {
    if (!assetByName.has(n)) diagnostics.push(`mesh 资源 "${n}" 未在 <asset> 中定义`);
  }
  const assets = [...usedNames].map((n) => assetByName.get(n)).filter(Boolean);
  const meshGeometries = new Map();
  const geometryByKey = new Map();
  const meshResolver = resolver.child(spec.compiler.meshdir ?? '');

  onProgress?.({ phase: 'mesh', loaded: 0, total: assets.length, label: '加载网格' });
  let done = 0;
  for (const asset of assets) {
    try {
      if (!asset.file) throw new Error('缺少 file 属性');
      const ext = extensionOf(asset.file);
      const key = `${asset.file}|${asset.scale.join(',')}`;
      let base = geometryByKey.get(key);
      if (!base) {
        const data = await meshResolver.readBinary(asset.file);
        base = parseMeshGeometry(data, ext, asset.file, meta.smoothShading !== false);
        geometryByKey.set(key, base);
      }
      meshGeometries.set(asset.name, scaleGeometry(base, asset.scale));
    } catch (err) {
      diagnostics.push(`网格 "${asset.file || asset.name}" 加载失败：${err.message}`);
    }
    done += 1;
    onProgress?.({ phase: 'mesh', loaded: done, total: assets.length, label: asset.name });
  }

  /* ---- materials ------------------------------------------------------ */
  const materialCache = new Map();
  const texWarned = new Set();
  const getVisualMaterial = (geom) => {
    let key;
    let def;
    if (geom.rgba) {
      key = `rgba:${geom.rgba.join(',')}`;
      def = { name: geom.material || 'inline', rgba: geom.rgba };
    } else if (geom.material) {
      const md = spec.materials.get(geom.material);
      if (!md) {
        key = `missing:${geom.material}`;
        def = { name: geom.material, rgba: null };
        diagnostics.push(`材质 "${geom.material}" 未在 <asset> 中定义，使用默认颜色`);
      } else {
        key = `mat:${geom.material}`;
        def = md;
        if (md.texture && !texWarned.has(md.texture)) {
          texWarned.add(md.texture);
          diagnostics.push(`材质 "${md.name}" 使用了纹理 "${md.texture}"，当前以纯色预览`);
        }
      }
    } else {
      key = 'default';
      def = { name: 'default', rgba: null };
    }
    let mat = materialCache.get(key);
    if (!mat) {
      mat = createVisualMaterial(def);
      materialCache.set(key, mat);
      model._visualMaterials.add(mat);
    }
    return mat;
  };

  /* ---- scene graph ---------------------------------------------------- */
  const rigByJointDesc = new Map();
  const collisionMaterial = createCollisionMaterial();
  const _pos = new THREE.Vector3();
  const _quat = new THREE.Quaternion();

  const addSite = (site, parent) => {
    const radius = Math.max(site.size?.[0] || 0, 0.007);
    const geo = new THREE.IcosahedronGeometry(radius, 1);
    const mat = createSiteMaterial(site.rgba);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.fromArray(site.pos);
    mesh.quaternion.set(site.quat[1], site.quat[2], site.quat[3], site.quat[0]);
    mesh.visible = false;
    mesh.renderOrder = 3;
    mesh.name = `site:${site.name || site.id}`;
    parent.add(mesh);
    model._siteMeshes.push(mesh);
    model._allMeshes.push(mesh);
  };

  const addGeom = (geom, parent, bodyName) => {
    let geometry;
    if (geom.type === 'mesh') {
      geometry = meshGeometries.get(geom.mesh);
      if (!geometry) {
        if (geom.mesh && assetByName.has(geom.mesh)) {
          // asset exists but failed to load — already reported above
        } else if (!geom.mesh) {
          diagnostics.push(`body "${bodyName}" 中的 mesh geom 缺少 mesh 属性`);
        }
        return;
      }
    } else {
      geometry = createPrimitiveGeometry(geom);
      if (!geometry) return;
    }

    _pos.fromArray(geom.pos);
    _quat.set(geom.quat[1], geom.quat[2], geom.quat[3], geom.quat[0]);

    if (geom.visual) {
      const mesh = new THREE.Mesh(geometry, getVisualMaterial(geom));
      mesh.position.copy(_pos);
      mesh.quaternion.copy(_quat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.name = geom.name || `${bodyName}:geom`;
      mesh.userData.geomId = geom.id;
      mesh.userData.kind = 'visual';
      mesh.userData.bodyName = bodyName;
      parent.add(mesh);
      model._visualMeshes.push(mesh);
      model._allMeshes.push(mesh);
    }

    if (geom.collidable) {
      const mesh = new THREE.Mesh(geometry, collisionMaterial);
      mesh.position.copy(_pos);
      mesh.quaternion.copy(_quat);
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.renderOrder = 2;
      mesh.visible = false;
      mesh.name = `${geom.name || bodyName}:collision`;
      mesh.userData.geomId = geom.id;
      mesh.userData.kind = 'collision';
      mesh.userData.bodyName = bodyName;
      parent.add(mesh);
      model._collisionMeshes.push(mesh);
      model._allMeshes.push(mesh);
    }
  };

  const buildBody = (body, parent) => {
    const frame = new THREE.Group();
    frame.name = `body-rest:${body.name}`;
    frame.userData.isMJCFBody = true;
    frame.userData.isMJCFRestFrame = true;
    frame.userData.bodyName = body.name;
    frame.position.fromArray(body.pos);
    frame.quaternion.set(body.quat[1], body.quat[2], body.quat[3], body.quat[0]);
    parent.add(frame);

    let content = frame;
    // Joint chain: each joint becomes pivot(anchor) → inner(−anchor) so that
    // rotation happens about the joint anchor while children stay attached.
    for (const jd of body.joints) {
      if (jd.type === 'free') {
        rigByJointDesc.set(jd, { kind: 'free', frame });
        continue;
      }
      const anchor = new THREE.Vector3().fromArray(jd.anchor);
      const pivot = new THREE.Group();
      pivot.name = `joint:${jd.name}`;
      pivot.position.copy(anchor);
      content.add(pivot);
      const inner = new THREE.Group();
      inner.position.copy(anchor).negate();
      pivot.add(inner);
      if (jd.type === 'ball') {
        rigByJointDesc.set(jd, { kind: 'ball', pivot, inner });
      } else {
        rigByJointDesc.set(jd, {
          kind: jd.type,
          pivot,
          inner,
          anchor,
          axis: new THREE.Vector3().fromArray(jd.axis),
        });
      }
      content = inner;
    }

    // `content` is the in-world moving frame of the body: every joint of this
    // body sits above it. Expose it as the body frame (and as `body:<name>` in
    // the scene graph) so helpers can attach to / query the posed body.
    content.name = `body:${body.name}`;
    content.userData.isMJCFBody = true;
    content.userData.bodyName = body.name;
    model.bodyFrames.set(body, content);
    model.bodyFrameByName.set(body.name, content);

    for (const site of body.sites) addSite(site, content);
    for (const geom of body.geoms) addGeom(geom, content, body.name);
    for (const child of body.children) buildBody(child, content);
  };

  for (const rootBody of spec.rootBodies) buildBody(rootBody, model);

  // Joint instances, in MuJoCo qpos order.
  for (const jd of spec.joints) {
    const rig = rigByJointDesc.get(jd);
    if (!rig) {
      diagnostics.push(`关节 "${jd.name}" 未能构建（所属 body 不受支持）`);
      continue;
    }
    model.addJoint(new MJCFJoint(jd, rig));
  }

  // Kinematic coupling for <equality> connect / joint constraints (e.g. the
  // four-bar linkage of the xArm7 gripper).
  model.equalitySolver = new EqualitySolver(model);

  /* ---- statistics ----------------------------------------------------- */
  const triSet = new Set();
  model.traverse((o) => {
    if (o.isMesh && o.geometry) triSet.add(o.geometry);
  });
  let triangles = 0;
  for (const g of triSet) {
    if (g.index) triangles += g.index.count / 3;
    else if (g.getAttribute('position')) triangles += g.getAttribute('position').count / 3;
  }
  model.triangleCount = Math.round(triangles);
  model.stats = {
    ...spec.stats,
    triangles: model.triangleCount,
    loadedMeshes: meshGeometries.size,
    brokenMeshes: assets.length - meshGeometries.size,
    materials: spec.materials.size,
  };
  model.diagnostics = diagnostics;

  onProgress?.({ phase: 'done', loaded: 1, total: 1, label: '完成' });
  return model;
}

export { MJCFModel, MJCFJoint, basename, dirname, joinPath };
