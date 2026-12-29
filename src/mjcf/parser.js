// MJCF (MuJoCo XML) → plain-data "spec" consumed by MJCFLoader.
// Covers the kinematic / visual subset used by robot models such as XArm7.
import { fromtoTransform, framePosition, frameQuaternion, isSet, numbersOf, quatToWXYZ } from './transform.js';

export class MJCFParseError extends Error {
  constructor(message) {
    super(message);
    this.name = 'MJCFParseError';
  }
}

const DIRECT = (el, tag) => Array.from(el.children).filter((c) => !tag || c.tagName === tag);

function readAttrs(el) {
  const out = {};
  for (const attr of Array.from(el.attributes)) out[attr.name] = attr.value;
  return out;
}

function stem(file) {
  const base = String(file ?? '').split(/[\\/]/).pop() ?? '';
  return base.replace(/\.[^.]+$/, '');
}

function parseBool(value, fallback = false) {
  if (!isSet(value)) return fallback;
  const v = String(value).toLowerCase();
  if (v === 'true' || v === '1') return true;
  if (v === 'false' || v === '0') return false;
  return fallback;
}

function parseColor(value) {
  const nums = numbersOf(value);
  if (!nums || nums.length < 3) return null;
  return [nums[0], nums[1], nums[2], nums[3] ?? 1];
}

/* ------------------------------------------------------------------ defaults */

function compileDefaults(root) {
  /** @type {Map<string, Record<string, Record<string,string>>>} */
  const classes = new Map([['main', {}]]);
  const addProps = (target, el) => {
    for (const child of DIRECT(el)) {
      if (child.tagName === 'default') continue;
      target[child.tagName] = { ...(target[child.tagName] ?? {}), ...readAttrs(child) };
    }
  };
  const walk = (defEl, parentName) => {
    const cls = defEl.getAttribute('class') || parentName;
    const base = classes.get(parentName) ?? classes.get('main');
    const resolved = {};
    for (const key of Object.keys(base)) resolved[key] = { ...base[key] };
    addProps(resolved, defEl);
    classes.set(cls, resolved);
    for (const child of DIRECT(defEl, 'default')) walk(child, cls);
  };
  for (const defEl of DIRECT(root, 'default')) {
    const cls = defEl.getAttribute('class');
    if (!cls) {
      addProps(classes.get('main'), defEl);
      for (const child of DIRECT(defEl, 'default')) walk(child, 'main');
    } else {
      walk(defEl, 'main');
    }
  }
  return classes;
}

/* --------------------------------------------------------------------- main */

