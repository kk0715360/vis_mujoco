// ARTICULATE — MJCF viewer application
import '@fontsource-variable/space-grotesk';
import '@fontsource-variable/jetbrains-mono';
import './style.css';
import * as THREE from 'three';
import { MJCFLoader, rankMainFiles, basename, dirname } from './mjcf/index.js';
import { Stage, VIEWS } from './viewer/Stage.js';
import { JointManipulator } from './viewer/JointManipulator.js';
import { CollisionGuard } from './viewer/CollisionGuard.js';

const RAD2DEG = 180 / Math.PI;
const $ = (id) => document.getElementById(id);
// Demo motion: every joint swings around its current pose on one shared
// frequency, so the whole loop repeats and can be pre-validated.
const DEMO_OMEGA = 0.62; // rad / s  →  one period ≈ 10.1 s
const DEMO_EASE_IN = 0.9; // seconds spent fading the swing in

const PRESET = {
  id: 'xarm7',
  title: 'xArm7',
  subtitle: 'UFACTORY · 7-DOF 机械臂 + 夹爪',
  url: new URL('./models/xarm7/xarm7.xml', document.baseURI).href,
  sourceUrl: 'https://github.com/google-deepmind/mujoco_menagerie/tree/main/ufactory_xarm7',
};

/* ------------------------------------------------------------ tiny helpers */

function trimNumber(value, digits) {
  const n = Math.abs(value) < 1e-9 ? 0 : value;
  return n.toFixed(digits).replace(/\.?0+$/, '');
}

