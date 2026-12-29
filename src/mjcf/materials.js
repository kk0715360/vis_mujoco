// Material factories for the visual meshes and the collision overlay.
import * as THREE from 'three';

const clamp01 = (v) => Math.min(1, Math.max(0, v));

/**
 * @param {{name?: string, rgba?: number[]|null, roughness?: number, metallic?: number,
 *          reflectance?: number, shininess?: number}} def
 */
export function createVisualMaterial(def) {
  const rgba = def.rgba ?? [0.72, 0.74, 0.77, 1];
  const color = new THREE.Color().setRGB(
    clamp01(rgba[0] ?? 0.7),
    clamp01(rgba[1] ?? 0.7),
    clamp01(rgba[2] ?? 0.7),
    THREE.SRGBColorSpace,
  );
  let roughness = 0.44;
  if (Number.isFinite(def.roughness)) roughness = clamp01(def.roughness);
  else if (Number.isFinite(def.shininess)) roughness = clamp01(1 - def.shininess / 128);
  let metalness = 0;
  if (Number.isFinite(def.metallic)) metalness = clamp01(def.metallic);
  else if (Number.isFinite(def.reflectance)) metalness = clamp01(def.reflectance * 0.45);
  const alpha = clamp01(rgba[3] ?? 1);
  const mat = new THREE.MeshPhysicalMaterial({
    color,
    roughness,
    metalness,
    clearcoat: metalness > 0.5 ? 0.1 : 0.28,
    clearcoatRoughness: 0.35,
    transparent: alpha < 1,
    opacity: alpha,
    depthWrite: alpha >= 1,
    side: THREE.FrontSide,
    envMapIntensity: 0.85,
  });
  mat.name = def.name ?? 'material';
  return mat;
}

export function createCollisionMaterial() {
  const mat = new THREE.MeshStandardMaterial({
    name: 'collision-overlay',
    color: new THREE.Color(0x49d7ee),
    roughness: 0.35,
    metalness: 0.0,
    transparent: true,
    opacity: 0.26,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    side: THREE.DoubleSide,
    emissive: new THREE.Color(0x0b3c47),
    emissiveIntensity: 0.4,
  });
  return mat;
}

/** Small point marker for <site> entries (hidden unless helper mode is on). */
export function createSiteMaterial(rgba) {
  const c = rgba ?? [1, 0.36, 0.22, 1];
  return new THREE.MeshBasicMaterial({
    name: 'site-marker',
    color: new THREE.Color().setRGB(clamp01(c[0]), clamp01(c[1]), clamp01(c[2]), THREE.SRGBColorSpace),
    transparent: true,
    opacity: 0.85,
    depthTest: false,
    toneMapped: false,
  });
}