export function parseMJCF(source) {
  let doc;
  if (typeof source === 'string') {
    doc = new DOMParser().parseFromString(source, 'application/xml');
  } else if (source && source.nodeType === 9) {
    doc = source;
  } else {
    throw new MJCFParseError('无效的 MJCF 输入');
  }
  const parseError = doc.getElementsByTagName('parsererror')[0];
  if (parseError) throw new MJCFParseError(`XML 解析失败：${parseError.textContent?.trim().slice(0, 240)}`);
  const root = doc.documentElement;
  if (!root || root.tagName !== 'mujoco') {
    throw new MJCFParseError(`<mujoco> 根节点缺失（发现的是 <${root?.tagName ?? '未知'}>）`);
  }

  const warnings = [];
  const warned = new Set();
  const warn = (message) => {
    if (warned.has(message)) return;
    warned.add(message);
    warnings.push(message);
  };

  /* ------------------------------------------------------------ compiler */
  const compilerEl = DIRECT(root, 'compiler')[0];
  const compiler = {
    angle: (compilerEl?.getAttribute('angle') ?? 'degree') === 'radian' ? 'radian' : 'degree',
    eulerseq: compilerEl?.getAttribute('eulerseq') ?? 'xyz',
    autolimits: parseBool(compilerEl?.getAttribute('autolimits'), true),
    meshdir: compilerEl?.getAttribute('meshdir') ?? compilerEl?.getAttribute('assetdir') ?? '',
    texturedir: compilerEl?.getAttribute('texturedir') ?? compilerEl?.getAttribute('assetdir') ?? '',
    strippath: parseBool(compilerEl?.getAttribute('strippath'), true),
  };
  compiler.angleScale = compiler.angle === 'radian' ? 1 : Math.PI / 180;
  const ctx = { angleScale: compiler.angleScale, eulerseq: compiler.eulerseq };

  const classes = compileDefaults(root);
  const resolveProps = (el, tag, contextClass) => {
    if (!classes.has(contextClass)) {
      warn(`默认类 "${contextClass}" 不存在，已回退到 main`);
    }
    const cls = el.getAttribute('class') || contextClass || 'main';
    const resolved = classes.get(cls) ?? classes.get('main');
    return { ...(resolved[tag] ?? {}), ...readAttrs(el) };
  };

  /* --------------------------------------------------------------- assets */
  const meshAssets = [];
  const materials = new Map();
  const textures = new Map();
  const unsupportedAssets = new Set();

  for (const assetEl of DIRECT(root, 'asset')) {
    for (const el of DIRECT(assetEl)) {
      const tag = el.tagName;
      if (tag === 'mesh') {
        const attrs = readAttrs(el);
        const file = attrs.file ?? '';
        const name = attrs.name || stem(file);
        if (!name) continue;
        const s = numbersOf(attrs.scale);
        const scale = s ? [s[0] ?? 1, s[1] ?? s[0] ?? 1, s[2] ?? s[0] ?? 1] : [1, 1, 1];
        meshAssets.push({ name, file, scale, vertex: attrs.vertex, face: attrs.face, refpos: attrs.refpos });
      } else if (tag === 'material') {
        const attrs = readAttrs(el);
        if (!attrs.name) continue;
        materials.set(attrs.name, {
          name: attrs.name,
          rgba: parseColor(attrs.rgba),
          roughness: attrs.roughness !== undefined ? Number(attrs.roughness) : undefined,
          metallic: attrs.metallic !== undefined ? Number(attrs.metallic) : undefined,
          reflectance: attrs.reflectance !== undefined ? Number(attrs.reflectance) : undefined,
          shininess: attrs.shininess !== undefined ? Number(attrs.shininess) : undefined,
          specular: attrs.specular !== undefined ? Number(attrs.specular) : undefined,
          emission: attrs.emission !== undefined ? Number(attrs.emission) : undefined,
          texture: attrs.texture || null,
        });
      } else if (tag === 'texture') {
        const attrs = readAttrs(el);
        if (attrs.name) {
          textures.set(attrs.name, {
            name: attrs.name,
            file: attrs.file || null,
            builtin: attrs.builtin || null,
            type: attrs.type || null,
          });
        }
      } else if (tag === 'hfield' || tag === 'skin' || tag === 'flex' || tag === 'model' || tag === 'plugin') {
        unsupportedAssets.add(tag);
      }
    }
  }
  if (unsupportedAssets.size > 0) {
    warn(`未渲染的资源类型：${[...unsupportedAssets].map((t) => `<${t}>`).join('、')}`);
  }

  /* -------------------------------------------------------------- worldbody */
  const bodies = [];
  const joints = [];
  const sites = [];
  const rootBodies = [];
  let bodySeq = 0;
  let geomSeq = 0;
  let siteSeq = 0;
  let qposCursor = 0;

  const parseGeom = (el, bodyNode, contextClass) => {
    const props = resolveProps(el, 'geom', contextClass);
    const type = props.type || (props.mesh ? 'mesh' : 'sphere');
    const supported = ['sphere', 'capsule', 'ellipsoid', 'cylinder', 'box', 'mesh', 'plane'];
    if (!supported.includes(type)) {
      warn(`暂不支持的 geom 类型 "${type}"（${props.name || `#${geomSeq}`}），已跳过`);
      return;
    }
    const group = Number.isFinite(Number(props.group)) ? Number(props.group) : 0;
    const contype = Number(props.contype ?? 1);
    const conaffinity = Number(props.conaffinity ?? 1);
    const geom = {
      id: `geom_${geomSeq++}`,
      name: props.name || null,
      type,
      size: numbersOf(props.size) ?? [],
      group,
      material: props.material || null,
      rgba: parseColor(props.rgba),
      mesh: props.mesh || null,
      pos: null,
      quat: null,
      fromto: props.fromto || null,
      contype,
      conaffinity,
      friction: props.friction ?? null,
      mass: props.mass ?? null,
      fluidshape: props.fluidshape ?? null,
      class: props.class || contextClass || 'main',
    };
    if (isSet(props.fromto)) {
      const ft = fromtoTransform(props.fromto);
      if (ft) {
        geom.pos = ft.position.toArray();
        geom.quat = quatToWXYZ(ft.quaternion);
        // MuJoCo sizes the transverse axes from size[0] and stretches along the
        // long axis to fit the fromto segment.
        if (type === 'capsule') {
          const radius = geom.size[0] ?? 0;
          geom.size = [radius, Math.max(0, ft.length / 2 - radius)];
        } else if (type === 'cylinder' || type === 'box') {
          geom.size[2] = ft.length / 2;
        } else if (type === 'ellipsoid') {
          geom.size[2] = ft.length / 2;
        }
      }
    }
    if (!geom.pos) {
      const p = framePosition(props);
      geom.pos = p.toArray();
      geom.quat = quatToWXYZ(frameQuaternion(props, ctx));
    }
    geom.collidable = (contype | conaffinity) !== 0;
    // MuJoCo renders geom groups 0-2 by default; higher groups are helpers
    // (typically collision geometry) and are only shown through overlays.
    geom.visual = group <= 2;
    bodyNode.geoms.push(geom);
  };

  const parseJoint = (el, bodyNode, contextClass) => {
    const isFree = el.tagName === 'freejoint';
    const attrs = readAttrs(el);
    if (isFree) {
      const name = attrs.name || `${bodyNode.name}_free`;
      const qpos0 = [...bodyNode.pos, ...bodyNode.quat];
      const joint = {
        name,
        type: 'free',
        axis: null,
        anchor: [0, 0, 0],
        range: null,
        limited: false,
        dof: 7,
        qposAddress: qposCursor,
        qpos0,
        bodyName: bodyNode.name,
        class: contextClass || 'main',
        isFree: true,
      };
      qposCursor += 7;
      bodyNode.joints.push(joint);
      joints.push(joint);
      return;
    }
    const props = resolveProps(el, 'joint', contextClass);
    const type = props.type || 'hinge';
    if (!['hinge', 'slide', 'ball'].includes(type)) {
      warn(`暂不支持的关节类型 "${type}"（${props.name || bodyNode.name}），已跳过`);
      return;
    }
    const name = props.name || `joint_${joints.length}`;
    const angleJoint = type === 'hinge' || type === 'ball';
    const axisNums = numbersOf(props.axis) ?? [0, 0, 1];
    let range = numbersOf(props.range);
    if (range && range.length >= 2) {
      range = angleJoint
        ? [range[0] * compiler.angleScale, range[1] * compiler.angleScale]
        : [range[0], range[1]];
    } else {
      range = null;
    }
    let limited;
    if (isSet(props.limited)) limited = parseBool(props.limited, false);
    else limited = compiler.autolimits ? Boolean(range) : false;
    if (limited && !range) {
      warn(`关节 "${name}" 声明了 limited 但缺少 range，按无限位处理`);
      limited = false;
    }
    let ref = Number(props.ref ?? 0);
    if (!Number.isFinite(ref)) ref = 0;
    if (type === 'hinge') ref *= compiler.angleScale;
    const dof = type === 'ball' ? 4 : 1;
    const qpos0 = type === 'ball' ? [1, 0, 0, 0] : [type === 'slide' ? ref : ref];
    const anchor = framePosition(props).toArray();
    const joint = {
      name,
      type,
      axis: axisNums.length >= 3 ? [axisNums[0], axisNums[1], axisNums[2]] : [0, 0, 1],
      anchor,
      range,
      limited,
      dof,
      qposAddress: qposCursor,
      qpos0,
      bodyName: bodyNode.name,
      class: props.class || contextClass || 'main',
      isFree: false,
    };
    const len = Math.hypot(...joint.axis);
    if (len < 1e-9) {
      joint.axis = [0, 0, 1];
      warn(`关节 "${name}" 的 axis 为零向量，已回退到 (0, 0, 1)`);
    } else {
      joint.axis = joint.axis.map((v) => v / len);
    }
    qposCursor += dof;
    bodyNode.joints.push(joint);
    joints.push(joint);
  };

  const parseSite = (el, bodyNode, contextClass) => {
    const props = resolveProps(el, 'site', contextClass);
    const s = {
      id: `site_${siteSeq++}`,
      name: props.name || null,
      type: props.type || 'sphere',
      size: numbersOf(props.size) ?? [],
      rgba: parseColor(props.rgba),
      group: Number(props.group ?? 0),
      pos: framePosition(props).toArray(),
      quat: quatToWXYZ(frameQuaternion(props, ctx)),
      material: props.material || null,
      bodyName: bodyNode.name,
    };
    bodyNode.sites.push(s);
    sites.push(s);
  };

  const parseBody = (el, parentNode, inheritedClass) => {
    const attrs = readAttrs(el);
    const name = attrs.name || `body_${bodySeq + 1}`;
    const bodyNode = {
      name,
      pos: framePosition(attrs).toArray(),
      quat: quatToWXYZ(frameQuaternion(attrs, ctx)),
      parentName: parentNode?.name ?? null,
      children: [],
      joints: [],
      geoms: [],
      sites: [],
      depth: parentNode ? parentNode.depth + 1 : 0,
      childclass: attrs.childclass || null,
      explicitName: Boolean(attrs.name),
    };
    bodySeq += 1;
    bodyNode.__parent = parentNode;
    bodies.push(bodyNode);
    (parentNode ? parentNode.children : rootBodies).push(bodyNode);
    const contextClass = attrs.childclass || inheritedClass || 'main';
    if (attrs.childclass && !classes.has(attrs.childclass)) {
      warn(`childclass "${attrs.childclass}" 不存在，已回退到 main`);
    }
    for (const child of DIRECT(el)) {
      switch (child.tagName) {
        case 'joint':
        case 'freejoint':
          parseJoint(child, bodyNode, contextClass);
          break;
        case 'geom':
          parseGeom(child, bodyNode, contextClass);
          break;
        case 'site':
          parseSite(child, bodyNode, contextClass);
          break;
        case 'body':
          parseBody(child, bodyNode, contextClass);
          break;
        case 'inertial':
          break;
        case 'frame':
        case 'attach':
        case 'replicate':
          warn(`暂不支持的 <${child.tagName}> 元素（${name}），已跳过`);
          break;
        default:
          break;
      }
    }
    return bodyNode;
  };

  const worldbodyEl = DIRECT(root, 'worldbody')[0];
  if (worldbodyEl) {
    // Geoms / sites placed directly inside <worldbody> belong to an implicit
    // static world body (MuJoCo treats them as attached to the world frame).
    let worldNode = null;
    const getWorldNode = () => {
      if (!worldNode) {
        worldNode = {
          name: 'world',
          pos: [0, 0, 0],
          quat: [1, 0, 0, 0],
          parentName: null,
          children: [],
          joints: [],
          geoms: [],
          sites: [],
          depth: 0,
          childclass: null,
          explicitName: false,
        };
        bodies.push(worldNode);
        rootBodies.push(worldNode);
      }
      return worldNode;
    };
    for (const child of DIRECT(worldbodyEl)) {
      if (child.tagName === 'body') parseBody(child, null, 'main');
      else if (child.tagName === 'geom') parseGeom(child, getWorldNode(), 'main');
      else if (child.tagName === 'site') parseSite(child, getWorldNode(), 'main');
    }
  }
  for (const b of bodies) delete b.__parent;

  /* ---------------------------------------------------------------- keyframes */
  const keyframes = [];
  for (const kfBlock of DIRECT(root, 'keyframe')) {
    for (const key of DIRECT(kfBlock, 'key')) {
      keyframes.push({
        name: key.getAttribute('name') || `key_${keyframes.length}`,
        qpos: numbersOf(key.getAttribute('qpos')) ?? [],
        ctrl: numbersOf(key.getAttribute('ctrl')) ?? [],
      });
    }
  }

  /* ---------------------------------------------------------------- actuators */
  const actuators = [];
  for (const actBlock of DIRECT(root, 'actuator')) {
    for (const el of DIRECT(actBlock)) {
      const type = el.tagName;
      const props = resolveProps(el, 'general', 'main');
      const attrs = readAttrs(el);
      if (type === 'general') Object.assign(props, attrs);
      const joint = attrs.joint || null;
      const ctrlrange = numbersOf(props.ctrlrange);
      actuators.push({
        name: attrs.name || `${type}_${actuators.length}`,
        type,
        joint,
        tendon: attrs.tendon || null,
        gear: numbersOf(attrs.gear) ?? numbersOf(props.gear),
        ctrlrange: ctrlrange && ctrlrange.length >= 2 ? [ctrlrange[0], ctrlrange[1]] : null,
      });
    }
  }

  /* --------------------------------------------------------------- equalities */
  const equalities = [];
  for (const eqBlock of DIRECT(root, 'equality')) {
    for (const el of DIRECT(eqBlock)) {
      const type = el.tagName;
      const attrs = readAttrs(el);
      if (attrs.active === 'false' || attrs.active === '0') continue;
      const name = attrs.name || `${type}_${equalities.length}`;
      if (type === 'connect') {
        const anchor = numbersOf(attrs.anchor);
        if (!attrs.body1 || !anchor || anchor.length !== 3) {
          warn(`equality/connect "${name}" 缺少 body1 或 anchor，已跳过`);
          continue;
        }
        if (!attrs.body2 && !attrs.site1 && !attrs.site2) {
          // body1 alone is valid: the anchor is tied to the world frame.
        } else if (attrs.site1 || attrs.site2) {
          warn(`equality/connect "${name}" 使用了 site1/site2 形式，暂不支持，已跳过`);
          continue;
        }
        equalities.push({
          type: 'connect',
          name,
          body1: attrs.body1,
          body2: attrs.body2 || null,
          anchor: anchor.slice(0, 3),
        });
      } else if (type === 'joint') {
        if (!attrs.joint1) {
          warn(`equality/joint "${name}" 缺少 joint1，已跳过`);
          continue;
        }
        const poly = numbersOf(attrs.polycoef);
        const polycoef =
          poly && poly.length >= 2
            ? [poly[0], poly[1], poly[2] ?? 0, poly[3] ?? 0, poly[4] ?? 0]
            : [0, 1, 0, 0, 0];
        equalities.push({
          type: 'joint',
          name,
          joint1: attrs.joint1,
          joint2: attrs.joint2 || null,
          polycoef,
        });
      } else {
        warn(`暂不支持的 <equality> 类型 "${type}"（${name}），已忽略`);
      }
    }
  }

  /* -------------------------------------------------------------------- stats */
  const geomCount = bodies.reduce((n, b) => n + b.geoms.length, 0);
  const stats = {
    bodies: bodies.length,
    joints: joints.length,
    dofs: qposCursor,
    geoms: geomCount,
    meshes: meshAssets.length,
    materials: materials.size,
    actuators: actuators.length,
    keyframes: keyframes.length,
    equalities: equalities.length,
  };

  const spec = {
    modelName: root.getAttribute('model') || 'untitled',
    compiler,
    meshAssets,
    materials,
    textures,
    rootBodies,
    bodies,
    joints,
    sites,
    keyframes,
    actuators,
    equalities,
    warnings,
    stats,
  };

  // Useful consistency checks against malformed models.
  if (!worldbodyEl) warn('模型缺少 <worldbody>');
  if (joints.length === 0) warn('模型中没有可动关节');
  for (const kf of keyframes) {
    if (kf.qpos.length > 0 && kf.qpos.length !== qposCursor) {
      warn(`关键帧 "${kf.name}" 的 qpos 长度 ${kf.qpos.length} 与自由度 ${qposCursor} 不一致`);
    }
  }
  return spec;
}

/** Exposed for tests: list of default classes and their resolved props. */
export function parseMJCFDefaults(xml) {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  return compileDefaults(doc.documentElement);
}

export { frameQuaternion, framePosition, fromtoTransform };