function formatCompact(n) {
  const v = Number(n) || 0;
  if (v < 1000) return String(Math.round(v));
  if (v < 1e6) return `${(v / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  return `${(v / 1e6).toFixed(1).replace(/\.0$/, '')}M`;
}

function formatInt(n) {
  return Math.round(Number(n) || 0).toLocaleString('en-US');
}

function formatBytes(bytes) {
  const v = Number(bytes) || 0;
  if (v < 1024) return `${v} B`;
  if (v < 1024 * 1024) return `${(v / 1024).toFixed(1).replace(/\.0$/, '')} KB`;
  return `${(v / 1024 / 1024).toFixed(1).replace(/\.0$/, '')} MB`;
}

function countBodies(roots) {
  let n = 0;
  const stack = [...(roots || [])];
  while (stack.length) {
    const b = stack.pop();
    n += 1;
    if (b.children) for (const c of b.children) stack.push(c);
  }
  return n;
}

function placeholder(text) {
  const div = document.createElement('div');
  div.className = 'panel-placeholder';
  div.textContent = text;
  return div;
}

async function walkEntry(entry, parent, out) {
  if (entry.isFile) {
    const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
    out.push({ path: `${parent}${entry.name}`, file });
    return;
  }
  if (entry.isDirectory) {
    const reader = entry.createReader();
    for (;;) {
      const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
      if (!batch.length) break;
      for (const child of batch) await walkEntry(child, `${parent}${entry.name}/`, out);
    }
  }
}

/** Use the FileSystem Entry API when available so dropped folders recurse. */
async function collectDroppedFiles(dataTransfer) {
  const out = [];
  const items = Array.from(dataTransfer.items || []);
  let usedEntries = false;
  for (const item of items) {
    if (item.kind !== 'file') continue;
    const entry = typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null;
    if (entry) {
      usedEntries = true;
      await walkEntry(entry, '', out);
    } else {
      const file = item.getAsFile();
      if (file) out.push({ path: file.name, file });
    }
  }
  if (!usedEntries && !out.length) {
    for (const file of Array.from(dataTransfer.files || [])) {
      out.push({ path: file.webkitRelativePath || file.name, file });
    }
  }
  return out;
}

export class App {
  constructor() {
    this.stage = new Stage($('gl'), $('stage-wrap'));
    this.loader = new MJCFLoader({ smoothShading: true });
    this.model = null;
    this.info = null;
    this.currentTitle = '';
    this.loadToken = 0;

    /** @type {Map<string, {joint:any,row:HTMLElement,slider:HTMLInputElement,valueEl:HTMLElement,minEl:HTMLElement,maxEl:HTMLElement,range:any}>} */
    this.rows = new Map();
    this.ignoreLimits = false;
    this.playing = false;
    this._animations = [];
    this._animTime = 0;
    this._animGuardNotified = false;

    // Floor guard: the pose the model was loaded in defines the reference
    // floor. Moving a joint may never push the mesh further below it while
    // the guard is armed.
    this.groundGuard = true;
    this.floorZ = null;
    this._lastSafePose = null;
    this._lastFloorNoticeAt = -Infinity;
    /** @type {CollisionGuard | null} */
    this.collision = null;
    /** Colliding pairs of the current pose (guard on). Empty = pose is clear. */
    this._poseHits = [];

    /** @type {Record<'left' | 'right', boolean>} */
    this._sideCollapsed = { left: false, right: false };
    this._sideQueries = {
      left: window.matchMedia('(min-width: 1021px)'),
      right: window.matchMedia('(min-width: 761px)'),
    };

    this.overlayState = { grid: true, axes: false, collision: false, wireframe: false };
    this._dropDepth = 0;

    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    this.stage.prefersReducedMotion = mq.matches;
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', (e) => {
        this.stage.prefersReducedMotion = e.matches;
      });
    }

    this.stage.onFrame = (dt) => this._frame(dt);
    this.stage.onControlStart = () => {};
    this.stage.onControlEnd = () => this._syncViewToCamera();

    this.viewButtons = Array.from(document.querySelectorAll('[data-view]'));
    this.overlayButtons = Array.from(document.querySelectorAll('[data-overlay]'));
    this.tabs = Array.from(document.querySelectorAll('.tab'));

    this.jointDrag = new JointManipulator({
      stage: this.stage,
      getModel: () => this.model,
      onChange: (joint, value) => this._onManipulatorChange(joint, value),
      onDragStart: () => this._stopAnimation(),
      onSelect: (joint) => this._onManipulatorSelect(joint),
    });

    this._bind();
    this._applyOverlayState();
    this._setPlayButton(false);
    this._applySideState();

    window.__ARTICULATE__ = {
      app: this,
      stage: this.stage,
      loader: this.loader,
      manipulator: this.jointDrag,
      get collision() {
        return this.app.collision;
      },
      getModel: () => this.model,
    };

    this._loadPreset();
  }

  /* ------------------------------------------------------------------ bind */

  _bind() {
    $('preset-xarm7').addEventListener('click', () => this._loadPreset());
    $('top-open-btn').addEventListener('click', () => $('file-input').click());
    $('file-input').addEventListener('change', () => this._onFileInput($('file-input')));
    $('folder-input').addEventListener('change', () => this._onFileInput($('folder-input')));

    $('pick-files-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      $('file-input').click();
    });
    $('pick-folder-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      $('folder-input').click();
    });
    const dz = $('dropzone');
    dz.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      $('file-input').click();
    });
    dz.addEventListener('keydown', (e) => {
      if (e.target !== dz) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        $('file-input').click();
      }
    });

    // Tabs
    for (const tab of this.tabs) {
      tab.addEventListener('click', () => this._activateTab(tab.dataset.tab));
      tab.addEventListener('keydown', (e) => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        e.preventDefault();
        const i = this.tabs.indexOf(tab);
        const dir = e.key === 'ArrowRight' ? 1 : -1;
        const next = this.tabs[(i + dir + this.tabs.length) % this.tabs.length];
        next.focus();
        this._activateTab(next.dataset.tab);
      });
    }

    // Side panels can be folded away; slim handles bring them back.
    for (const side of ['left', 'right']) {
      $(`${side}-collapse`).addEventListener('click', () => this._setSideCollapsed(side, true));
      $(`${side}-reopen`).addEventListener('click', () => this._setSideCollapsed(side, false));
      const mq = this._sideQueries[side];
      if (typeof mq.addEventListener === 'function') {
        mq.addEventListener('change', () => this._applySideState());
      }
    }

    // Viewport joint dragging
    $('joint-drag-btn').addEventListener('click', () => {
      this._setJointDrag(!this.jointDrag.enabled);
    });

    // Ground clipping guard
    $('ground-guard').addEventListener('click', () => this._setGroundGuard(!this.groundGuard));

    // Views
    for (const btn of this.viewButtons) {
      btn.addEventListener('click', () => {
        if (!this.model) return;
        const view = btn.dataset.view;
        this._refreshStageBounds();
        this.stage.setView(view, { animate: true });
        this._setActiveView(view);
      });
    }
    $('fit-btn').addEventListener('click', () => this._fitView());

    // Overlays
    for (const btn of this.overlayButtons) {
      btn.addEventListener('click', () => {
        const key = btn.dataset.overlay;
        this.overlayState[key] = !this.overlayState[key];
        this._applyOverlayState();
      });
    }

    // Joint limit switch
    $('ignore-limits').addEventListener('click', () => {
      this.ignoreLimits = !this.ignoreLimits;
      $('ignore-limits').setAttribute('aria-checked', String(this.ignoreLimits));
      this._stopAnimation();
      this._refreshRanges();
      this._noteSafePose();
      this._setActivePose(null);
    });

    // Poses
    $('btn-zero').addEventListener('click', () => {
      if (!this.model) return;
      this._stopAnimation();
      this._applyPoseAction(() => this.model.resetPose());
      this._syncAllSliders();
      this._setActivePose('zero');
    });
    $('btn-home').addEventListener('click', () => {
      if (!this.model) return;
      if (!this.model.getKeyframe('home')) {
        this._toast('这个模型没有可用的 home 关键帧。', 'info', 3000);
        return;
      }
      this._stopAnimation();
      this._applyPoseAction(() => this.model.applyKeyframe('home'));
      this._syncAllSliders();
      this._setActivePose('home');
    });

    $('btn-animate').addEventListener('click', () => this._toggleAnimation());

    // Tree
    $('tree-show-all').addEventListener('click', () => {
      if (!this.model) return;
      this.stage.fit({ animate: true });
      this._setActiveView(null);
      this._setActiveTreeRow(null);
    });

    // Keyboard shortcuts
    window.addEventListener('keydown', (e) => {
      if (e.defaultPrevented || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target;
      if (t instanceof Element && t.closest('input, textarea, select, button, a, summary, [contenteditable="true"]')) return;
      if (document.querySelector('dialog[open]')) return;
      if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        this._fitView();
      } else if (e.code === 'Space') {
        e.preventDefault();
        this._toggleAnimation();
      }
    });

    this._bindDragAndDrop();

    window.addEventListener('error', (e) => {
      console.error('[ARTICULATE] uncaught error', e.error || e.message);
    });
    window.addEventListener('unhandledrejection', (e) => {
      console.error('[ARTICULATE] unhandled rejection', e.reason);
    });
  }

  _bindDragAndDrop() {
    const hasFiles = (dt) => {
      if (!dt || !dt.types) return false;
      return Array.from(dt.types).includes('Files');
    };

    window.addEventListener('dragenter', (e) => {
      if (!hasFiles(e.dataTransfer)) return;
      e.preventDefault();
      this._dropDepth += 1;
      this._setDropVisible(true);
    });
    window.addEventListener('dragover', (e) => {
      if (!hasFiles(e.dataTransfer)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    });
    window.addEventListener('dragleave', (e) => {
      if (this._dropDepth <= 0) return;
      this._dropDepth = Math.max(0, this._dropDepth - 1);
      if (this._dropDepth === 0) this._setDropVisible(false);
    });
    window.addEventListener('drop', async (e) => {
      if (!hasFiles(e.dataTransfer)) return;
      e.preventDefault();
      this._dropDepth = 0;
      this._setDropVisible(false);
      try {
        const entries = await collectDroppedFiles(e.dataTransfer);
        await this._loadLocalEntries(entries);
      } catch (err) {
        console.error('[ARTICULATE] drop failed', err);
        this._toast(`读取拖入的文件失败：${err?.message || String(err)}`, 'error', 6500);
      }
    });
  }

  /* ------------------------------------------------------------- tab helpers */

  _activateTab(name) {
    for (const tab of this.tabs) {
      const on = tab.dataset.tab === name;
      tab.classList.toggle('is-active', on);
      tab.setAttribute('aria-selected', String(on));
      tab.tabIndex = on ? 0 : -1;
    }
    $('tab-joints').hidden = name !== 'joints';
    $('tab-tree').hidden = name !== 'tree';
  }

  /* -------------------------------------------------------------- loading */

  _setStatus(state) {
    const pill = $('status-pill');
    pill.dataset.state = state;
    $('status-text').textContent = state === 'loading' ? '载入中' : state === 'ready' ? 'READY' : '载入失败';
  }

  _showLoader({ title = '正在载入模型', detail = '解析 MJCF…', phase = 'parse' } = {}) {
    const root = $('stage-loader');
    root.hidden = false;
    root.dataset.phase = phase;
    $('loader-title').textContent = title;
    $('loader-detail').textContent = detail;
    $('loader-pct').textContent = phase === 'parse' ? '—' : '0%';
    $('loader-bar').style.width = phase === 'parse' ? '0%' : '4%';
    $('stage-wrap').classList.add('is-loading');
  }

  _updateLoader(p) {
    const root = $('stage-loader');
    if (root.hidden || !p) return;
    if (p.phase === 'parse') {
      root.dataset.phase = 'parse';
      $('loader-detail').textContent = '解析 MJCF · 展开 include…';
      return;
    }
    if (p.phase === 'mesh') {
      root.dataset.phase = 'mesh';
      const total = p.total || 0;
      const loaded = Math.min(p.loaded ?? 0, total);
      const pct = total > 0 ? Math.round((loaded / total) * 100) : 0;
      $('loader-detail').textContent = total > 0 ? `读取网格 ${loaded} / ${total}${p.label ? ` · ${p.label}` : ''}` : p.label || '';
      $('loader-pct').textContent = `${pct}%`;
      $('loader-bar').style.width = `${total > 0 ? Math.max(4, pct) : 4}%`;
      return;
    }
    if (p.phase === 'done') {
      $('loader-pct').textContent = '100%';
      $('loader-bar').style.width = '100%';
    }
  }

  _hideLoader() {
    $('stage-loader').hidden = true;
    $('stage-wrap').classList.remove('is-loading');
  }

  _setDropVisible(visible) {
    const ov = $('drop-overlay');
    ov.classList.toggle('is-visible', Boolean(visible));
    ov.setAttribute('aria-hidden', String(!visible));
  }

  _onProgressFor(token) {
    return (p) => {
      if (token === this.loadToken) this._updateLoader(p);
    };
  }

  async _loadPreset() {
    const token = ++this.loadToken;
    this._stopAnimation();
    this._setStatus('loading');
    this._showLoader({ title: '正在载入 xArm7', detail: '解析 MJCF · 展开 include…', phase: 'parse' });
    try {
      const model = await this.loader.load(PRESET.url, { onProgress: this._onProgressFor(token) });
      if (token !== this.loadToken) {
        model.dispose();
        return;
      }
      this._applyModel(model, {
        kind: 'preset',
        fileName: model.fileName || 'xarm7.xml',
        title: PRESET.title,
        subtitle: PRESET.subtitle,
      });
    } catch (err) {
      if (token !== this.loadToken) return;
      console.error('[ARTICULATE] preset load failed', err);
      this._hideLoader();
      this._setStatus(this.model ? 'ready' : 'error');
      this._toast(`载入 xArm7 失败：${err?.message || String(err)}`, 'error', 7500);
      if (!this.model) {
        $('joints-scroll').replaceChildren(placeholder('预置模型载入失败。请检查网络后刷新，或载入本地模型。'));
      }
    }
  }

  async _onFileInput(input) {
    const files = Array.from(input.files || []);
    input.value = '';
    if (!files.length) return;
    const entries = files.map((file) => ({ path: file.webkitRelativePath || file.name, file }));
    await this._loadLocalEntries(entries);
  }

  async _loadLocalEntries(rawEntries) {
    const entries = [];
    for (const item of rawEntries || []) {
      const file = item?.file;
      if (!file) continue;
      const path = String(item.path || file.webkitRelativePath || file.name || '')
        .replace(/\\/g, '/')
        .replace(/^\.\//, '')
        .replace(/^\/+/, '');
      if (!path) continue;
      if (/(^|\/)__MACOSX\//.test(path) || /(^|\/)\._/.test(path)) continue;
      if (/(^|\/)\.DS_Store$/.test(path) || /(^|\/)Thumbs\.db$/i.test(path)) continue;
      entries.push({ path, file });
    }
    if (!entries.length) {
      this._toast('没有可用的文件。', 'error', 4000);
      return;
    }
    const files = new Map(entries.map((e) => [e.path, e.file]));
    const ranked = rankMainFiles(files);
    if (!ranked.length) {
      const hasZip = entries.some((e) => /\.zip$/i.test(e.path));
      this._toast(
        hasZip
          ? '暂不支持直接读取 .zip，请先解压，再拖入包含 MJCF 的文件夹。'
          : '没有找到 .xml 文件。请把 MJCF 模型和它引用的网格一起选中或拖入。',
        'error',
        7000,
      );
      return;
    }
    let mainPath;
    if (ranked.length > 1 && ranked[0].score === ranked[1].score) {
      mainPath = await this._askMainFile(ranked, files);
    } else {
      mainPath = ranked[0].path;
    }
    if (!mainPath) return;
    await this._startLocalLoad(entries, mainPath);
  }

  _askMainFile(ranked, files) {
    const dlg = $('main-dialog');
    const list = $('main-dialog-list');
    list.replaceChildren();
    $('main-dialog-sub').textContent = `共找到 ${ranked.length} 个 XML 文件，请选择要打开的主模型。`;
    return new Promise((resolve) => {
      let done = false;
      const finish = (value) => {
        if (done) return;
        done = true;
        dlg.removeEventListener('close', onClose);
        if (dlg.open) dlg.close();
        resolve(value);
      };
      const onClose = () => finish(null);
      dlg.addEventListener('close', onClose);
      for (const cand of ranked) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'dialog-item';
        const strong = document.createElement('strong');
        strong.textContent = basename(cand.path);
        const small = document.createElement('small');
        const dir = dirname(cand.path);
        const size = files?.get(cand.path)?.size;
        const parts = [];
        if (dir && dir !== '.') parts.push(dir);
        if (typeof size === 'number') parts.push(formatBytes(size));
        small.textContent = parts.join(' · ') || '根目录';
        btn.append(strong, small);
        btn.addEventListener('click', () => finish(cand.path));
        list.append(btn);
      }
      $('main-dialog-cancel').onclick = () => finish(null);
      if (!dlg.open) dlg.showModal();
    });
  }

  async _startLocalLoad(entries, mainPath) {
    const token = ++this.loadToken;
    const label = basename(mainPath);
    this._stopAnimation();
    this._setStatus('loading');
    this._showLoader({ title: `正在载入 ${label}`, detail: '解析 MJCF · 展开 include…', phase: 'parse' });
    try {
      const model = await this.loader.loadFiles(entries, {
        mainPath,
        onProgress: this._onProgressFor(token),
      });
      if (token !== this.loadToken) {
        model.dispose();
        return;
      }
      const stem = label.replace(/\.[^.]+$/, '');
      const title = (model.modelName && model.modelName.trim()) || stem || '未命名模型';
      this._applyModel(model, {
        kind: 'local',
        fileName: model.fileName || label,
        title,
        subtitle: '本地载入 · 浏览器内解析',
      });
      const n = model.stats?.meshes ?? 0;
      this._toast(`已载入 ${title}${n ? ` · ${n} 个网格资源` : ''}`, 'success', 3200);
    } catch (err) {
      if (token !== this.loadToken) return;
      console.error('[ARTICULATE] local load failed', err);
      this._hideLoader();
      this._setStatus(this.model ? 'ready' : 'error');
      this._toast(`载入 ${label} 失败：${err?.message || String(err)}`, 'error', 8000);
    }
  }

  /* ------------------------------------------------------------- applying */

  _applyModel(model, info) {
    this._stopAnimation();
    const previous = this.model;
    if (previous) {
      this.stage.scene.remove(previous);
      previous.dispose();
    }

    this.model = model;
    this.info = info;
    this.currentTitle = info.title || model.modelName || 'model';
    this.floorZ = null;
    this._lastSafePose = null;
    this._lastFloorNoticeAt = -Infinity;
    this._animGuardNotified = false;

    this.stage.scene.add(model);

    // Preset models open in their "home" keyframe (matches the reference pose).
    // Apply the pose before measuring: the stage must frame the visible pose,
    // otherwise the model would be centered on the rest (zero) pose instead.
    let usedHome = false;
    if (info.kind === 'preset' && model.getKeyframe('home')) {
      usedHome = Boolean(model.applyKeyframe('home'));
    }
    this._refreshStageBounds(true);
    // The pose a model loads in defines its floor for this session; later
    // framing keeps that reference so the ground line stays put.
    this.floorZ = this.stage.groundZ;
    this._lastSafePose = model.getPose();
    // Baseline of intentional overlaps is captured in the pose the model loads in.
    this.collision = new CollisionGuard(model);
    this._poseHits = [];

    this._applyOverlayState();
    this._updateModelInfo(model, info);
    this._buildJointUI(model);
    this._buildTree(model);
    this._renderDiagnostics(model.diagnostics || []);

    this._setActivePose(usedHome ? 'home' : 'zero');
    this._setActiveTreeRow(null);

    this.stage.currentView = 'iso';
    this.stage.setView('iso', { animate: true });
    this._setActiveView('iso');

    const hasDemo = this._getAnimationSpecs().length > 0;
    const playBtn = $('btn-animate');
    playBtn.disabled = !hasDemo;
    playBtn.title = hasDemo ? '演示关节运动（空格）' : '这个模型没有可演示的关节';
    $('btn-zero').disabled = model.joints.length === 0;
    const homeBtn = $('btn-home');
    homeBtn.disabled = !model.keyframes.some((k) => k.name === 'home');
    homeBtn.title = homeBtn.disabled ? '这个模型没有 home 关键帧' : '应用关键帧 home';

    const hasNumericJoint = model.joints.some((j) => j.type === 'hinge' || j.type === 'slide');
    $('joint-drag-btn').disabled = !hasNumericJoint;
    if (!hasNumericJoint) this._setJointDrag(false);
    this.jointDrag.refresh();

    this._updatePresetActive();
    $('app').dataset.ready = 'true';
    document.title = `${this.currentTitle} — ARTICULATE · MJCF Viewer`;
    $('joints-scroll').scrollTop = 0;
    $('tree-scroll').scrollTop = 0;

    this._hideLoader();
    this._setStatus('ready');
  }

  _updatePresetActive() {
    const on = this.info?.kind === 'preset';
    $('preset-xarm7').classList.toggle('is-active', on);
    $('preset-xarm7').setAttribute('aria-pressed', String(on));
  }

  _updateModelInfo(model, info) {
    const title = info.title || model.modelName || '未命名模型';
    const titleEl = $('model-title');
    titleEl.textContent = title;
    titleEl.title = title;
    $('model-sub').textContent = info.subtitle || '';

    const badge = $('model-badge');
    badge.textContent = info.kind === 'preset' ? 'PRESET' : 'LOCAL';
    badge.classList.toggle('is-local', info.kind !== 'preset');

    const stats = model.stats || {};
    const bodies = countBodies(model.spec?.rootBodies);
    const joints = model.joints.length;
    const meshes = stats.meshes ?? 0;
    const tris = model.triangleCount ?? 0;

    const setStat = (id, text, title) => {
      const el = $(id);
      el.textContent = text;
      el.title = title;
    };
    setStat('stat-bodies', formatInt(bodies), `${bodies} 个 body`);
    setStat('stat-joints', formatInt(joints), `${joints} 个可动关节`);
    setStat('stat-meshes', formatInt(meshes), `${meshes} 个网格资源`);
    setStat('stat-triangles', formatCompact(tris), `${formatInt(tris)} 个三角面`);

    $('tab-count-joints').textContent = String(joints);
    $('tab-count-tree').textContent = String(bodies);

    const fileEl = $('file-name');
    fileEl.textContent = info.fileName || model.fileName || '—';
    fileEl.title = fileEl.textContent;

    const link = $('source-link');
    const isPreset = info.kind === 'preset';
    link.hidden = !isPreset;
    if (isPreset) link.href = PRESET.sourceUrl;
  }

  _renderDiagnostics(list) {
    const diag = $('diag');
    const ul = $('diag-list');
    ul.replaceChildren();
    if (!list || !list.length) {
      diag.hidden = true;
      return;
    }
    diag.hidden = false;
    $('diag-count').textContent = `${list.length} 条`;
    for (const warning of list.slice(0, 80)) {
      const li = document.createElement('li');
      li.textContent = warning;
      ul.append(li);
    }
    if (list.length > 80) {
      const li = document.createElement('li');
      li.textContent = `… 还有 ${list.length - 80} 条提示`;
      ul.append(li);
    }
  }

  /* ----------------------------------------------------------- joint panel */

  _displayValue(joint) {
    return joint.type === 'hinge' ? joint.value * RAD2DEG : joint.value;
  }

  _computeRange(joint) {
    const isHinge = joint.type === 'hinge';
    const limited = Boolean(joint.limited && Array.isArray(joint.range) && joint.range.length === 2);
    const enforced = limited && !this.ignoreLimits;
    const digits = isHinge ? 1 : 3;
    const step = isHinge ? 0.1 : 0.001;
    const unit = isHinge ? '°' : ' m';
    let min;
    let max;
    if (enforced) {
      min = isHinge ? joint.range[0] * RAD2DEG : joint.range[0];
      max = isHinge ? joint.range[1] * RAD2DEG : joint.range[1];
      // Limits are authored in radians, usually meaning round degrees
      // (6.28319 rad → 360.00027°, -2.059 rad → -117.971°). Snap the slider
      // bounds to the readout precision (0.1° / 0.001 m, matching the slider
      // step) so the step grid lines up with 0 and the slider can reach zero.
      const scale = isHinge ? 10 : 1000;
      const snappedMin = Math.round(min * scale) / scale;
      const snappedMax = Math.round(max * scale) / scale;
      if (Number.isFinite(snappedMin) && Number.isFinite(snappedMax) && snappedMax > snappedMin) {
        min = snappedMin;
        max = snappedMax;
      }
      if (!(Number.isFinite(min) && Number.isFinite(max) && max > min)) {
        min = isHinge ? -360 : -0.5;
        max = isHinge ? 360 : 0.5;
      }
    } else {
      min = isHinge ? -360 : -0.5;
      max = isHinge ? 360 : 0.5;
    }
    const fmt = (v) => `${trimNumber(v, digits)}${unit}`;
    let title;
    if (limited) {
      const lo = isHinge ? joint.range[0] * RAD2DEG : joint.range[0];
      const hi = isHinge ? joint.range[1] * RAD2DEG : joint.range[1];
      title = `${this.ignoreLimits ? '限位已忽略' : '关节限位'} · 模型限位 ${fmt(lo)} ~ ${fmt(hi)}`;
    } else {
      title = '模型未设置限位';
    }
    return {
      isHinge,
      limited,
      min,
      max,
      step,
      digits,
      unit,
      minLabel: fmt(min),
      maxLabel: fmt(max),
      title,
    };
  }

  _buildJointUI(model) {
    this.rows.clear();
    const root = $('joints-scroll');
    root.replaceChildren();
    const joints = model.joints;
    $('tab-count-joints').textContent = String(joints.length);

    if (!joints.length) {
      root.append(placeholder('这个模型没有可动关节。'));
      return;
    }

    const isNumbered = (j) => /^joint\d+$/i.test(j.name);
    const numbered = joints.filter(isNumbered);
    const rest = joints.filter((j) => !isNumbered(j));

    const groups = [];
    if (numbered.length && rest.length) {
      groups.push({
        title: '机械臂',
        en: 'ARM',
        joints: numbered,
        accent: 'orange',
        meta: `${numbered.length} AXIS`,
        collapsible: false,
      });
      const gripperLike = rest.every((j) => /(finger|knuckle|gripper|driver)/i.test(j.name));
      groups.push({
        title: gripperLike ? '夹爪' : '其他关节',
        en: gripperLike ? 'GRIPPER' : 'OTHERS',
        joints: rest,
        accent: 'cyan',
        meta: `${rest.length} AXIS`,
        collapsible: true,
      });
    } else {
      groups.push({
        title: '全部关节',
        en: 'JOINTS',
        joints,
        accent: 'orange',
        meta: `${joints.length} JOINTS`,
        collapsible: false,
      });
    }

    groups.forEach((group, gi) => {
      const solver = model.equalitySolver;
      const coupled =
        group.joints.length > 1 && solver?.active === true && group.joints.every((j) => solver.involves(j));
      const meta = `${group.meta}${coupled ? ' · 联动' : ''}`;
      const section = document.createElement('section');
      section.className = 'joint-group';
      section.dataset.accent = group.accent;
      section.setAttribute('aria-label', `${group.title} · ${group.en}`);

      const titleHtml = `<span class="group-title">${group.title} <em>${group.en}</em></span>`;
      let list;
      if (group.collapsible) {
        const head = document.createElement('button');
        head.type = 'button';
        head.className = 'group-head group-toggle';
        head.setAttribute('aria-expanded', 'false');
        head.setAttribute('aria-controls', `joint-group-${gi}`);
        head.innerHTML = `${titleHtml}<span class="group-meta">${meta}<svg class="i i-sm chevron"><use href="#i-chevron"/></svg></span>`;
        if (coupled) head.title = '受 <equality> 约束联动：拖动任一关节，其余关节会跟随运动';
        list = document.createElement('div');
        list.className = 'joint-list';
        list.id = `joint-group-${gi}`;
        list.hidden = true;
        head.addEventListener('click', () => {
          const open = head.getAttribute('aria-expanded') === 'true';
          head.setAttribute('aria-expanded', String(!open));
          list.hidden = open;
        });
        section.append(head, list);
      } else {
        const head = document.createElement('div');
        head.className = 'group-head';
        head.innerHTML = `${titleHtml}<span class="group-meta">${meta}</span>`;
        if (coupled) head.title = '受 <equality> 约束联动：拖动任一关节，其余关节会跟随运动';
        list = document.createElement('div');
        list.className = 'joint-list';
        list.id = `joint-group-${gi}`;
        section.append(head, list);
      }

      for (const joint of group.joints) {
        list.append(this._createJointRow(joint, joints.indexOf(joint)));
      }
      root.append(section);
    });
  }

  _createJointRow(joint, index) {
    const row = document.createElement('div');
    row.className = 'joint-row';
    row.dataset.joint = joint.name;
    row.dataset.type = joint.type;

    const meta = document.createElement('div');
    meta.className = 'joint-meta';
    const idx = document.createElement('span');
    idx.className = 'joint-index';
    idx.textContent = String(index + 1).padStart(2, '0');
    const name = document.createElement('span');
    name.className = 'joint-name';
    name.textContent = joint.name;
    name.title = joint.name;
    meta.append(idx, name);

    const numeric = joint.type === 'hinge' || joint.type === 'slide';
    if (!numeric) {
      row.classList.add('is-readonly');
      const type = document.createElement('span');
      type.className = 'joint-type';
      type.textContent = joint.type;
      meta.append(type);
      row.append(meta);
      const note = document.createElement('div');
      note.className = 'joint-note';
      note.textContent =
        joint.type === 'free'
          ? '自由关节 · 7 DoF，用 API setJointValue() 设置位置与四元数'
          : '球关节 · 3 DoF，用 API setJointValue() 设置四元数';
      row.append(note);
      return row;
    }

    const reset = document.createElement('button');
    reset.type = 'button';
    reset.className = 'joint-reset';
    reset.title = `复位 ${joint.name} 到参考位`;
    reset.setAttribute('aria-label', `复位 ${joint.name} 到参考位`);
    reset.innerHTML = '<svg class="i i-sm"><use href="#i-reset"/></svg>';

    const out = document.createElement('output');
    out.className = 'joint-value';
    out.setAttribute('aria-live', 'off');
    out.textContent = '0';

    meta.append(reset, out);

    const wrap = document.createElement('div');
    wrap.className = 'joint-slider-wrap';
    const slider = document.createElement('input');
    slider.type = 'range';
    slider.className = 'joint-slider';
    slider.setAttribute('aria-label', `${joint.name} ${joint.type === 'hinge' ? '角度（度）' : '位移（米）'}`);
    wrap.append(slider);

    const limits = document.createElement('div');
    limits.className = 'joint-limits';
    const minEl = document.createElement('span');
    minEl.className = 'lim-lo';
    const maxEl = document.createElement('span');
    maxEl.className = 'lim-hi';
    limits.append(minEl, maxEl);
    wrap.append(limits);

    row.append(meta, wrap);

    const entry = { joint, row, slider, valueEl: out, minEl, maxEl, range: this._computeRange(joint) };
    this.rows.set(joint.name, entry);

    const applyRangeAttrs = () => {
      const r = entry.range;
      slider.min = String(r.min);
      slider.max = String(r.max);
      slider.step = String(r.step);
      minEl.textContent = r.minLabel;
      maxEl.textContent = r.maxLabel;
      slider.title = r.title;
    };
    applyRangeAttrs();
    this._refreshEntry(entry);

    reset.addEventListener('click', () => {
      this._stopAnimation();
      // For a coupled joint, resetting it to its reference value drags the
      // rest of the closed chain along (the gripper closes again).
      this._applyPoseAction(() => joint.reset(), joint);
      this._syncAllSliders();
      this._setActivePose(null);
    });

    slider.addEventListener('pointerdown', () => {
      this._stopAnimation();
      row.classList.add('is-dragging');
    });
    slider.addEventListener('input', () => {
      this._stopAnimation();
      if (document.activeElement === slider) row.classList.add('is-dragging');
      const v = Number(slider.value);
      if (!Number.isFinite(v)) return;
      this._setJointChecked(joint, joint.type === 'hinge' ? v / RAD2DEG : v);
      this._syncAllSliders();
      this._setActivePose(null);
    });
    const endDrag = () => row.classList.remove('is-dragging');
    slider.addEventListener('change', endDrag);
    slider.addEventListener('pointerup', endDrag);
    slider.addEventListener('pointercancel', endDrag);
    slider.addEventListener('blur', endDrag);

    return row;
  }

  _refreshEntry(entry) {
    const { joint, range } = entry;
    const raw = range.isHinge ? joint.value * RAD2DEG : joint.value;
    const clamped = Math.max(range.min, Math.min(range.max, raw));
    const value = Math.abs(clamped) < 1e-9 ? 0 : clamped;
    const slider = entry.slider;
    slider.value = String(value);
    entry.valueEl.textContent = `${value.toFixed(range.digits)}${range.unit}`;
    const pct = range.max > range.min ? ((value - range.min) / (range.max - range.min)) * 100 : 0;
    slider.style.setProperty('--fill', `${Math.max(0, Math.min(100, pct)).toFixed(2)}%`);
  }

  _syncAllSliders() {
    for (const entry of this.rows.values()) this._refreshEntry(entry);
  }

  _refreshRanges() {
    for (const entry of this.rows.values()) {
      const range = this._computeRange(entry.joint);
      entry.range = range;
      entry.slider.min = String(range.min);
      entry.slider.max = String(range.max);
      entry.slider.step = String(range.step);
      entry.slider.title = range.title;
      entry.minEl.textContent = range.minLabel;
      entry.maxEl.textContent = range.maxLabel;
      const current = this._displayValue(entry.joint);
      if (current < range.min || current > range.max) {
        const clamped = Math.max(range.min, Math.min(range.max, current));
        if (entry.joint.type === 'hinge') entry.joint.setValueDegrees(clamped);
        else entry.joint.setValue(clamped);
      }
      this._refreshEntry(entry);
    }
    // Clamping a coupled joint can break a closed chain; re-solve before the
    // floor/collision baseline is rebuilt.
    if (this.model?.equalitySolver?.active) {
      this.model.equalitySolver.solve();
      this._syncAllSliders();
    }
    this._settleFloorAfterRangeChange();
  }

  _setActivePose(name) {
    for (const key of ['zero', 'home']) {
      const btn = $(`btn-${key}`);
      if (!btn) continue;
      const on = name === key;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-pressed', String(on));
    }
  }

  /* ------------------------------------------------------------- animation */

  /**
   * Candidate demo joints, swinging around the CURRENT pose. The amplitude is
   * bounded by the joint limits on both sides; the actual amplitude is later
   * scaled down until the whole loop stays clear of the floor and of other
   * links (see _planAnimation).
   */
  _getAnimationSpecs() {
    if (!this.model) return [];
    const solver = this.model.equalitySolver;
    // Joints in a closed chain (e.g. the gripper fingers) follow the joint
    // that drives them and must not be animated independently.
    let candidates = this.model.joints.filter(
      (j) => (j.type === 'hinge' || j.type === 'slide') && !(solver && solver.involves(j)),
    );
    // Prefer arm-like joints (joint1…joint7) when they exist, so grippers stay put.
    const numbered = candidates.filter((j) => /^joint\d+$/i.test(j.name));
    if (numbered.length >= 2) candidates = numbered;

    const specs = [];
    for (const joint of candidates) {
      const isSlide = joint.type === 'slide';
      const limited = Boolean(joint.limited && joint.range && joint.range.length === 2);
      let amp;
      if (limited) {
        const lo = Math.min(joint.range[0], joint.range[1]);
        const hi = Math.max(joint.range[0], joint.range[1]);
        const room = Math.min(joint.value - lo, hi - joint.value);
        if (!Number.isFinite(room)) continue;
        amp = Math.min(Math.max(room, 0) * 0.92, isSlide ? 0.12 : 0.9);
        if (isSlide ? amp < 0.01 : amp < 0.06) continue; // no room around this pose
      } else {
        amp = isSlide ? 0.1 : 0.8;
      }
      const k = specs.length;
      specs.push({
        joint,
        base: joint.value, // current pose: the loop starts and ends here
        amp,
        phase: k * 0.95,
        k,
      });
    }
    return specs;
  }

  /** Write the demo pose for time t. f scales every amplitude (1 = full). */
  _demoPose(specs, f, t) {
    const cross = Math.min(1, t / DEMO_EASE_IN);
    const ease = cross * cross * (3 - 2 * cross);
    for (const a of specs) {
      a.joint.setValue(a.base + f * a.amp * Math.sin(DEMO_OMEGA * t + a.phase) * ease);
    }
  }

  _applyAnimation(t) {
    this._demoPose(this._animations, this._animScale, t);
  }

  /** True when the sampled loop never reaches the floor or a new self-collision. */
  _animationSafe(specs, f, baseline) {
    const period = (Math.PI * 2) / DEMO_OMEGA;
    const span = period + DEMO_EASE_IN;
    const samples = 180;
    for (let i = 0; i <= samples; i += 1) {
      this._demoPose(specs, f, (i / samples) * span);
      if (!this._isAboveFloor()) return false;
      if (this.collision) {
        const hits = this.collision.scan();
        for (const key of hits) if (!baseline.has(key)) return false;
      }
    }
    return true;
  }

  /**
   * Pick the largest swing whose whole periodic loop is safe. The pose is
   * restored afterwards. Returns 1 when the guard is off (nothing to check).
   */
  _planAnimation(specs) {
    if (!this.model) return 0;
    if (!this.groundGuard) return 1;
    const original = this.model.getPose();
    const baseline = new Set(this._poseHits);
    const factors = [1, 0.8, 0.64, 0.5, 0.4, 0.32, 0.25, 0.2, 0.16, 0.12, 0.09, 0.07, 0.05, 0.035, 0.02];
    let factor = 0;
    for (const f of factors) {
      if (this._animationSafe(specs, f, baseline)) {
        factor = f;
        break;
      }
      this.model.setPose(original);
    }
    this.model.setPose(original);
    return factor;
  }

  _toggleAnimation() {
    if (!this.model) return;
    if (this.playing) {
      this._stopAnimation();
      return;
    }
    const specs = this._getAnimationSpecs();
    if (!specs.length) {
      this._toast('这个模型没有适合演示的关节。', 'info', 3000);
      return;
    }
    const factor = this._planAnimation(specs);
    if (factor <= 0) {
      this._toast('当前姿态附近没有足够的安全空间，无法演示动画。', 'info', 3200);
      return;
    }
    for (const spec of specs) spec.amp *= factor;
    this._animations = specs;
    this._animScale = 1;
    this._animTime = 0;
    this.playing = true;
    this._animGuardNotified = false;
    this._setPlayButton(true);
    this._setActivePose(null);
    this._applyAnimation(0);
    for (const spec of specs) {
      const entry = this.rows.get(spec.joint.name);
      if (entry) this._refreshEntry(entry);
    }
  }

  _stopAnimation() {
    const wasPlaying = this.playing;
    this.playing = false;
    this._animations = [];
    this._animScale = 1;
    if (wasPlaying) {
      this._setPlayButton(false);
      // The loop was validated, so the pose we stop in is a valid baseline.
      if (this.model && this.groundGuard && this.collision) {
        this._poseHits = this.collision.scan();
        this._noteSafePose();
      }
    }
  }

  _setPlayButton(playing) {
    const btn = $('btn-animate');
    if (!btn) return;
    btn.classList.toggle('is-playing', playing);
    btn.setAttribute('aria-pressed', String(playing));
    const use = $('play-icon').querySelector('use');
    if (use) use.setAttribute('href', playing ? '#i-pause' : '#i-play');
    $('play-label').textContent = playing ? '暂停动画' : '演示动画';
  }

  _frame(dt) {
    if (this.playing && this.model) {
      this._animTime += dt;
      this._applyAnimation(this._animTime);
      for (const spec of this._animations) {
        const entry = this.rows.get(spec.joint.name);
        if (entry) this._refreshEntry(entry);
      }
    }
    // Viewport joint dragging needs hover picking + gizmo tracking every frame.
    if (this.jointDrag) this.jointDrag.update(dt);
  }

  /* --------------------------------------- ground guard & viewport joint drag */

  /**
   * A move is rejected only when it pushes the mesh further below the floor.
   * If a pose is already under the floor (guard was off), moves that raise it
   * stay allowed so the model can always climb back out.
   */
  _floorBlocked(lowestBefore, lowestAfter) {
    if (!this.groundGuard || this.floorZ == null) return false;
    if (!Number.isFinite(lowestAfter)) return false;
    return lowestAfter < this.floorZ - 5e-4 && lowestAfter < lowestBefore - 1e-6;
  }

  _isAboveFloor() {
    if (!this.model || this.floorZ == null) return true;
    const lowest = this.model.getLowestZ();
    return !Number.isFinite(lowest) || lowest >= this.floorZ - 5e-4;
  }

  _noteSafePose() {
    if (!this.model || !this.groundGuard) return;
    // Only remember poses that clear the floor AND have no self-intersections.
    if (this._isAboveFloor() && this._poseHits.length === 0) this._lastSafePose = this.model.getPose();
  }

  /**
   * Explicit pose switches (zero, home, a single reset) are never refused.
   * Instead they re-ground the grid on the resulting lowest point, so a
   * canonical pose that sits lower than the previous one still rests on
   * the floor. Continuous edits (slider, demo, viewport drag) are blocked
   * by _setJointChecked before they can push the mesh below it.
   */
  _applyPoseAction(mutate, fixed = null) {
    if (!this.model) return false;
    mutate();
    // A single-joint reset can pull a closed chain apart; the other joints
    // take the nearest consistent values.
    this.model.equalitySolver?.solve(fixed);
    if (this.groundGuard) {
      const lowest = this.model.getLowestZ();
      if (Number.isFinite(lowest)) {
        this.floorZ = lowest;
        const box = this.model.computeBounds();
        if (box && !box.isEmpty()) this.stage.setModelBounds(box, this.floorZ);
      }
    }
    // A canonical pose is allowed even if it overlaps something; remember the
    // overlapping pairs so later moves can escape them but never make new ones.
    this._poseHits = this.groundGuard && this.collision ? this.collision.scan() : [];
    this._noteSafePose();
    return true;
  }

  /** Limit changes can clamp several joints at once; let the floor drop if needed. */
  _settleFloorAfterRangeChange() {
    if (this.model && this.groundGuard) {
      const lowest = this.model.getLowestZ();
      if (Number.isFinite(lowest) && this.floorZ != null && lowest < this.floorZ - 5e-4) {
        this.floorZ = lowest;
        const box = this.model.computeBounds();
        if (box && !box.isEmpty()) this.stage.setModelBounds(box, this.floorZ);
      }
    }
    this._poseHits = this.groundGuard && this.collision ? this.collision.scan() : [];
    this._noteSafePose();
  }

  /**
   * Set one numeric joint and roll the change back if it would sink below the
   * floor or start a new self-intersection. Pairs that already overlap at the
   * current pose (baseline) stay allowed so the pose can always be escaped.
   */
  _setJointChecked(joint, value, { silent = false } = {}) {
    if (!this.model || typeof joint.value !== 'number' || !Number.isFinite(value)) return false;
    if (Math.abs(value - joint.value) < 1e-12) return true;
    // Whole-pose snapshot: a coupled joint set changes several joints at once.
    const previousPose = this.model.getPose();
    const lowestBefore = this.model.getLowestZ();
    joint.setValue(value);
    // Closed chains such as the xArm7 gripper: solve the remaining joints of
    // the linkage for the new value of the joint the user is driving.
    const solver = this.model.equalitySolver;
    if (solver && solver.active && !solver.solve(joint)) {
      this.model.setPose(previousPose);
      if (!silent) this._notifyEqualityBlock();
      return false;
    }
    const lowestAfter = this.model.getLowestZ();
    const floorCause = this._floorBlocked(lowestBefore, lowestAfter);
    let blocked = floorCause;
    let hits = null;
    if (this.groundGuard && this.collision) {
      hits = this.collision.scan();
      if (hits.length) {
        if (this._poseHits.length === 0) {
          blocked = true;
        } else {
          const baseline = new Set(this._poseHits);
          if (hits.some((key) => !baseline.has(key))) blocked = true;
        }
      }
    }
    if (blocked) {
      this.model.setPose(previousPose);
      if (!silent) {
        if (floorCause) this._notifyFloorBlock();
        else this._notifyCollisionBlock();
      }
      return false;
    }
    if (hits) this._poseHits = hits;
    this._noteSafePose();
    return true;
  }

  _notifyFloorBlock() {
    const now = performance.now();
    if (now - this._lastFloorNoticeAt < 3000) return;
    this._lastFloorNoticeAt = now;
    this._toast('已阻止穿模：再移动会让模型低于地面。', 'info', 2400);
  }

  _notifyCollisionBlock() {
    const now = performance.now();
    if (now - this._lastFloorNoticeAt < 3000) return;
    this._lastFloorNoticeAt = now;
    this._toast('已阻止穿模：连杆之间即将相互穿透。', 'info', 2400);
  }

  _notifyEqualityBlock() {
    const now = performance.now();
    if (now - this._lastFloorNoticeAt < 3000) return;
    this._lastFloorNoticeAt = now;
    this._toast('关节受连杆约束限制，无法继续移动。', 'info', 2400);
  }

  _setGroundGuard(on) {
    this.groundGuard = Boolean(on);
    $('ground-guard').setAttribute('aria-checked', String(this.groundGuard));
    if (!this.groundGuard || !this.model) return;
    // Coming back from an unguarded pose that sank below the floor or overlaps
    // another link: fall back to the last pose that was clear of both.
    this._poseHits = this.collision ? this.collision.scan() : [];
    if ((!this._isAboveFloor() || this._poseHits.length > 0) && Array.isArray(this._lastSafePose)) {
      this.model.setPose(this._lastSafePose);
      const lowest = this.model.getLowestZ();
      if (Number.isFinite(lowest)) {
        this.floorZ = lowest;
        const box = this.model.computeBounds();
        if (box && !box.isEmpty()) this.stage.setModelBounds(box, this.floorZ);
      }
      this._syncAllSliders();
      this._setActivePose(null);
      this._toast('已恢复到最近的安全姿态。', 'info', 2600);
      this._poseHits = this.collision ? this.collision.scan() : [];
      this._noteSafePose();
    }
  }

  _onManipulatorChange(joint, nextValue) {
    if (!this.model) return;
    this._stopAnimation();
    let target = nextValue;
    if (!this.ignoreLimits && joint.limited && Array.isArray(joint.range) && joint.range.length === 2) {
      target = Math.max(joint.range[0], Math.min(joint.range[1], target));
    }
    if (Math.abs(target - joint.value) > 1e-9) this._setJointChecked(joint, target);
    // Equality-coupled joints moved as well — refresh every slider.
    this._syncAllSliders();
    this._setActivePose(null);
  }

  /** Mirror the viewport selection in the joint list (the row lights up too). */
  _onManipulatorSelect(joint) {
    for (const entry of this.rows.values()) {
      entry.row.classList.toggle('is-selected', Boolean(joint) && entry.joint === joint);
    }
    if (joint) {
      const entry = this.rows.get(joint.name);
      if (entry) entry.row.scrollIntoView({ block: 'nearest' });
    }
  }

  _setJointDrag(on) {
    const numeric = Boolean(
      this.model && this.model.joints.some((j) => j.type === 'hinge' || j.type === 'slide'),
    );
    this.jointDrag.setEnabled(Boolean(on) && numeric);
    $('joint-drag-btn').setAttribute('aria-pressed', String(this.jointDrag.enabled));
  }

  /* ------------------------------------------------------------ side panels */

  _applySideState() {
    const workspace = document.querySelector('.workspace');
    if (!workspace) return;
    for (const side of ['left', 'right']) {
      const collapsed = this._sideCollapsed[side] && this._sideQueries[side].matches;
      workspace.classList.toggle(`is-${side}-collapsed`, collapsed);
      const panel = $(`panel-${side}`);
      if (panel) {
        panel.inert = collapsed;
        if (collapsed) panel.setAttribute('aria-hidden', 'true');
        else panel.removeAttribute('aria-hidden');
      }
      const collapseBtn = $(`${side}-collapse`);
      if (collapseBtn) collapseBtn.setAttribute('aria-expanded', String(!collapsed));
      const reopenBtn = $(`${side}-reopen`);
      if (reopenBtn) {
        reopenBtn.hidden = !collapsed;
        reopenBtn.setAttribute('aria-expanded', String(!collapsed));
      }
    }
  }

  _setSideCollapsed(side, collapsed) {
    if (!this._sideQueries[side].matches) return;
    this._sideCollapsed[side] = collapsed;
    this._applySideState();
    const target = collapsed ? $(`${side}-reopen`) : $(`${side}-collapse`);
    if (target) target.focus({ preventScroll: true });
    // The ResizeObserver will also catch this; resize now so the canvas fills
    // the freed space without waiting for the transition to finish.
    if (typeof this.stage.resize === 'function') this.stage.resize();
  }

  /* --------------------------------------------------------------- overlays */

  _applyOverlayState() {
    this.stage.setGridVisible(this.overlayState.grid);
    this.stage.setAxesVisible(this.overlayState.axes);
    if (this.model) {
      this.model.setCollisionVisible(this.overlayState.collision);
      this.model.setWireframe(this.overlayState.wireframe);
      // The selection tint clones materials, so rebuild it from the (possibly
      // just toggled) originals.
      this.jointDrag?.refreshHighlight();
    }
    for (const btn of this.overlayButtons) {
      btn.setAttribute('aria-pressed', String(Boolean(this.overlayState[btn.dataset.overlay])));
    }
  }

  _setActiveView(name) {
    for (const btn of this.viewButtons) {
      const on = btn.dataset.view === name;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-pressed', String(on));
    }
  }

  _syncViewToCamera() {
    const cur = this.stage.currentView;
    let matched = null;
    if (cur && VIEWS[cur]) {
      const dir = this.stage.camera.position.clone().sub(this.stage.controls.target).normalize();
      const viewDir = new THREE.Vector3().fromArray(VIEWS[cur].direction).normalize();
      if (dir.dot(viewDir) > 0.9995) matched = cur;
    }
    if (!matched) this.stage.currentView = null;
    this._setActiveView(matched);
  }

  _fitView() {
    if (!this.model) return;
    this._refreshStageBounds();
    this.stage.fit({ animate: true });
    this._setActiveView(null);
  }

  /** Re-measure the current pose so the grid and camera framing follow it. */
  _refreshStageBounds(fallback = false) {
    if (!this.model) return;
    const box = this.model.computeBounds();
    if (box && !box.isEmpty()) {
      this.stage.setModelBounds(box, this.floorZ);
    } else if (fallback) {
      this.stage.setModelBounds(
        new THREE.Box3(new THREE.Vector3(-0.4, -0.4, 0), new THREE.Vector3(0.4, 0.4, 0.8)),
      );
    }
  }

  /* ------------------------------------------------------------------- tree */

  _buildTree(model) {
    const scroll = $('tree-scroll');
    scroll.replaceChildren();
    const roots = model.spec?.rootBodies || [];

    const render = (body, depth, isLast, container) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tree-row';
      btn.dataset.body = body.name;
      btn.style.setProperty('--depth', String(depth));
      btn.title = `${body.name} — 点击聚焦`;

      const branch = document.createElement('span');
      branch.className = 'tree-branch';
      branch.setAttribute('aria-hidden', 'true');
      branch.textContent = depth === 0 ? '•' : isLast ? '└' : '├';

      const name = document.createElement('span');
      name.className = 'tree-name';
      name.textContent = body.name;

      btn.append(branch, name);

      const parts = [];
      if (body.joints?.length) parts.push(`${body.joints.length}j`);
      if (body.geoms?.length) parts.push(`${body.geoms.length}g`);
      if (parts.length) {
        const count = document.createElement('span');
        count.className = 'tree-count';
        count.textContent = parts.join(' · ');
        btn.append(count);
      }

      btn.addEventListener('click', () => this._focusBody(body.name));
      container.append(btn);

      for (const [i, child] of (body.children || []).entries()) {
        render(child, depth + 1, i === (body.children || []).length - 1, container);
      }
    };

    if (!roots.length) {
      scroll.append(placeholder('这个模型没有 body 结构。'));
      $('tab-count-tree').textContent = '0';
      return;
    }
    const tree = document.createElement('div');
    tree.className = 'tree';
    tree.setAttribute('role', 'group');
    tree.setAttribute('aria-label', 'Body 层级');
    for (const root of roots) render(root, 0, true, tree);
    scroll.append(tree);
    $('tab-count-tree').textContent = String(countBodies(roots));
  }

  _setActiveTreeRow(name) {
    for (const row of document.querySelectorAll('.tree-row')) {
      row.classList.toggle('is-active', name != null && row.dataset.body === name);
    }
  }

  _focusBody(name) {
    if (!this.model) return;
    const box = this.model.computeBodyBounds(name);
    if (!box || box.isEmpty()) {
      this._toast(`“${name}” 没有可视几何体，无法聚焦。`, 'info', 3200);
      return;
    }
    this.stage.frameBox(box, { animate: true, padding: 1.5 });
    this.stage.currentView = null;
    this._setActiveView(null);
    this._setActiveTreeRow(name);
  }

  /* ------------------------------------------------------------------ toast */

  _toast(message, type = 'info', timeout = 4800) {
    const root = $('toasts');
    if (!root) return;
    const icon = type === 'error' ? 'i-alert' : type === 'success' ? 'i-check' : 'i-info';
    const div = document.createElement('div');
    div.className = 'toast';
    div.dataset.type = type;
    div.setAttribute('role', type === 'error' ? 'alert' : 'status');

    const iconEl = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    iconEl.setAttribute('class', 'i toast-icon');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', `#${icon}`);
    iconEl.append(use);

    const msg = document.createElement('span');
    msg.className = 'toast-msg';
    msg.textContent = message;

    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'toast-close';
    close.setAttribute('aria-label', '关闭提示');
    close.innerHTML = '<svg class="i i-sm"><use href="#i-x"/></svg>';

    div.append(iconEl, msg, close);
    const remove = () => {
      if (!div.isConnected) return;
      div.classList.add('is-leaving');
      window.setTimeout(() => div.remove(), 190);
    };
    close.addEventListener('click', remove);
    root.append(div);
    while (root.children.length > 3) root.firstElementChild.remove();
    if (timeout > 0) window.setTimeout(remove, timeout);
  }
}

/* ----------------------------------------------------------------------- go */

const app = new App();
export default app;
