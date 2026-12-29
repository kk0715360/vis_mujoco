// Downloads the UFactory xArm7 MJCF model from MuJoCo Menagerie.
// Usage: node scripts/download-xarm7.mjs
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEST = join(ROOT, 'public', 'models', 'xarm7');
const REPO = 'google-deepmind/mujoco_menagerie';
const BASE = 'https://raw.githubusercontent.com/' + REPO + '/main/ufactory_xarm7';

const FILES = [
  'xarm7.xml',
  'scene.xml',
  'LICENSE',
  'README.md',
  'CHANGELOG.md',
];
const ASSETS = [
  'base_link.stl', 'end_tool.stl', 'link1.stl', 'link2.stl', 'link3.stl',
  'link4.stl', 'link5.stl', 'link6.stl', 'link7.stl', 'link_base.stl',
  'left_finger.stl', 'right_finger.stl', 'left_inner_knuckle.stl',
  'right_inner_knuckle.stl', 'left_outer_knuckle.stl', 'right_outer_knuckle.stl',
];

async function download(url, dest) {
  const res = await fetch(url, { headers: { 'User-Agent': 'mjcf-viewer-downloader' } });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  await mkdir(dirname(dest), { recursive: true });
  await writeFile(dest, buf);
  return buf.length;
}

let total = 0;
for (const f of FILES) total += await download(`${BASE}/${f}`, join(DEST, f));
for (const f of ASSETS) total += await download(`${BASE}/assets/${f}`, join(DEST, 'assets', f));
console.log(`Downloaded ${FILES.length + ASSETS.length} files, ${(total / 1024 / 1024).toFixed(2)} MB -> ${DEST}`);
