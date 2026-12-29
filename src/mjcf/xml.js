// Include expansion and resource resolvers (URLs for presets / remote models,
// in-memory file maps for drag & drop and folder selection).
import { MJCFParseError } from './parser.js';

export function normalizePath(input) {
  const parts = [];
  for (const seg of String(input ?? '').replace(/\\/g, '/').split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (parts.length > 0 && parts[parts.length - 1] !== '..') parts.pop();
      else parts.push('..');
    } else parts.push(seg);
  }
  return parts.join('/');
}

export function dirname(input) {
  const n = String(input ?? '').replace(/\\/g, '/');
  const i = n.lastIndexOf('/');
  return i < 0 ? '' : normalizePath(n.slice(0, i));
}

export function basename(input) {
  const n = String(input ?? '').replace(/\\/g, '/');
  return n.slice(n.lastIndexOf('/') + 1);
}

export function joinPath(base, rel) {
  return normalizePath((base ? `${base}/` : '') + String(rel ?? '').replace(/\\/g, '/'));
}

function parseXml(text) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  const err = doc.getElementsByTagName('parsererror')[0];
  if (err) throw new MJCFParseError(`XML 解析失败：${err.textContent?.trim().slice(0, 240)}`);
  return doc;
}

/** Resolve resources by fetching them relative to a base URL. */
export class UrlResolver {
  constructor(baseUrl) {
    this.baseUrl = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  }
  child(dir) {
    const d = String(dir ?? '').replace(/\\/g, '/');
    return new UrlResolver(new URL(d ? (d.endsWith('/') ? d : `${d}/`) : '', this.baseUrl).href);
  }
  resolve(path) {
    return new URL(String(path).replace(/\\/g, '/'), this.baseUrl).href;
  }
  async readText(path) {
    const url = this.resolve(path);
    let res;
    try {
      res = await fetch(url);
    } catch (err) {
      throw new Error(`无法读取 "${path}"（${err?.message ?? '网络错误'}）`);
    }
    if (!res.ok) throw new Error(`无法读取 "${path}"（HTTP ${res.status}）`);
    return res.text();
  }
  async readBinary(path) {
    const url = this.resolve(path);
    let res;
    try {
      res = await fetch(url);
    } catch (err) {
      throw new Error(`无法读取 "${path}"（${err?.message ?? '网络错误'}）`);
    }
    if (!res.ok) throw new Error(`无法读取 "${path}"（HTTP ${res.status}）`);
    return res.arrayBuffer();
  }
}

/** Resolve resources from a Map of normalized path → File | Blob | string. */
export class MapResolver {
  constructor(files, basePath = '') {
    this.files = files;
    this.basePath = normalizePath(basePath);
  }
  child(dir) {
    return new MapResolver(this.files, joinPath(this.basePath, dir ?? ''));
  }
  resolve(path) {
    return joinPath(this.basePath, path);
  }
  _find(path) {
    const key = this.resolve(path);
    if (this.files.has(key)) return this.files.get(key);
    // Loose files dropped without their directory structure still resolve when
    // the basename is unambiguous.
    const name = basename(path);
    const matches = [];
    for (const [k, v] of this.files) {
      if (k === name || k.endsWith(`/${name}`)) matches.push(v);
    }
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) {
      throw new Error(`找到多个同名文件 "${name}"，无法确定要读取哪一个（请拖入完整文件夹）`);
    }
    throw new Error(`缺少文件 "${path}"`);
  }
  async readText(path) {
    const entry = this._find(path);
    if (typeof entry === 'string') return entry;
    if (entry && typeof entry.text === 'function') return entry.text();
    throw new Error(`无法以文本方式读取 "${path}"`);
  }
  async readBinary(path) {
    const entry = this._find(path);
    if (typeof entry === 'string') return new TextEncoder().encode(entry).buffer;
    if (entry && typeof entry.arrayBuffer === 'function') return entry.arrayBuffer();
    if (entry && typeof entry.buffer === 'function') return entry.buffer();
    throw new Error(`无法以二进制方式读取 "${path}"`);
  }
}

/**
 * Replace every <include file="..."> with the children of the included
 * <mujoco> document. Paths inside included files resolve relative to that file.
 */
export async function expandIncludes(xmlText, resolver, depth = 0) {
  if (depth > 12) throw new MJCFParseError('include 嵌套过深（>12）');
  const doc = parseXml(xmlText);
  const includes = Array.from(doc.getElementsByTagName('include'));
  for (const inc of includes) {
    const file = inc.getAttribute('file');
    if (!file) throw new MJCFParseError('<include> 缺少 file 属性');
    const dir = dirname(file);
    const subResolver = resolver.child(dir);
    const text = await subResolver.readText(basename(file));
    const subDoc = await expandIncludes(text, subResolver, depth + 1);
    if (subDoc.documentElement.tagName !== 'mujoco') {
      throw new MJCFParseError(`被 include 的文件 "${file}" 必须以 <mujoco> 为根节点`);
    }
    const parent = inc.parentNode;
    if (!parent) continue;
    for (const node of Array.from(subDoc.documentElement.childNodes)) {
      parent.insertBefore(doc.importNode(node, true), inc);
    }
    parent.removeChild(inc);
  }
  return doc;
}
