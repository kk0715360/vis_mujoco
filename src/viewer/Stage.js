// Studio stage: renderer, Z-up camera, lighting, shadow-catching floor, an
// anti-aliased radial grid, environment map and animated camera framing.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

export const VIEWS = {
  iso: { label: 'ISO', direction: [1.15, -1.72, 0.82] },
  front: { label: 'FRONT', direction: [0.0, -1.0, 0.1] },
  top: { label: 'TOP', direction: [0.0, -0.03, 1.0] },
};

const GRID_VERTEX = /* glsl */ `
  varying vec2 vWorldXY;
  void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorldXY = world.xy;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

const GRID_FRAGMENT = /* glsl */ `
  varying vec2 vWorldXY;
  uniform vec2 uCenter;
  uniform float uCell;
  uniform float uMajor;
  uniform float uFadeStart;
  uniform float uFadeEnd;

  float lineMask(vec2 p, float size) {
    vec2 q = p / size;
    vec2 d = abs(fract(q - 0.5) - 0.5) / fwidth(q);
    return 1.0 - min(min(d.x, d.y), 1.0);
  }

  void main() {
    float dist = distance(vWorldXY, uCenter);
    float fade = 1.0 - smoothstep(uFadeStart, uFadeEnd, dist);
    float minor = lineMask(vWorldXY, uCell);
    float major = lineMask(vWorldXY, uMajor);
    float a = max(minor * 0.11, major * 0.22) * fade;
    if (a < 0.002) discard;
    vec3 col = mix(vec3(0.55, 0.64, 0.76), vec3(0.82, 0.9, 1.0), major);
    gl_FragColor = vec4(col, a);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

function makeRadialAlphaTexture(size = 256) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.42, 'rgba(255,255,255,1)');
  g.addColorStop(0.72, 'rgba(255,255,255,0.38)');
  g.addColorStop(0.92, 'rgba(255,255,255,0.06)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.NoColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

function niceCell(radius) {
  const candidates = [0.02, 0.05, 0.1, 0.2, 0.25, 0.5, 1, 2];
  const target = radius / 7;
  let best = candidates[0];
  let bestDiff = Infinity;
  for (const c of candidates) {
    const diff = Math.abs(Math.log(c / target));
    if (diff < bestDiff) {
      bestDiff = diff;
      best = c;
    }
  }
  // Prefer a clean decimal grid: when radius is small, never draw cells > 0.5 m
  return Math.min(best, 0.5);
}

const easeInOutCubic = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

export class Stage {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {HTMLElement} container element whose size drives the canvas
   */
  constructor(canvas, container) {
    this.canvas = canvas;
    this.container = container;
    this.disposed = false;
    this.onFrame = null;
    this.onControlStart = null;
    this.onControlEnd = null;
    this.bounds = null;
    this.modelRadius = 0.7;
    this.groundZ = 0;
    this._tween = null;

    const renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
    });
    this.renderer = renderer;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setClearColor(0x000000, 0);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.06;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    /* --------------------------------------------------------------- scene */
    this.scene = new THREE.Scene();
    this.scene.environmentIntensity = 0.52;

    this.camera = new THREE.PerspectiveCamera(30, 1, 0.02, 120);
    this.camera.up.set(0, 0, 1); // Z-up: MuJoCo / mostly robotics convention
    this.camera.position.set(2.6, -3.6, 2.2);

    const controls = new OrbitControls(this.camera, canvas);
    this.controls = controls;
    controls.enableDamping = true;
    controls.dampingFactor = 0.085;
    controls.rotateSpeed = 0.72;
    controls.zoomSpeed = 0.85;
    controls.panSpeed = 0.82;
    controls.screenSpacePanning = true;
    controls.target.set(0, 0, 0.65);
    controls.minDistance = 0.08;
    controls.maxDistance = 14;
    controls.addEventListener('start', () => {
      this._tween = null;
      this.onControlStart?.();
    });
    controls.addEventListener('end', () => this.onControlEnd?.());

    /* --------------------------------------------------------- environment */
    const pmrem = new THREE.PMREMGenerator(renderer);
    this.pmrem = pmrem;
    const envScene = new RoomEnvironment();
    this.envRT = pmrem.fromScene(envScene, 0.04);
    envScene.dispose?.();
    this.scene.environment = this.envRT.texture;

    /* -------------------------------------------------------------- lights */
    this.keyLight = new THREE.DirectionalLight(0xfff4e6, 2.35);
    this.fillLight = new THREE.DirectionalLight(0xbdd4ff, 0.7);
    this.rimLight = new THREE.DirectionalLight(0xffd3a6, 1.25);
    this.hemiLight = new THREE.HemisphereLight(0x9db8e0, 0x080a0d, 0.32);

    const key = this.keyLight;
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.bias = -0.00035;
    key.shadow.normalBias = 0.012;
    key.shadow.camera.near = 0.2;
    key.shadow.camera.far = 12;
    this.keyLightDir = new THREE.Vector3(2.0, -2.9, 3.3).normalize();
    this.fillLightDir = new THREE.Vector3(-3.0, -1.4, 1.5).normalize();
    this.rimLightDir = new THREE.Vector3(-0.9, 3.2, 1.75).normalize();
    this.scene.add(this.keyLight, this.keyLight.target);
    this.scene.add(this.fillLight, this.fillLight.target);
    this.scene.add(this.rimLight, this.rimLight.target);
    this.scene.add(this.hemiLight);

    /* ---------------------------------------------------------- ground rig */
    this.groundGroup = new THREE.Group();
    this.groundGroup.name = 'studio-ground';
    this.scene.add(this.groundGroup);

    const alphaTex = makeRadialAlphaTexture();
    this.floor = new THREE.Mesh(
      new THREE.CircleGeometry(1, 96),
      new THREE.MeshStandardMaterial({
        color: 0x1a2129,
        roughness: 0.62,
        metalness: 0.18,
        envMapIntensity: 0.55,
        transparent: true,
        alphaMap: alphaTex,
        depthWrite: false,
      }),
    );
    this.floor.name = 'studio-floor';
    this.floor.receiveShadow = true;
    this.floor.renderOrder = 0;
    this.groundGroup.add(this.floor);

    this.gridMaterial = new THREE.ShaderMaterial({
      vertexShader: GRID_VERTEX,
      fragmentShader: GRID_FRAGMENT,
      uniforms: {
        uCenter: { value: new THREE.Vector2(0, 0) },
        uCell: { value: 0.1 },
        uMajor: { value: 1.0 },
        uFadeStart: { value: 0.9 },
        uFadeEnd: { value: 2.4 },
      },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.grid = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.gridMaterial);
    this.grid.name = 'studio-grid';
    this.grid.renderOrder = 1;
    this.groundGroup.add(this.grid);

    this.axes = new THREE.AxesHelper(1);
    this.axes.name = 'world-axes';
    this.axes.material.depthTest = false;
    this.axes.material.transparent = true;
    this.axes.material.opacity = 0.95;
    this.axes.renderOrder = 4;
    this.axes.visible = false;
    this.groundGroup.add(this.axes);

    /* ------------------------------------------------------------- events */
    this._clock = new THREE.Clock();
    this._resizeObserver = new ResizeObserver(() => this.resize());
    this._resizeObserver.observe(container);
    this.resize();

    this.renderer.setAnimationLoop(() => this._tick());
  }

  /* ------------------------------------------------------------ lifecycle */

  resize() {
    if (this.disposed) return;
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    if (w === 0 || h === 0) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  /**
   * Recompute ground, grid footprint, shadows and light framing for a model.
   * `groundZ` optionally pins the floor reference (otherwise box.min.z is used).
   */
  setModelBounds(box, groundZ = null) {
    if (!box || box.isEmpty()) return;
    this.bounds = box.clone();
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const radius = Math.max(size.length() / 2, 0.12);
    this.modelCenter = center;
    this.modelRadius = radius;
    this.groundZ = Number.isFinite(groundZ) ? groundZ : box.min.z;

    const cell = niceCell(radius);
    const u = this.gridMaterial.uniforms;
    u.uCenter.value.set(center.x, center.y);
    u.uCell.value = cell;
    u.uMajor.value = cell * 10;
    const fadeStart = Math.max(radius * 1.25 + cell * 2, 0.55);
    const fadeEnd = Math.max(fadeStart * 2.1, radius * 3.3);
    u.uFadeStart.value = fadeStart;
    u.uFadeEnd.value = fadeEnd;
    const gridSize = fadeEnd * 2.16;
    this.grid.scale.set(gridSize, gridSize, 1);
    this.grid.position.set(center.x, center.y, this.groundZ + 0.0012);

    this.floor.scale.setScalar(fadeEnd * 1.38);
    this.floor.position.set(center.x, center.y, this.groundZ - 0.001);

    this.axes.position.set(center.x, center.y, this.groundZ + 0.004);
    const axesScale = Math.min(Math.max(radius * 0.5, 0.15), 0.7);
    this.axes.scale.setScalar(axesScale);
    this.axes.material.depthTest = false;

    // Lights and shadows track the model footprint.
    const lightDist = radius * 5.2 + 1.2;
    this.keyLight.target.position.copy(center);
    this.keyLight.position.copy(center).addScaledVector(this.keyLightDir, lightDist);
    this.fillLight.target.position.copy(center);
    this.fillLight.position.copy(center).addScaledVector(this.fillLightDir, radius * 4 + 1);
    this.rimLight.target.position.copy(center);
    this.rimLight.position.copy(center).addScaledVector(this.rimLightDir, radius * 4 + 1);
    this.hemiLight.position.copy(center).add(new THREE.Vector3(0, 0, radius * 2));

    const cam = this.keyLight.shadow.camera;
    const extent = radius * 1.42 + 0.18;
    cam.left = -extent;
    cam.right = extent;
    cam.top = extent;
    cam.bottom = -extent;
    cam.near = Math.max(0.1, lightDist - radius * 3 - 2);
    cam.far = lightDist + radius * 3 + 2;
    cam.updateProjectionMatrix();
    this.keyLight.shadow.bias = -0.00035;
    this.keyLight.shadow.normalBias = Math.max(0.003, radius * 0.012);
    this.keyLight.shadow.needsUpdate = true;
    for (const l of [this.keyLight, this.fillLight, this.rimLight]) l.target.updateMatrixWorld();
  }

  /* --------------------------------------------------------------- camera */

  /**
   * Frame a bounding box.
   * @param {THREE.Box3} box
   * @param {{direction?: THREE.Vector3, animate?: boolean, padding?: number,
   *          duration?: number, offsetTarget?: THREE.Vector3}} opts
   */
  frameBox(box, opts = {}) {
    if (!box || box.isEmpty()) return;
    const { animate = true, padding = 1.18, duration = 680 } = opts;
    let dir = opts.direction ? opts.direction.clone() : this.camera.position.clone().sub(this.controls.target);
    if (dir.lengthSq() < 1e-10) dir.set(1.15, -1.72, 0.82);
    dir.normalize();
    const center = box.getCenter(new THREE.Vector3());
    if (opts.offsetTarget) center.add(opts.offsetTarget);
    const size = box.getSize(new THREE.Vector3());
    const radius = Math.max(size.length() / 2, 0.05);
    const vFov = THREE.MathUtils.degToRad(this.camera.fov);
    const aspect = Math.max(this.camera.aspect || 1, 0.2);
    const hFov = 2 * Math.atan(Math.tan(vFov / 2) * aspect);
    const dist = (radius / Math.sin(Math.min(vFov, hFov) / 2)) * padding;
    const toPos = center.clone().addScaledVector(dir, dist);

    this.controls.minDistance = Math.max(0.02, Math.min(radius * 0.3, 0.08));
    this.controls.maxDistance = Math.max(dist * 6, 6);
    this.camera.near = Math.max(0.008, Math.min(radius * 0.06, 0.05));
    this.camera.far = Math.max(60, dist * 30);
    this.camera.updateProjectionMatrix();

    if (!animate || this._prefersReducedMotion) {
      this._tween = null;
      this.camera.position.copy(toPos);
      this.controls.target.copy(center);
      this.controls.update();
      return;
    }
    this._tween = {
      start: performance.now(),
      duration,
      fromPos: this.camera.position.clone(),
      toPos,
      fromTarget: this.controls.target.clone(),
      toTarget: center,
    };
  }

  get prefersReducedMotion() {
    return this._prefersReducedMotion ?? false;
  }

  set prefersReducedMotion(value) {
    this._prefersReducedMotion = Boolean(value);
  }

  setView(name, opts = {}) {
    const view = VIEWS[name];
    if (!view) return;
    this.currentView = name;
    const dir = new THREE.Vector3().fromArray(view.direction);
    this.frameBox(this.bounds, { ...opts, direction: dir });
  }

  /** Fit the model in view, keeping the user's current orbit angle. */
  fit(opts = {}) {
    this.currentView = null;
    this.frameBox(this.bounds, opts);
  }

  resetView(opts = {}) {
    this.setView('iso', opts);
  }

  /* -------------------------------------------------------------- toggles */

  setGridVisible(visible) {
    this.grid.visible = Boolean(visible);
  }

  setAxesVisible(visible) {
    this.axes.visible = Boolean(visible);
  }

  /* ---------------------------------------------------------------- frame */

  _tick() {
    if (this.disposed) return;
    const dt = Math.min(this._clock.getDelta(), 0.05);
    if (this._tween) {
      const tw = this._tween;
      const t = Math.min(1, Math.max(0, (performance.now() - tw.start) / tw.duration));
      const k = easeInOutCubic(t);
      this.camera.position.lerpVectors(tw.fromPos, tw.toPos, k);
      this.controls.target.lerpVectors(tw.fromTarget, tw.toTarget, k);
      if (t >= 1) this._tween = null;
    }
    this.controls.update();
    if (this.onFrame) this.onFrame(dt, this._clock.elapsedTime);
    this.renderer.render(this.scene, this.camera);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.renderer.setAnimationLoop(null);
    this._resizeObserver.disconnect();
    this.controls.dispose();
    this.grid.geometry.dispose();
    this.gridMaterial.dispose();
    this.floor.geometry.dispose();
    this.floor.material.alphaMap?.dispose();
    this.floor.material.dispose();
    this.axes.geometry.dispose();
    this.axes.material.dispose();
    this.envRT.dispose();
    this.pmrem.dispose();
    this.renderer.dispose();
  }
}
