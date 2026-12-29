import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const APP_URL = process.env.APP_URL || 'http://127.0.0.1:4173/';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURES = path.join(ROOT, 'tests', 'fixtures');
const OUTPUT = path.join(ROOT, 'tests', 'output');
fs.mkdirSync(OUTPUT, { recursive: true });
const scratch = (name) => path.join(OUTPUT, name);
const fixture = (name) => path.join(FIXTURES, name);

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : `  → ${detail}`}`);
};
const near = (a, b, eps = 0.02) => Math.abs(a - b) <= eps;
const deg = (r) => (r * 180) / Math.PI;

// Reuse an existing Chrome when CDP_URL is set, otherwise launch the locally
// installed Google Chrome through Playwright (run `npm run preview` first).
const browser = process.env.CDP_URL
  ? await chromium.connectOverCDP(process.env.CDP_URL)
  : await chromium.launch({
      channel: process.env.CHROME_CHANNEL || 'chrome',
      headless: true,
      args: ['--enable-unsafe-swiftshader'],
    });
const context = process.env.CDP_URL ? browser.contexts()[0] : await browser.newContext();
const page = await context.newPage();
const errors = [];
const warnings = [];
const failedReq = [];
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text().slice(0, 500));
  else if (m.type() === 'warning') warnings.push(m.text().slice(0, 300));
});
page.on('pageerror', (e) => errors.push('PAGEERROR: ' + e.message));
page.on('requestfailed', (r) => failedReq.push(`${r.url()} :: ${r.failure()?.errorText}`));

try {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(APP_URL, { waitUntil: 'load' });
  await page.waitForFunction(
    () => window.__ARTICULATE__?.getModel() && document.getElementById('app')?.dataset.ready === 'true',
    null,
    { timeout: 45000 },
  );
  await page.waitForTimeout(1300);

  const jointState = () =>
    page.evaluate(() => {
      const m = window.__ARTICULATE__.getModel();
      const toDeg = (r) => (r * 180) / Math.PI;
      return m.joints.map((j) => ({
        name: j.name,
        type: j.type,
        value: j.value,
        deg: j.type === 'hinge' ? toDeg(j.value) : j.value,
      }));
    });
  const display = () =>
    page.evaluate(() => ({
      zero: document.getElementById('btn-zero').getAttribute('aria-pressed'),
      home: document.getElementById('btn-home').getAttribute('aria-pressed'),
      visibleRows: [...document.querySelectorAll('.joint-row')].filter((r) => r.offsetParent !== null).length,
      totalRows: document.querySelectorAll('.joint-row').length,
      sliderValues: Object.fromEntries(
        [...document.querySelectorAll('.joint-row')].map((r) => [r.dataset.joint, r.querySelector('.joint-slider')?.value ?? null]),
      ),
      outputs: Object.fromEntries(
        [...document.querySelectorAll('.joint-row')].map((r) => [r.dataset.joint, r.querySelector('.joint-value')?.textContent ?? null]),
      ),
    }));

  /* ------------------------------------------------------------ A. initial */
  const initial = await page.evaluate(() => {
    const a = window.__ARTICULATE__;
    const m = a.getModel();
    const rect = (sel) => {
      const r = document.querySelector(sel)?.getBoundingClientRect();
      return r ? { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) } : null;
    };
    return {
      title: document.title,
      modelName: m.modelName,
      stats: m.stats,
      jointCount: m.joints.length,
      bodyCount: m.spec.rootBodies.length,
      groups: [...document.querySelectorAll('.group-title')].map((e) => e.textContent.replace(/\s+/g, ' ').trim()),
      groupToggleText: document.querySelector('.group-toggle')?.textContent.replace(/\s+/g, ' ').trim(),
      overlay: Object.fromEntries(
        [...document.querySelectorAll('[data-overlay]')].map((b) => [b.dataset.overlay, b.getAttribute('aria-pressed')]),
      ),
      activeView: [...document.querySelectorAll('[data-view].is-active')].map((b) => b.dataset.view),
      diagHidden: document.getElementById('diag').hidden,
      diagCount: document.getElementById('diag-count').textContent,
      ignore: document.getElementById('ignore-limits').getAttribute('aria-checked'),
      title_badge: document.getElementById('model-badge').textContent,
      sourceHidden: document.getElementById('source-link').hidden,
      status: document.getElementById('status-text').textContent,
      statusState: document.getElementById('status-pill').dataset.state,
      rows: document.querySelectorAll('.joint-row').length,
      visibleRows: [...document.querySelectorAll('.joint-row')].filter((r) => r.offsetParent !== null).length,
      stage: rect('#stage-wrap'),
      footer: (() => { const r = document.querySelector('.left-foot')?.getBoundingClientRect(); return r ? { y: Math.round(r.y), bottom: Math.round(r.bottom) } : null; })(),
      docSize: [document.documentElement.scrollWidth, document.documentElement.scrollHeight],
      homeDisabled: document.getElementById('btn-home').disabled,
    };
  });
  check('preset loads to READY', initial.status === 'READY' && initial.statusState === 'ready', JSON.stringify([initial.status, initial.statusState]));
  check('title mentions xArm7', initial.title.includes('xArm7'), initial.title);
  check('xarm7 stats', initial.stats.bodies === 15 && initial.stats.joints === 13 && initial.stats.triangles === 86319 && initial.stats.loadedMeshes === 15 && initial.stats.brokenMeshes === 0, JSON.stringify(initial.stats));
  check('13 joint rows, 7 arm + 6 gripper groups', initial.rows === 13 && initial.visibleRows === 7 && initial.groups.length === 2, JSON.stringify(initial.groups));
  check('gripper group label', initial.groups[1].includes('夹爪') && initial.groups[1].includes('GRIPPER'), initial.groups[1]);
  check('overlay defaults', initial.overlay.grid === 'true' && initial.overlay.axes === 'false' && initial.overlay.collision === 'false' && initial.overlay.wireframe === 'false', JSON.stringify(initial.overlay));
  check('iso default view active', initial.activeView.join(',') === 'iso', JSON.stringify(initial.activeView));
  check('preset badge / source link / ignore switch defaults', initial.title_badge === 'PRESET' && initial.sourceHidden === false && initial.ignore === 'false', JSON.stringify([initial.title_badge, initial.sourceHidden, initial.ignore]));
  check('diagnostics collapsed with zero items', initial.diagHidden === true, JSON.stringify([initial.diagHidden, initial.diagCount]));
  check('no document scroll overflow at 1440x900', initial.docSize[0] === 1440 && initial.docSize[1] === 900, JSON.stringify(initial.docSize));
  check('left footer fully inside viewport', initial.footer && initial.footer.bottom <= 900, JSON.stringify(initial.footer));

  const home = await jointState();
  check('home keyframe applied on preset', near(deg(home[0].value), 0) && near(deg(home[1].value), -14.15, 0.05) && near(deg(home[3].value), 52.08, 0.05), JSON.stringify(home.slice(0, 7).map((j) => +deg(j.value).toFixed(2))));
  let d = await display();
  check('home pose button highlighted', d.home === 'true' && d.zero === 'false', JSON.stringify(d));
  check('gripper group is collapsed', d.visibleRows === 7, String(d.visibleRows));

  /* ------------------------------------------------------ B. gripper toggle */
  await page.locator('.group-toggle').click();
  await page.waitForTimeout(120);
  d = await display();
  check('gripper group expands to 13 visible rows', d.visibleRows === 13, String(d.visibleRows));
  check('group-toggle aria-expanded true', (await page.locator('.group-toggle').getAttribute('aria-expanded')) === 'true');

  /* --------------------------------------------------------- C. joint slider */
  const framePose = () =>
    page.evaluate(() => {
      const m = window.__ARTICULATE__.getModel();
      m.updateMatrixWorld(true);
      const f = m.getBodyFrame('link1');
      const p = f.position.clone();
      f.getWorldPosition(p);
      const q = f.quaternion.clone();
      f.getWorldQuaternion(q);
      return [...p.toArray(), ...q.toArray()];
    });
  const q0 = await framePose();
  await page.locator('.joint-row[data-joint="joint1"] .joint-slider').evaluate((el, v) => {
    el.value = String(v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }, 45);
  await page.waitForTimeout(80);
  let js = await jointState();
  d = await display();
  check('joint1 slider drives model to 45deg', near(deg(js[0].value), 45, 0.15), String(deg(js[0].value)));
  check('joint1 readout shows 45.0 deg', d.outputs.joint1 === '45.0°', d.outputs.joint1);
  const q1 = await framePose();
  check('3D frame actually rotated', q0.some((v, i) => Math.abs(v - q1[i]) > 1e-4), JSON.stringify([q0, q1]));
  check('manual edit clears active pose highlight', d.home === 'false' && d.zero === 'false', JSON.stringify([d.home, d.zero]));

  await page.locator('.joint-row[data-joint="joint1"] .joint-reset').click();
  await page.waitForTimeout(80);
  js = await jointState();
  check('row reset returns joint to reference', near(deg(js[0].value), 0, 0.01), String(deg(js[0].value)));

  await page.locator('#btn-home').click();
  await page.waitForTimeout(100);
  js = await jointState();
  check('Home button restores keyframe', near(deg(js[1].value), -14.15, 0.05) && near(deg(js[5].value), 66.26, 0.05), JSON.stringify(js.slice(0, 7).map((j) => +deg(j.value).toFixed(2))));

  await page.locator('#btn-zero').click();
  await page.waitForTimeout(100);
  js = await jointState();
  d = await display();
  check('Zero button zeroes every joint', js.every((j) => Math.abs(j.value) < 1e-9), JSON.stringify(js.map((j) => j.value)));
  check('Zero pose highlighted and sliders synced', d.zero === 'true' && d.home === 'false' && Object.values(d.sliderValues).every((v) => Number(v) === 0), JSON.stringify(d.sliderValues));
  await page.locator('#btn-home').click();
  await page.waitForTimeout(100);

  /* ----------------------------------------------------------- D. animation */
  await page.locator('#btn-animate').click();
  await page.waitForTimeout(700);
  const animA = await jointState();
  check('animate button starts playing', (await page.evaluate(() => window.__ARTICULATE__.app.playing)) === true);
  check('play label becomes 暂停动画', (await page.locator('#play-label').innerText()) === '暂停动画');
  check('animation drives joints away from home', Math.abs(deg(animA[0].value) - 0) > 0.5 || Math.abs(deg(animA[2].value) - 0) > 0.5, JSON.stringify(animA.slice(0, 7).map((j) => +deg(j.value).toFixed(1))));
  await page.waitForTimeout(350);
  const animB = await jointState();
  check('animation continues over time', animA.some((j, i) => Math.abs(j.value - animB[i].value) > 1e-4));
  await page.locator('#btn-animate').click();
  await page.waitForTimeout(120);
  const pausedA = await jointState();
  await page.waitForTimeout(300);
  const pausedB = await jointState();
  check('second click pauses', (await page.evaluate(() => window.__ARTICULATE__.app.playing)) === false && (await page.locator('#play-label').innerText()) === '演示动画');
  check('paused joints stay still', pausedA.every((j, i) => Math.abs(j.value - pausedB[i].value) < 1e-9));
  await page.locator('#btn-home').click();
  await page.waitForTimeout(100);

  /* --------------------------------------------------------- E. ignore limits */
  await page.locator('#ignore-limits').click();
  await page.waitForTimeout(80);
  const j2range = await page.locator('.joint-row[data-joint="joint2"] .joint-slider').evaluate((el) => [el.min, el.max, el.step]);
  check('ignore-limits widens joint2 slider to +-360', j2range[0] === '-360' && j2range[1] === '360', JSON.stringify(j2range));
  await page.locator('.joint-row[data-joint="joint2"] .joint-slider').evaluate((el, v) => {
    el.value = String(v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }, 300);
  await page.waitForTimeout(80);
  js = await jointState();
  check('joint2 reaches 300deg beyond original limit', near(deg(js[1].value), 300, 0.3), String(deg(js[1].value)));
  await page.locator('#ignore-limits').click();
  await page.waitForTimeout(120);
  js = await jointState();
  d = await display();
  const j2rangeOff = await page.locator('.joint-row[data-joint="joint2"] .joint-slider').evaluate((el) => [el.min, el.max]);
  check('turning limits back on clamps joint2 to 120deg', near(deg(js[1].value), 120, 0.05) && j2rangeOff[0] === '-118' && j2rangeOff[1] === '120', JSON.stringify([deg(js[1].value), j2rangeOff]));
  check('joint2 readout follows clamp', d.outputs.joint2 === '120.0°', d.outputs.joint2);
  await page.locator('#btn-home').click();
  await page.waitForTimeout(100);

  /* -------------------------------------------------------------- F. overlays */
  await page.locator('[data-overlay="collision"]').click();
  await page.waitForTimeout(250);
  let ov = await page.evaluate(() => {
    const m = window.__ARTICULATE__.getModel();
    return {
      aria: document.querySelector('[data-overlay="collision"]').getAttribute('aria-pressed'),
      flag: m.collisionVisible,
      visible: m._collisionMeshes.filter((x) => x.visible).length,
      total: m._collisionMeshes.length,
    };
  });
  check('collision overlay shows collision meshes', ov.aria === 'true' && ov.flag === true && ov.visible === ov.total && ov.total > 0, JSON.stringify(ov));
  await page.screenshot({ path: scratch('shot-collision.png') });

  await page.locator('[data-overlay="wireframe"]').click();
  await page.waitForTimeout(250);
  ov = await page.evaluate(() => {
    const m = window.__ARTICULATE__.getModel();
    return {
      aria: document.querySelector('[data-overlay="wireframe"]').getAttribute('aria-pressed'),
      flag: m.wireframe,
      materials: [...new Set(m._visualMeshes.map((x) => x.material.wireframe))],
      wireColor: '#' + m._visualMeshes[0].material.color.getHexString(),
      collisionVisible: m.collisionVisible,
    };
  });
  check('wireframe toggles visual materials', ov.aria === 'true' && ov.flag === true && ov.materials.length === 1 && ov.materials[0] === true && ov.collisionVisible === true, JSON.stringify(ov));
  await page.screenshot({ path: scratch('shot-wire.png') });
  await page.locator('[data-overlay="wireframe"]').click();
  await page.locator('[data-overlay="collision"]').click();
  await page.waitForTimeout(200);
  ov = await page.evaluate(() => {
    const m = window.__ARTICULATE__.getModel();
    return {
      w: m.wireframe, c: m.collisionVisible,
      wm: [...new Set(m._visualMeshes.map((x) => x.material.wireframe))],
      cvis: m._collisionMeshes.filter((x) => x.visible).length,
      wAr: document.querySelector('[data-overlay="wireframe"]').getAttribute('aria-pressed'),
      cAr: document.querySelector('[data-overlay="collision"]').getAttribute('aria-pressed'),
    };
  });
  check('toggling overlays off restores solid look', ov.w === false && ov.c === false && ov.wm.length === 1 && ov.wm[0] === false && ov.cvis === 0 && ov.wAr === 'false' && ov.cAr === 'false', JSON.stringify(ov));

  await page.locator('[data-overlay="axes"]').click();
  await page.locator('[data-overlay="grid"]').click();
  await page.waitForTimeout(150);
  ov = await page.evaluate(() => ({
    axes: window.__ARTICULATE__.stage.axes.visible,
    grid: window.__ARTICULATE__.stage.grid.visible,
    aAr: document.querySelector('[data-overlay="axes"]').getAttribute('aria-pressed'),
    gAr: document.querySelector('[data-overlay="grid"]').getAttribute('aria-pressed'),
  }));
  check('axes shown / grid hidden by overlay rail', ov.axes === true && ov.grid === false && ov.aAr === 'true' && ov.gAr === 'false', JSON.stringify(ov));
  await page.locator('[data-overlay="axes"]').click();
  await page.locator('[data-overlay="grid"]').click();
  await page.waitForTimeout(150);

  /* ----------------------------------------------------------------- G. views */
  const viewDir = () =>
    page.evaluate(() => {
      const s = window.__ARTICULATE__.stage;
      const dir = s.camera.position.clone().sub(s.controls.target).normalize().toArray();
      return { current: s.currentView, dir, active: [...document.querySelectorAll('[data-view].is-active')].map((b) => b.dataset.view) };
    });
  const dot = (a, b) => { const na = Math.hypot(...a), nb = Math.hypot(...b); return a.reduce((s, v, i) => s + v * b[i], 0) / (na * nb); };
  await page.locator('[data-view="front"]').click();
  await page.waitForTimeout(900);
  let v = await viewDir();
  check('front view sets camera direction', v.current === 'front' && dot(v.dir, [0, -1, 0.1]) > 0.998 && v.active.join(',') === 'front', JSON.stringify(v));
  await page.locator('[data-view="top"]').click();
  await page.waitForTimeout(900);
  v = await viewDir();
  check('top view sets camera direction', v.current === 'top' && dot(v.dir, [0, -0.03, 1]) > 0.998 && v.active.join(',') === 'top', JSON.stringify(v));
  await page.screenshot({ path: scratch('shot-top.png') });
  await page.locator('[data-view="iso"]').click();
  await page.waitForTimeout(900);
  v = await viewDir();
  check('iso view sets camera direction', v.current === 'iso' && dot(v.dir, [1.15, -1.72, 0.82]) > 0.998 && v.active.join(',') === 'iso', JSON.stringify(v));
  await page.locator('#fit-btn').click();
  await page.waitForTimeout(900);
  const framed = await page.evaluate(() => {
    const s = window.__ARTICULATE__.stage;
    const m = window.__ARTICULATE__.getModel();
    const b = m.computeBounds();
    return { center: [b.min.x + b.max.x, b.min.y + b.max.y, b.min.z + b.max.z].map((x) => x / 2), target: s.controls.target.toArray(), current: s.currentView };
  });
  check('fit button re-centers on model', near(framed.center[0], framed.target[0], 0.02) && near(framed.center[1], framed.target[1], 0.02) && near(framed.center[2], framed.target[2], 0.02), JSON.stringify(framed));

  /* ------------------------------------------------------------------ H. tree */
  await page.locator('.tab[data-tab="tree"]').click();
  await page.waitForTimeout(150);
  const treeInfo = await page.evaluate(() => ({
    jointsHidden: document.getElementById('tab-joints').hidden,
    treeHidden: document.getElementById('tab-tree').hidden,
    rows: document.querySelectorAll('.tree-row').length,
    selected: document.querySelector('.tab[data-tab="tree"]').getAttribute('aria-selected'),
    count: document.getElementById('tab-count-tree').textContent,
    firstRows: [...document.querySelectorAll('.tree-row')].slice(0, 4).map((r) => r.dataset.body),
  }));
  check('tree tab shows 15 body rows', treeInfo.jointsHidden === true && treeInfo.treeHidden === false && treeInfo.rows === 15 && treeInfo.selected === 'true', JSON.stringify(treeInfo));

  await page.locator('.tree-row[data-body="link7"]').click();
  await page.waitForTimeout(950);
  const focus7 = await page.evaluate(() => {
    const s = window.__ARTICULATE__.stage;
    const m = window.__ARTICULATE__.getModel();
    const c = m.computeBodyBounds('link7').getCenter(m.position.clone());
    return {
      target: s.controls.target.toArray(), center: c.toArray(),
      activeRow: document.querySelector('.tree-row.is-active')?.dataset.body || null,
      activeView: [...document.querySelectorAll('[data-view].is-active')].length,
      stageView: s.currentView,
    };
  });
  check('tree click focuses body and highlights row', focus7.activeRow === 'link7' && focus7.activeView === 0 && near(focus7.center[0], focus7.target[0], 0.015) && near(focus7.center[2], focus7.target[2], 0.015), JSON.stringify(focus7));
  await page.screenshot({ path: scratch('shot-tree-link7.png') });
  await page.locator('#tree-show-all').click();
  await page.waitForTimeout(950);
  const showAll = await page.evaluate(() => ({
    activeRow: document.querySelector('.tree-row.is-active')?.dataset.body || null,
    target: window.__ARTICULATE__.stage.controls.target.toArray(),
  }));
  check('show-all clears focus', showAll.activeRow === null, JSON.stringify(showAll));

  /* ----------------------------------------------------- I. local single XML */
  const before = await page.evaluate(() => { window.__oldModel = window.__ARTICULATE__.getModel(); return true; });
  void before;
  await page.setInputFiles('#file-input', fixture('test-bot-a.xml'));
  await page.waitForFunction(
    () => {
      const m = window.__ARTICULATE__.getModel();
      return m && m !== window.__oldModel && m.modelName === 'Test Bot A' && document.getElementById('app').dataset.ready === 'true';
    },
    null,
    { timeout: 30000 },
  );
  await page.waitForTimeout(900);
  const localA = await page.evaluate(() => {
    const a = window.__ARTICULATE__;
    const m = a.getModel();
    return {
      title: document.title,
      modelName: m.modelName,
      rows: document.querySelectorAll('.joint-row').length,
      stats: m.stats,
      joints: m.joints.map((j) => ({ name: j.name, type: j.type, range: j.range, limited: j.limited, value: j.value })),
      badge: document.getElementById('model-badge').textContent,
      sourceHidden: document.getElementById('source-link').hidden,
      presetPressed: document.getElementById('preset-xarm7').getAttribute('aria-pressed'),
      subtitle: document.getElementById('model-sub').textContent,
      fileName: document.getElementById('file-name').textContent,
      zero: document.getElementById('btn-zero').getAttribute('aria-pressed'),
      home: document.getElementById('btn-home').getAttribute('aria-pressed'),
      homeDisabled: document.getElementById('btn-home').disabled,
      animDisabled: document.getElementById('btn-animate').disabled,
      diagHidden: document.getElementById('diag').hidden,
      diagCount: document.getElementById('diag-count').textContent,
      diagText: document.getElementById('diag').innerText.replace(/\s+/g, ' ').slice(0, 300),
      bounds: (() => { const b = m.computeBounds(); return [b.min.toArray(), b.max.toArray()]; })(),
      activeTab: document.querySelector('.tab[aria-selected="true"]')?.dataset.tab,
      sliderJoint2: (() => { const el = document.querySelector('.joint-row[data-joint="yaw"] .joint-slider'); return el ? [el.min, el.max, el.value] : null; })(),
    };
  });
  check('local XML imports with model name and LOCAL badge', localA.modelName === 'Test Bot A' && localA.badge === 'LOCAL' && localA.title.includes('Test Bot A') && localA.sourceHidden === true && localA.presetPressed === 'false', JSON.stringify({ name: localA.modelName, badge: localA.badge, title: localA.title, hidden: localA.sourceHidden }));
  check('local fixture stats: 4 bodies / 4 joints / 4 geoms', localA.stats.bodies === 4 && localA.rows === 4 && localA.stats.joints === 4 && localA.stats.geoms === 4, JSON.stringify(localA.stats));
  check('local model starts at zero pose (no auto home)', localA.zero === 'true' && localA.home === 'false' && localA.joints.every((j) => Math.abs(j.value) < 1e-9), JSON.stringify(localA.joints));
  check('local fixture parsed degree angles & slide joint', JSON.stringify(localA.joints.map((j) => [j.name, j.type])) === JSON.stringify([['yaw', 'hinge'], ['lift', 'slide'], ['pitch', 'hinge'], ['flash', 'hinge']]) && near(localA.joints[0].range[1], Math.PI / 2, 1e-6) && near(localA.joints[1].range[1], 0.2, 1e-6) && near(localA.joints[1].value, 0, 1e-9), JSON.stringify(localA.joints.map((j) => ({ n: j.name, r: j.range, v: j.value }))));
  check('local fixture has clean diagnostics & sane bounds', localA.diagHidden === true && localA.diagCount === '0' && localA.bounds[1][2] > 0.25 && localA.bounds[1][2] < 1 && localA.animDisabled === false && localA.homeDisabled === false, JSON.stringify({ diag: localA.diagCount, bounds: localA.bounds, diagText: localA.diagText }));
  check('slider ranges reflect degree conversion (yaw -90..90)', localA.sliderJoint2 && localA.sliderJoint2[0] === '-90' && localA.sliderJoint2[1] === '90', JSON.stringify(localA.sliderJoint2));

  await page.locator('#btn-home').click();
  await page.waitForTimeout(200);
  const homeA = await jointState();
  check('local fixture home keyframe: 20deg, 0.06m, 30deg, 0deg', near(deg(homeA[0].value), 20, 0.05) && near(homeA[1].value, 0.06, 1e-5) && near(deg(homeA[2].value), 30, 0.05) && near(deg(homeA[3].value), 0, 0.05), JSON.stringify(homeA.map((j) => ({ n: j.name, v: j.value, d: +j.deg.toFixed(2) }))));
  await page.screenshot({ path: scratch('shot-local-testbot.png') });

  /* --------------------------------------------------- J. multi-XML dialog */
  await page.evaluate(() => { window.__oldModel = window.__ARTICULATE__.getModel(); });
  await page.setInputFiles('#file-input', [fixture('test-bot-a.xml'), fixture('test-bot-b.xml')]);
  await page.waitForSelector('#main-dialog[open]', { timeout: 6000 });
  const dlg = await page.evaluate(() => ({
    open: document.getElementById('main-dialog').open,
    sub: document.getElementById('main-dialog-sub').textContent,
    items: [...document.querySelectorAll('#main-dialog .dialog-item')].map((b) => b.innerText.replace(/\s+/g, ' ').trim()),
    stillOld: window.__ARTICULATE__.getModel() === window.__oldModel,
  }));
  check('multi-XML import opens main-file dialog', dlg.open && dlg.items.length === 2 && dlg.items[0].startsWith('test-bot-a.xml') && dlg.stillOld, JSON.stringify(dlg));
  await page.locator('#main-dialog .dialog-item').first().click();
  await page.waitForFunction(
    () => {
      const m = window.__ARTICULATE__.getModel();
      return m && m !== window.__oldModel && document.getElementById('app').dataset.ready === 'true' && !document.getElementById('main-dialog').open;
    },
    null,
    { timeout: 30000 },
  );
  await page.waitForTimeout(350);
  const picked = await page.evaluate(() => ({ name: window.__ARTICULATE__.getModel().modelName, toasts: document.getElementById('toasts').innerText.replace(/\s+/g, ' ').trim() }));
  check('choosing dialog item loads that XML', picked.name === 'Test Bot A' && /已载入/.test(picked.toasts), JSON.stringify(picked));

  await page.evaluate(() => { window.__oldModel = window.__ARTICULATE__.getModel(); });
  await page.setInputFiles('#file-input', [fixture('test-bot-a.xml'), fixture('test-bot-b.xml')]);
  await page.waitForSelector('#main-dialog[open]', { timeout: 6000 });
  await page.locator('#main-dialog-cancel').click();
  await page.waitForFunction(() => !document.getElementById('main-dialog').open);
  await page.waitForTimeout(300);
  const cancelled = await page.evaluate(() => ({ stillOld: window.__ARTICULATE__.getModel() === window.__oldModel, name: window.__ARTICULATE__.getModel().modelName }));
  check('cancelling main dialog keeps current model', cancelled.stillOld && cancelled.name === 'Test Bot A', JSON.stringify(cancelled));

  /* ------------------------------------------------------------- K. zip error */
  await page.setInputFiles('#file-input', [{ name: 'robot-bundle.zip', mimeType: 'application/zip', buffer: Buffer.from('PK\u0003\u0004placeholder', 'latin1') }]);
  await page.waitForTimeout(400);
  const zipToast = await page.evaluate(() => document.getElementById('toasts').innerText.replace(/\s+/g, ' ').trim());
  check('zip upload gives helpful error toast', /zip/i.test(zipToast) && /解压/.test(zipToast), zipToast.slice(0, 240));

  /* ------------------------------------------------ L. local folder of meshes */
  await page.evaluate(() => { window.__oldModel = window.__ARTICULATE__.getModel(); });
  const assetsDir = path.join(ROOT, 'public', 'models', 'xarm7', 'assets');
  const stls = fs.readdirSync(assetsDir).filter((f) => f.endsWith('.stl')).map((f) => path.join(assetsDir, f));
  await page.setInputFiles('#file-input', [path.join(ROOT, 'public', 'models', 'xarm7', 'xarm7.xml'), ...stls]);
  await page.waitForFunction(
    () => {
      const m = window.__ARTICULATE__.getModel();
      return m && m !== window.__oldModel && m.modelName === 'xarm7' && document.getElementById('app').dataset.ready === 'true';
    },
    null,
    { timeout: 60000 },
  );
  await page.waitForTimeout(1000);
  const localX = await page.evaluate(() => {
    const a = window.__ARTICULATE__;
    const m = a.getModel();
    return {
      title: document.title,
      stats: m.stats,
      badge: document.getElementById('model-badge').textContent,
      sourceHidden: document.getElementById('source-link').hidden,
      subtitle: document.getElementById('model-sub').textContent,
      fileName: document.getElementById('file-name').textContent,
      rows: document.querySelectorAll('.joint-row').length,
      zero: document.getElementById('btn-zero').getAttribute('aria-pressed'),
      home: document.getElementById('btn-home').getAttribute('aria-pressed'),
      diagHidden: document.getElementById('diag').hidden,
      diagCount: document.getElementById('diag-count').textContent,
      diagText: document.getElementById('diag').innerText.replace(/\s+/g, ' ').slice(0, 500),
      meshCount: m._visualMeshes.length,
      groups: [...document.querySelectorAll('.group-title')].map((e) => e.textContent.replace(/\s+/g, ' ').trim()),
      toasts: document.getElementById('toasts').innerText.replace(/\s+/g, ' ').trim(),
    };
  });
  check('local xArm7 + 16 STLs loads without diagnostics', localX.stats.triangles === 86319 && localX.stats.loadedMeshes === 15 && localX.stats.brokenMeshes === 0 && localX.rows === 13 && localX.meshCount === 15 && localX.diagHidden === true, JSON.stringify({ stats: localX.stats, rows: localX.rows, meshCount: localX.meshCount, diag: localX.diagCount, diagHidden: localX.diagHidden, diagText: localX.diagText.slice(0, 300) }));
  check('local xarm7 UI switches to LOCAL', localX.badge === 'LOCAL' && localX.title.includes('xarm7') && localX.sourceHidden === true && localX.rows === 13 && localX.groups[1].includes('夹爪'), JSON.stringify({ badge: localX.badge, title: localX.title, subtitle: localX.subtitle, groups: localX.groups, toasts: localX.toasts.slice(0, 200) }));
  await page.screenshot({ path: scratch('shot-local-xarm7-zero.png') });
  await page.locator('#btn-home').click();
  await page.waitForTimeout(300);
  const localHome = await jointState();
  check('local xArm7 home keyframe restores reference pose', near(deg(localHome[1].value), -14.15, 0.05) && near(deg(localHome[3].value), 52.08, 0.05), JSON.stringify(localHome.slice(0, 7).map((j) => +deg(j.value).toFixed(2))));
  await page.locator('.tab[data-tab="joints"]').click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: scratch('shot-local-xarm7-home.png') });

  /* ------------------------------------------- M. collapsible side panels */
  const panelRect = () =>
    page.evaluate(() => {
      const r = document.getElementById('gl').getBoundingClientRect();
      return { w: r.width, h: r.height };
    });
  const readPanels = () =>
    page.evaluate(() => {
      const ws = document.querySelector('.workspace');
      const pr = document.getElementById('panel-right');
      const pl = document.getElementById('panel-left');
      return {
        wsClass: ws.className,
        rightInert: pr.inert === true,
        rightAria: pr.getAttribute('aria-hidden'),
        rightReopenHidden: document.getElementById('right-reopen').hidden,
        leftInert: pl.inert === true,
        leftReopenHidden: document.getElementById('left-reopen').hidden,
        rightCollapseAria: document.getElementById('right-collapse').getAttribute('aria-expanded'),
      };
    });
  const widthBefore = (await panelRect()).w;
  await page.locator('#right-collapse').click();
  await page.waitForTimeout(650);
  const rightCollapsed = await readPanels();
  const widthAfterRight = (await panelRect()).w;
  check(
    'right inspect panel collapses and frees stage width',
    /is-right-collapsed/.test(rightCollapsed.wsClass) && rightCollapsed.rightInert && rightCollapsed.rightAria === 'true' && rightCollapsed.rightReopenHidden === false && widthAfterRight > widthBefore + 100,
    JSON.stringify({ rightCollapsed, widthBefore, widthAfterRight }),
  );
  await page.screenshot({ path: scratch('shot-panel-right-collapsed.png') });
  await page.locator('#right-reopen').click();
  await page.waitForTimeout(650);
  const rightRestored = await readPanels();
  check(
    'right inspect panel reopens from its handle',
    !/is-right-collapsed/.test(rightRestored.wsClass) && !rightRestored.rightInert && rightRestored.rightReopenHidden === true && rightRestored.rightCollapseAria === 'true' && near((await panelRect()).w, widthBefore, 1),
    JSON.stringify({ rightRestored, width: (await panelRect()).w, widthBefore }),
  );
  await page.locator('#left-collapse').click();
  await page.waitForTimeout(650);
  const leftCollapsed = await readPanels();
  const widthAfterLeft = (await panelRect()).w;
  check(
    'left model panel collapses and frees stage width',
    /is-left-collapsed/.test(leftCollapsed.wsClass) && leftCollapsed.leftInert && leftCollapsed.leftReopenHidden === false && widthAfterLeft > widthBefore + 100,
    JSON.stringify({ leftCollapsed, widthBefore, widthAfterLeft }),
  );
  await page.screenshot({ path: scratch('shot-panel-left-collapsed.png') });
  await page.locator('#left-reopen').click();
  await page.waitForTimeout(650);
  const leftRestored = await readPanels();
  check(
    'left model panel reopens from its handle',
    !/is-left-collapsed/.test(leftRestored.wsClass) && !leftRestored.leftInert && leftRestored.leftReopenHidden === true,
    JSON.stringify({ leftRestored, width: (await panelRect()).w, widthBefore }),
  );

  /* ------------------------------------------------- N. ground guard */
  await page.locator('#btn-home').click();
  await page.waitForTimeout(400);
  const guardBefore = await page.evaluate(() => {
    const a = window.__ARTICULATE__;
    const app = a.app;
    return { floor: app.floorZ, lowest: a.getModel().getLowestZ(), aria: document.getElementById('ground-guard').getAttribute('aria-checked'), on: app.groundGuard };
  });
  check('ground guard is on by default and level with the home pose', guardBefore.on === true && guardBefore.aria === 'true' && guardBefore.floor >= guardBefore.lowest - 5e-4 && guardBefore.floor <= guardBefore.lowest + 5e-4, JSON.stringify(guardBefore));

  await page.locator('#btn-animate').click();
  let animLowest = Infinity;
  for (let i = 0; i < 26; i++) {
    await page.waitForTimeout(100);
    const low = await page.evaluate(() => window.__ARTICULATE__.getModel().getLowestZ());
    if (low < animLowest) animLowest = low;
  }
  const animState = await page.evaluate(() => ({ playing: window.__ARTICULATE__.app.playing, floor: window.__ARTICULATE__.app.floorZ }));
  await page.locator('#btn-animate').click();
  await page.waitForTimeout(200);
  check(
    'demo animation never pushes the meshes below the floor',
    animState.playing === true && animLowest >= animState.floor - 5e-4,
    JSON.stringify({ animLowest, animState }),
  );
  await page.locator('#btn-home').click();
  await page.waitForTimeout(400);

  // Find a real limit end-point where a joint would sink below the floor.
  const badPose = await page.evaluate(() => {
    const a = window.__ARTICULATE__;
    const app = a.app;
    const m = a.getModel();
    const original = m.getPose();
    const floor = app.floorZ;
    let best = null;
    const candidates = (j) => {
      if (j.limited && Array.isArray(j.range) && j.range.length === 2) return [j.range[0], j.range[1]];
      return j.type === 'hinge' ? [j.value + 1.4, j.value - 1.4, j.value + 2.4, j.value - 2.4] : [j.value + 0.15, j.value - 0.15];
    };
    for (const j of m.joints) {
      if (j.type !== 'hinge' && j.type !== 'slide') continue;
      const row = [...document.querySelectorAll('.joint-row')].find((r) => r.dataset.joint === j.name);
      const slider = row?.querySelector('.joint-slider');
      if (!slider) continue;
      const sliderMin = Number(slider.min);
      const sliderMax = Number(slider.max);
      const home = j.value;
      for (const v of candidates(j)) {
        // The UI slider always delivers values snapped to its own bounds and precision.
        const sv = Math.min(sliderMax, Math.max(sliderMin, j.type === 'hinge' ? (v * 180) / Math.PI : v));
        const actual = j.type === 'hinge' ? (sv * Math.PI) / 180 : sv;
        if (Math.abs(actual - home) < 1e-6) continue;
        j.setValue(actual);
        const low = m.getLowestZ();
        if (low < floor - 0.004 && (!best || low < best.lowest)) {
          best = {
            name: j.name,
            type: j.type,
            original: home,
            target: actual,
            lowest: low,
            floor,
            sliderValue: String(sv),
          };
        }
      }
      j.setValue(home);
    }
    m.setPose(original);
    return best;
  });
  check('found a joint position that would sink the gripper below the floor', Boolean(badPose), JSON.stringify(badPose));

  const driveSlider = (name, value) =>
    page.evaluate(
      ({ name, value }) => {
        const row = [...document.querySelectorAll('.joint-row')].find((r) => r.dataset.joint === name);
        const slider = row.querySelector('.joint-slider');
        const inRange = Number(slider.min) <= Number(value) && Number(value) <= Number(slider.max);
        slider.value = String(value);
        slider.dispatchEvent(new Event('input', { bubbles: true }));
        return { inRange, sliderMin: slider.min, sliderMax: slider.max };
      },
      { name, value },
    );
  const badJointState = (name) =>
    page.evaluate((name) => {
      const a = window.__ARTICULATE__;
      const app = a.app;
      const m = a.getModel();
      const j = m.getJoint(name);
      const row = [...document.querySelectorAll('.joint-row')].find((r) => r.dataset.joint === name);
      return {
        value: j.value,
        lowest: m.getLowestZ(),
        floor: app.floorZ,
        sliderValue: row.querySelector('.joint-slider').value,
        output: row.querySelector('.joint-value').textContent,
        toast: document.getElementById('toasts').innerText.replace(/\s+/g, ' ').trim(),
        guard: app.groundGuard,
      };
    }, name);
  if (badPose) {
    const driven = await driveSlider(badPose.name, badPose.sliderValue);
    await page.waitForTimeout(220);
    const blocked = await badJointState(badPose.name);
    check(
      'slider movement that would push into the floor is refused',
      driven.inRange && near(blocked.value, badPose.original, 1e-6) && blocked.lowest >= blocked.floor - 5e-4 && /已阻止穿模|地面防穿模/.test(blocked.toast),
      JSON.stringify({ driven, blocked }),
    );
    check('blocked slider snaps back to the current joint value', near(Number(blocked.sliderValue), badPose.type === 'hinge' ? (badPose.original * 180) / Math.PI : badPose.original, 0.05), JSON.stringify({ sliderValue: blocked.sliderValue, original: badPose.original }));
    await page.screenshot({ path: scratch('shot-ground-blocked.png') });

    await page.locator('#ground-guard').click();
    await page.waitForTimeout(200);
    const off = await page.evaluate(() => ({ on: window.__ARTICULATE__.app.groundGuard, aria: document.getElementById('ground-guard').getAttribute('aria-checked') }));
    await driveSlider(badPose.name, badPose.sliderValue);
    await page.waitForTimeout(220);
    const sinking = await badJointState(badPose.name);
    check(
      'turning the guard off allows that same slider movement',
      off.on === false && off.aria === 'false' && near(sinking.value, badPose.target, 0.005) && sinking.lowest < sinking.floor - 0.004,
      JSON.stringify({ off, sinkingValue: sinking.value, target: badPose.target, lowest: sinking.lowest, floor: sinking.floor }),
    );
    await page.locator('#ground-guard').click();
    await page.waitForTimeout(350);
    const recovered = await badJointState(badPose.name);
    check(
      'turning the guard back on restores the last safe pose',
      recovered.guard === true && recovered.lowest >= recovered.floor - 5e-4 && near(recovered.value, badPose.original, 1e-4) && /已恢复到最近的安全姿态/.test(recovered.toast),
      JSON.stringify(recovered),
    );
  }

  await page.locator('#btn-zero').click();
  await page.waitForTimeout(350);
  const zeroReground = await page.evaluate(() => {
    const a = window.__ARTICULATE__;
    const app = a.app;
    const m = a.getModel();
    return {
      zeroed: m.joints.every((j) => j.type !== 'hinge' && j.type !== 'slide' ? true : Math.abs(j.value) < 1e-9),
      floor: app.floorZ,
      groundZ: a.stage.groundZ,
      lowest: m.getLowestZ(),
      gridZ: a.stage.grid.position.z,
      zeroPressed: document.getElementById('btn-zero').getAttribute('aria-pressed'),
    };
  });
  check(
    'zero pose is allowed and regrounds the grid on the fingers',
    zeroReground.zeroed && zeroReground.zeroPressed === 'true' && near(zeroReground.groundZ, zeroReground.floor, 1e-9) && near(zeroReground.floor, zeroReground.lowest, 5e-4) && near(zeroReground.gridZ, zeroReground.floor + 0.0012, 1e-3) && zeroReground.floor < 0.1,
    JSON.stringify(zeroReground),
  );
  await page.locator('#btn-home').click();
  await page.waitForTimeout(350);
  const homeReground = await page.evaluate(() => {
    const a = window.__ARTICULATE__;
    const app = a.app;
    return { floor: app.floorZ, lowest: a.getModel().getLowestZ(), groundZ: a.stage.groundZ };
  });
  check(
    'home pose regrounds the grid again on the base',
    near(homeReground.floor, homeReground.lowest, 5e-4) && homeReground.floor > 0.115 && near(homeReground.groundZ, homeReground.floor, 1e-9),
    JSON.stringify(homeReground),
  );

  /* --------------------------------------------- O. viewport joint drag */
  const point = await page.evaluate(() => {
    const a = window.__ARTICULATE__;
    const m = a.getModel();
    const manip = a.manipulator;
    const cam = a.stage.camera;
    const canvas = a.stage.renderer.domElement;
    const rect = canvas.getBoundingClientRect();
    m.updateMatrixWorld(true);
    const probe = (x, y) => {
      if (document.elementFromPoint(x, y) !== canvas) return null;
      const hit = manip._pick(x, y);
      if (!hit) return null;
      const joint = manip._jointForMesh(hit.object);
      if (!joint) return null;
      return { x: Math.round(x), y: Math.round(y), joint: joint.name, mesh: hit.object.name };
    };
    const preferred = ['joint2', 'joint4', 'joint5', 'joint6', 'joint1', 'joint7', 'joint3'];
    for (const name of preferred) {
      for (const mesh of m._visualMeshes) {
        const g = mesh.geometry;
        if (!g.boundingSphere) g.computeBoundingSphere();
        const p = g.boundingSphere.center.clone().applyMatrix4(mesh.matrixWorld);
        p.project(cam);
        if (p.z < -1 || p.z > 1) continue;
        const x = rect.left + ((p.x + 1) / 2) * rect.width;
        const y = rect.top + ((1 - p.y) / 2) * rect.height;
        const hit = probe(x, y);
        if (hit && hit.joint === name) return hit;
      }
    }
    for (let gy = 0.14; gy < 0.88; gy += 0.05) {
      for (let gx = 0.2; gx < 0.8; gx += 0.04) {
        const x = rect.left + gx * rect.width;
        const y = rect.top + gy * rect.height;
        const hit = probe(x, y);
        if (hit && hit.joint !== 'joint1') return hit;
      }
    }
    return null;
  });
  check('found a visible gripper/arm mesh for viewport dragging', Boolean(point), JSON.stringify(point));
  if (point) {
    await page.locator('#joint-drag-btn').click();
    await page.waitForTimeout(150);
    await page.mouse.move(point.x, point.y);
    await page.waitForTimeout(250);
    const hoverState = await page.evaluate(() => {
      const a = window.__ARTICULATE__;
      return { enabled: a.manipulator.enabled, hovered: a.manipulator.hovered?.name ?? null, pressed: document.getElementById('joint-drag-btn').getAttribute('aria-pressed'), cursor: a.stage.renderer.domElement.style.cursor };
    });
    check(
      'turning on joint drag lets a hovered link show the grab cursor',
      hoverState.enabled === true && hoverState.pressed === 'true' && hoverState.hovered === point.joint && hoverState.cursor === 'grab',
      JSON.stringify({ hoverState, point }),
    );
    await page.screenshot({ path: scratch('shot-viewport-drag-hover.png') });
    let moved = false;
    let dragDetail = null;
    for (const dir of [1, -1]) {
      await page.mouse.move(point.x, point.y);
      await page.waitForTimeout(180);
      const before = await page.evaluate((name) => {
        const a = window.__ARTICULATE__;
        const app = a.app;
        return { value: a.manipulator.hovered?.value ?? null, cam: a.stage.camera.position.toArray(), target: a.stage.controls.target.toArray(), floor: app.floorZ, lowest: a.getModel().getLowestZ() };
      }, point.joint);
      await page.mouse.down();
      await page.mouse.move(point.x + dir * 46, point.y + dir * 9, { steps: 8 });
      await page.waitForTimeout(120);
      const during = await page.evaluate(() => {
        const a = window.__ARTICULATE__;
        return { dragging: Boolean(a.manipulator._drag), name: a.manipulator._drag?.joint?.name ?? null };
      });
      await page.mouse.up();
      await page.waitForTimeout(200);
      const after = await page.evaluate((name) => {
        const a = window.__ARTICULATE__;
        const app = a.app;
        return { value: a.getModel().getJoint(name).value, cam: a.stage.camera.position.toArray(), target: a.stage.controls.target.toArray(), controls: a.stage.controls.enabled, dragging: Boolean(a.manipulator._drag), lowest: a.getModel().getLowestZ(), floor: app.floorZ };
      }, point.joint);
      dragDetail = { dir, before, during, after };
      if (during.dragging && Math.abs(after.value - before.value) > 1e-3) {
        moved = true;
        check(
          'dragging a link in the viewport rotates its joint without moving the camera',
          during.name === point.joint && after.controls === true && after.dragging === false && near(after.value, before.value, 0) === false && after.lowest >= after.floor - 5e-4 &&
            after.cam.every((v, i) => Math.abs(v - before.cam[i]) < 1e-5) && after.target.every((v, i) => Math.abs(v - before.target[i]) < 1e-5),
          JSON.stringify({ point, before, during, after, deltaRad: after.value - before.value }),
        );
        break;
      }
    }
    check('viewport drag changes the selected joint value', moved, JSON.stringify({ point, dragDetail }));
    await page.locator('#joint-drag-btn').click();
    await page.waitForTimeout(200);
    const offState = await page.evaluate(() => {
      const a = window.__ARTICULATE__;
      return { enabled: a.manipulator.enabled, pressed: document.getElementById('joint-drag-btn').getAttribute('aria-pressed') };
    });
    check('joint drag mode turns off again', offState.enabled === false && offState.pressed === 'false', JSON.stringify(offState));
  }

  /* ------------------------------- P. self-collision, safe demo, selection */
  await page.locator('#btn-home').click();
  await page.waitForTimeout(500);
  const userPose = [22.2, -32.9, -39.7, 56.4, 107.1, 170.6, 98.5];
  const collisionStep = await page.evaluate((deg) => {
    const a = window.__ARTICULATE__;
    const app = a.app;
    const m = a.getModel();
    const results = [];
    for (let i = 0; i < 7; i++) {
      const j = m.getJoint('joint' + (i + 1));
      const ok = app._setJointChecked(j, (deg[i] * Math.PI) / 180);
      results.push({ name: j.name, ok, deg: +((j.value * 180) / Math.PI).toFixed(2) });
    }
    return {
      results,
      hits: a.collision.scan(),
      poseHits: app._poseHits.slice(),
      floor: app.floorZ,
      lowest: m.getLowestZ(),
      toasts: document.getElementById('toasts').innerText.replace(/\s+/g, ' '),
    };
  }, userPose);
  check(
    'self-collision guard stops the screenshot pose right before two links penetrate',
    collisionStep.results.slice(0, 6).every((r) => r.ok) && collisionStep.results[6].ok === false &&
      collisionStep.hits.length === 0 && collisionStep.poseHits.length === 0 &&
      collisionStep.toasts.includes('连杆之间即将相互穿透') &&
      near(collisionStep.results[0].deg, 22.2, 0.05) && near(collisionStep.results[6].deg, 0, 0.05) &&
      collisionStep.lowest >= collisionStep.floor - 5e-4,
    JSON.stringify(collisionStep),
  );
  const directHits = await page.evaluate((deg) => {
    const a = window.__ARTICULATE__;
    const app = a.app;
    const m = a.getModel();
    app._setGroundGuard(false);
    deg.forEach((d, i) => m.getJoint('joint' + (i + 1)).setValue((d * Math.PI) / 180));
    const hits = a.collision.scan();
    app._setGroundGuard(true);
    return { hits, guard: app.groundGuard, afterHits: a.collision.scan().length, lowest: m.getLowestZ(), floor: app.floorZ };
  }, userPose);
  check(
    'the screenshot pose really self-intersects; re-enabling the guard restores a safe pose',
    directHits.hits.length >= 3 && directHits.guard === true && directHits.afterHits === 0 && directHits.lowest >= directHits.floor - 5e-4,
    JSON.stringify(directHits),
  );

  await page.locator('#btn-home').click();
  await page.waitForTimeout(500);
  const plan = await page.evaluate(() => {
    const app = window.__ARTICULATE__.app;
    const specs = app._getAnimationSpecs();
    const before = app.model.getPose().slice();
    const t0 = performance.now();
    const factor = app._planAnimation(specs);
    const after = app.model.getPose();
    return { factor, ms: +(performance.now() - t0).toFixed(1), restored: before.every((v, i) => Math.abs(v - after[i]) < 1e-12), count: specs.length };
  });
  check('demo trajectory is pre-checked quickly and restores the current pose', plan.factor > 0 && plan.factor <= 1 && plan.ms < 1500 && plan.restored && plan.count === 7, JSON.stringify(plan));

  await page.evaluate(() => {
    const a = window.__ARTICULATE__;
    window.__demoFrames = [];
    const m = a.getModel();
    const names = ['joint1', 'joint2', 'joint3', 'joint4', 'joint5', 'joint6', 'joint7'];
    const rec = () => {
      window.__demoFrames.push({
        q: names.map((n) => m.getJoint(n).value),
        lowest: m.getLowestZ(),
        floor: a.app.floorZ,
        hits: a.collision.scan().length,
        playing: a.app.playing,
      });
      if (window.__demoFrames.length < 400) requestAnimationFrame(rec);
    };
    requestAnimationFrame(rec);
  });
  await page.locator('#btn-animate').click();
  await page.waitForTimeout(2600);
  const demo = await page.evaluate(() => {
    const app = window.__ARTICULATE__.app;
    const fr = window.__demoFrames.filter((f) => f.playing);
    let maxStep = 0;
    let zeroFrames = 0;
    let unsafe = 0;
    let colliding = 0;
    for (let i = 1; i < fr.length; i++) {
      let quiet = true;
      for (let k = 0; k < 7; k++) {
        const d = Math.abs(fr[i].q[k] - fr[i - 1].q[k]);
        maxStep = Math.max(maxStep, d);
        if (d > 1e-7) quiet = false;
      }
      if (quiet) zeroFrames++;
    }
    for (const f of fr) {
      if (f.lowest < f.floor - 5e-4) unsafe++;
      if (f.hits > 0) colliding++;
    }
    const toasts = document.getElementById('toasts').innerText.replace(/\s+/g, ' ');
    return { playing: app.playing, frames: fr.length, maxStep, zeroFrames, unsafe, colliding, guardToast: toasts.includes('已阻止穿模'), failToast: toasts.includes('没有足够的安全空间') };
  });
  check(
    'demo animation is safe from its first frame: no floor hit, no self-collision, no stalled frames',
    demo.playing === true && demo.frames >= 60 && demo.unsafe === 0 && demo.colliding === 0 && demo.zeroFrames === 0 && demo.maxStep < 0.03 && demo.guardToast === false && demo.failToast === false,
    JSON.stringify(demo),
  );
  await page.locator('#btn-animate').click();
  await page.waitForTimeout(250);
  const paused = await page.evaluate(() => {
    const a = window.__ARTICULATE__;
    const app = a.app;
    return { playing: app.playing, lowest: a.getModel().getLowestZ(), floor: app.floorZ, hits: a.collision.scan().length };
  });
  check('pausing the demo leaves a safe pose', paused.playing === false && paused.lowest >= paused.floor - 5e-4 && paused.hits === 0, JSON.stringify(paused));

  /* P2. persistent selection highlight + smooth dragging */
  await page.locator('#btn-home').click();
  await page.waitForTimeout(500);
  const pickPoint = await page.evaluate(() => {
    const a = window.__ARTICULATE__;
    const m = a.getModel();
    const manip = a.manipulator;
    const cam = a.stage.camera;
    const canvas = a.stage.renderer.domElement;
    const rect = canvas.getBoundingClientRect();
    m.updateMatrixWorld(true);
    for (const name of ['joint4', 'joint5', 'joint6', 'joint2']) {
      for (const mesh of m._visualMeshes) {
        const g = mesh.geometry;
        if (!g.boundingSphere) g.computeBoundingSphere();
        const p = g.boundingSphere.center.clone().applyMatrix4(mesh.matrixWorld);
        p.project(cam);
        if (p.z < -1 || p.z > 1) continue;
        const x = rect.left + ((p.x + 1) / 2) * rect.width;
        const y = rect.top + ((1 - p.y) / 2) * rect.height;
        if (document.elementFromPoint(x, y) !== canvas) continue;
        const hit = manip._pick(x, y);
        const joint = hit ? manip._jointForMesh(hit.object) : null;
        if (joint && joint.name === name) return { x: Math.round(x), y: Math.round(y), joint: joint.name };
      }
    }
    return null;
  });
  check('found a link for selection highlighting', Boolean(pickPoint), JSON.stringify(pickPoint));
  if (pickPoint) {
    await page.locator('#joint-drag-btn').click();
    await page.waitForTimeout(150);
    await page.mouse.move(pickPoint.x, pickPoint.y);
    await page.waitForTimeout(250);
    await page.mouse.down();
    await page.waitForTimeout(80);
    await page.mouse.up();
    await page.waitForTimeout(250);
    const selected = await page.evaluate(() => {
      const a = window.__ARTICULATE__;
      const manip = a.manipulator;
      const tinted = manip._highlight.filter((h) => h.clone.color && h.original.color && h.clone.color.getHex() !== h.original.color.getHex()).length;
      return {
        selected: manip.selected?.name ?? null,
        highlights: manip._highlight.length,
        tinted,
        row: document.querySelector('.joint-row.is-selected .joint-name')?.textContent ?? null,
        rowCount: document.querySelectorAll('.joint-row.is-selected').length,
        gizmo: manip._gizmo.visible,
      };
    });
    check(
      'clicking a link selects its joint: the row, the mesh tint and the drag ring stay highlighted',
      selected.selected === pickPoint.joint && selected.highlights >= 1 && selected.tinted >= 1 && selected.row === pickPoint.joint && selected.rowCount === 1 && selected.gizmo === true,
      JSON.stringify(selected),
    );
    await page.mouse.move(1010, 60);
    await page.waitForTimeout(220);
    const lingering = await page.evaluate(() => {
      const a = window.__ARTICULATE__;
      const manip = a.manipulator;
      return { hovered: manip.hovered?.name ?? null, selected: manip.selected?.name ?? null, gizmo: manip._gizmo.visible, rowCount: document.querySelectorAll('.joint-row.is-selected').length };
    });
    check('selection stays highlighted after the pointer leaves the link', lingering.hovered === null && lingering.selected === pickPoint.joint && lingering.gizmo === true && lingering.rowCount === 1, JSON.stringify(lingering));
    await page.screenshot({ path: scratch('shot-selected-joint.png') });

    await page.mouse.move(pickPoint.x, pickPoint.y);
    await page.waitForTimeout(220);
    await page.evaluate(() => {
      const manip = window.__ARTICULATE__.manipulator;
      const joint = manip.selected;
      window.__selectionFrames = [];
      const rec = () => {
        window.__selectionFrames.push({ t: performance.now(), v: joint.value });
        if (window.__selectionFrames.length < 400) requestAnimationFrame(rec);
      };
      requestAnimationFrame(rec);
    });
    await page.mouse.down();
    await page.mouse.move(pickPoint.x + 44, pickPoint.y + 8, { steps: 12 });
    await page.waitForTimeout(340);
    const duringSelectionDrag = await page.evaluate(() => {
      const manip = window.__ARTICULATE__.manipulator;
      return { dragging: Boolean(manip._drag), name: manip._drag?.joint?.name ?? null };
    });
    await page.mouse.up();
    await page.waitForTimeout(280);
    const smooth = await page.evaluate(() => {
      const a = window.__ARTICULATE__;
      const manip = a.manipulator;
      const rec = window.__selectionFrames;
      let maxStep = 0;
      let nonzero = 0;
      let consistent = true;
      let sign = 0;
      for (let i = 1; i < rec.length; i++) {
        const d = rec[i].v - rec[i - 1].v;
        if (Math.abs(d) > 1e-9) {
          nonzero++;
          if (sign === 0) sign = Math.sign(d);
          else if (Math.sign(d) !== sign) consistent = false;
        }
        maxStep = Math.max(maxStep, Math.abs(d));
      }
      return {
        dragging: Boolean(manip._drag),
        selected: manip.selected?.name ?? null,
        maxStepDeg: +((maxStep * 180) / Math.PI).toFixed(2),
        nonzero,
        frames: rec.length,
        consistent,
        controls: a.stage.controls.enabled,
        lowest: a.getModel().getLowestZ(),
        floor: a.app.floorZ,
        hits: a.collision.scan().length,
      };
    });
    check(
      'dragging a selected joint moves it smoothly in many small consistent steps',
      duringSelectionDrag.dragging === true && duringSelectionDrag.name === pickPoint.joint && smooth.dragging === false && smooth.selected === pickPoint.joint &&
        smooth.nonzero >= 8 && smooth.maxStepDeg < 12 && smooth.consistent && smooth.controls === true &&
        smooth.lowest >= smooth.floor - 5e-4 && smooth.hits === 0,
      JSON.stringify({ duringSelectionDrag, smooth }),
    );
    await page.locator('[data-overlay="wireframe"]').click();
    await page.waitForTimeout(200);
    const wire = await page.evaluate(() => {
      const manip = window.__ARTICULATE__.manipulator;
      return { count: manip._highlight.length, wire: manip._highlight[0]?.clone.wireframe ?? null };
    });
    check('the wireframe overlay keeps the selected link tinted', wire.count >= 1 && wire.wire === true, JSON.stringify(wire));
    await page.locator('[data-overlay="wireframe"]').click();
    await page.waitForTimeout(150);

    const empty = await page.evaluate(() => {
      const a = window.__ARTICULATE__;
      const canvas = a.stage.renderer.domElement;
      const rect = canvas.getBoundingClientRect();
      for (let gy = 0.2; gy < 0.9; gy += 0.06) {
        for (let gx = 0.15; gx < 0.85; gx += 0.05) {
          const x = rect.left + gx * rect.width;
          const y = rect.top + gy * rect.height;
          if (document.elementFromPoint(x, y) !== canvas) continue;
          if (!a.manipulator._pick(x, y)) return { x: Math.round(x), y: Math.round(y) };
        }
      }
      return null;
    });
    if (empty) {
      await page.mouse.click(empty.x, empty.y);
      await page.waitForTimeout(220);
    }
    const cleared = await page.evaluate(() => {
      const a = window.__ARTICULATE__;
      const manip = a.manipulator;
      return { selected: manip.selected?.name ?? null, highlights: manip._highlight.length, rows: document.querySelectorAll('.joint-row.is-selected').length, gizmo: manip._gizmo.visible };
    });
    check(
      'clicking empty space clears the selection, the row state and the tint',
      Boolean(empty) && cleared.selected === null && cleared.highlights === 0 && cleared.rows === 0 && cleared.gizmo === false,
      JSON.stringify({ empty, cleared }),
    );
    await page.locator('#joint-drag-btn').click();
    await page.waitForTimeout(150);
    const off = await page.evaluate(() => {
      const manip = window.__ARTICULATE__.manipulator;
      return { enabled: manip.enabled, selected: manip.selected?.name ?? null };
    });
    check('turning joint drag off clears any selection', off.enabled === false && off.selected === null, JSON.stringify(off));
  }

  /* ----------------------------- Q. equality constraints keep the gripper whole */
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(
    () => window.__ARTICULATE__?.getModel() && document.getElementById('app')?.dataset.ready === 'true',
    null,
    { timeout: 45000 },
  );
  await page.waitForTimeout(1100);

  const gripperState = () =>
    page.evaluate(() => {
      const a = window.__ARTICULATE__;
      const m = a.getModel();
      const solver = m.equalitySolver;
      const names = [...solver.variableNames];
      const residual = [];
      solver._residual(residual);
      return {
        values: Object.fromEntries(names.map((n) => [n, m.getJoint(n).value])),
        readouts: Object.fromEntries(
          names.map((n) => [n, document.querySelector(`.joint-row[data-joint="${n}"] .joint-value`)?.textContent ?? null]),
        ),
        residual: Math.max(0, ...residual.map(Math.abs)),
        lowest: m.getLowestZ(),
        hits: a.collision.scan().length,
      };
    });
  const driveRow = async (name, value) => {
    await page.evaluate(
      ({ name, value }) => {
        const slider = document.querySelector(`.joint-row[data-joint="${name}"] .joint-slider`);
        slider.value = String(value);
        slider.dispatchEvent(new Event('input', { bubbles: true }));
      },
      { name, value },
    );
    await page.waitForTimeout(140);
  };
  const allDegrees = (values, target, eps = 1e-3) => Object.values(values).every((v) => near((v * 180) / Math.PI, target, eps));

  const eq = await page.evaluate(() => {
    const a = window.__ARTICULATE__;
    const m = a.getModel();
    const solver = m.equalitySolver;
    return {
      specs: m.spec.equalities?.length ?? 0,
      stats: m.stats.equalities ?? 0,
      active: Boolean(solver?.active),
      kinds: solver ? solver.constraints.map((c) => c.kind) : [],
      variables: solver ? [...solver.variableNames] : [],
      constraints: solver
        ? solver.constraints.map((c) =>
            c.kind === 'connect' ? c.joints.map((j) => j.name) : [c.j1.name, c.j2?.name].filter(Boolean),
          )
        : [],
      warnings: solver?.warnings ?? [],
      diagnostics: m.diagnostics.length,
    };
  });
  check(
    'the xArm7 <equality> block resolves to 2 connect + 1 joint constraint over the 6 gripper joints',
    eq.specs === 3 &&
      eq.stats === 3 &&
      eq.active &&
      eq.kinds.filter((k) => k === 'connect').length === 2 &&
      eq.kinds.filter((k) => k === 'joint').length === 1 &&
      eq.variables.length === 6 &&
      eq.warnings.length === 0 &&
      eq.diagnostics === 0,
    JSON.stringify(eq),
  );

  await page.locator('.group-toggle').click();
  await page.waitForTimeout(220);
  const gripperRows = await page.evaluate(() => {
    const names = window.__ARTICULATE__.getModel().equalitySolver.variableNames;
    return [...document.querySelectorAll('.joint-row')].filter((r) => names.has(r.dataset.joint)).length;
  });
  check('the gripper group expands to six linked joint rows', gripperRows === 6, String(gripperRows));

  await driveRow('left_driver_joint', 25);
  const linked = await gripperState();
  check(
    'driving the left driver to 25° carries all six gripper joints to 25° (values and readouts in sync)',
    allDegrees(linked.values, 25) &&
      Object.values(linked.readouts).every((t) => t === '25.0°') &&
      linked.residual < 1e-5,
    JSON.stringify(linked),
  );
  check(
    'the coupled motion stays above the floor and clear of collisions',
    linked.lowest >= 0.119 && linked.hits === 0,
    JSON.stringify({ lowest: linked.lowest, hits: linked.hits }),
  );

  await driveRow('right_finger_joint', 40);
  const follower = await gripperState();
  check(
    'driving a follower joint (right finger) to 40° also carries the other five joints',
    allDegrees(follower.values, 40) &&
      Object.values(follower.readouts).every((t) => t === '40.0°') &&
      follower.residual < 1e-5,
    JSON.stringify(follower),
  );

  await page.locator('.joint-row[data-joint="left_finger_joint"] .joint-reset').click();
  await page.waitForTimeout(220);
  const afterReset = await gripperState();
  check(
    'resetting one finger snaps the whole chain back to zero (gripper open)',
    Object.values(afterReset.values).every((v) => Math.abs(v) < 1e-5) &&
      Object.values(afterReset.readouts).every((t) => t === '0.0°') &&
      afterReset.residual < 1e-5,
    JSON.stringify(afterReset),
  );

  const api = await page.evaluate(() => {
    const m = window.__ARTICULATE__.getModel();
    m.setJointValue('right_driver_joint', 0.3);
    const names = [...m.equalitySolver.variableNames];
    const values = names.map((n) => m.getJoint(n).value);
    const residual = [];
    m.equalitySolver._residual(residual);
    return { values, residual: Math.max(0, ...residual.map(Math.abs)) };
  });
  check(
    'model.setJointValue() on a gripper joint also resolves the equality chain',
    api.values.every((v) => Math.abs(v - 0.3) < 1e-4) && api.residual < 1e-6,
    JSON.stringify(api),
  );

  const demoSpecs = await page.evaluate(() => window.__ARTICULATE__.app._getAnimationSpecs().map((s) => s.joint.name));
  check(
    'the demo animates only the 7 arm joints and leaves the equality-driven gripper alone',
    demoSpecs.length === 7 && demoSpecs.every((n) => /^joint\d+$/.test(n)),
    JSON.stringify(demoSpecs),
  );

  await page.locator('#joint-drag-btn').click();
  await page.waitForTimeout(200);
  const fingerPoint = await page.evaluate(() => {
    const a = window.__ARTICULATE__;
    const m = a.getModel();
    const manip = a.manipulator;
    const cam = a.stage.camera;
    const canvas = a.stage.renderer.domElement;
    const rect = canvas.getBoundingClientRect();
    m.updateMatrixWorld(true);
    for (const mesh of m._visualMeshes) {
      if (mesh.userData.bodyName !== 'left_finger') continue;
      const g = mesh.geometry;
      if (!g.boundingSphere) g.computeBoundingSphere();
      const p = g.boundingSphere.center.clone().applyMatrix4(mesh.matrixWorld);
      p.project(cam);
      if (p.z < -1 || p.z > 1) continue;
      const x = rect.left + ((p.x + 1) / 2) * rect.width;
      const y = rect.top + ((1 - p.y) / 2) * rect.height;
      if (document.elementFromPoint(x, y) !== canvas) continue;
      const hit = manip._pick(x, y);
      const joint = hit ? manip._jointForMesh(hit.object) : null;
      if (joint) return { x: Math.round(x), y: Math.round(y), joint: joint.name };
    }
    return null;
  });
  check('a gripper finger can be picked for viewport dragging', fingerPoint?.joint === 'left_finger_joint', JSON.stringify(fingerPoint));
  if (fingerPoint) {
    await page.mouse.move(fingerPoint.x, fingerPoint.y);
    await page.waitForTimeout(180);
    await page.mouse.down();
    await page.waitForTimeout(70);
    const grabbed = await page.evaluate(() => {
      const manip = window.__ARTICULATE__.manipulator;
      return { selected: manip.selected?.name ?? null, dragging: manip._drag?.joint?.name ?? null };
    });
    for (let i = 1; i <= 8; i += 1) {
      await page.mouse.move(fingerPoint.x, fingerPoint.y + Math.round((46 * i) / 8));
      await page.waitForTimeout(22);
    }
    await page.waitForTimeout(260);
    await page.mouse.up();
    await page.waitForTimeout(260);
    const dragged = await gripperState();
    const spread = Math.max(...Object.values(dragged.values)) - Math.min(...Object.values(dragged.values));
    check(
      'grabbing a finger in the viewport and dragging it keeps all six gripper joints locked together',
      grabbed.dragging === 'left_finger_joint' &&
        grabbed.selected === 'left_finger_joint' &&
        spread < 1e-4 &&
        Math.abs(Object.values(dragged.values)[0] - 0.3) > 1e-3 &&
        dragged.residual < 1e-5 &&
        dragged.hits === 0,
      JSON.stringify({ grabbed, spread, dragged }),
    );
  }

  /* ----------------------------------------------------------------- summary */
  check('no console errors / page errors', errors.length === 0, errors.slice(0, 8).join(' | '));
  check('no failed network requests', failedReq.length === 0, failedReq.slice(0, 8).join(' | '));
} catch (err) {
  check('test script completed without throwing', false, err?.stack || String(err));
} finally {
  const summary = {
    passed: results.filter((r) => r.ok).length,
    failed: results.filter((r) => !r.ok).length,
    results,
    errors,
    warnings: [...new Set(warnings)].slice(0, 12),
    failedReq,
  };
  fs.writeFileSync(scratch('e2e-results.json'), JSON.stringify(summary, null, 2));
  console.log(`\nRESULT ${summary.passed} passed, ${summary.failed} failed, ${errors.length} console errors, ${warnings.length} warnings`);
  if (warnings.length) console.log('WARNINGS:\n' + [...new Set(warnings)].slice(0, 8).join('\n'));
  await page.close();
  await browser.close();
  process.exit(summary.failed ? 1 : 0);
}
