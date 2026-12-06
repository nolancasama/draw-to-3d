// Three.js rendering adapter: ConversionResult -> THREE.Group. The engine never imports this.
import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import type { ConversionResult, FaceGroup, MaterialDescription, RGBA } from '../../engine/types';

export interface BuiltObject {
  group: THREE.Group;
  meshes: THREE.Mesh[];
  texture: THREE.DataTexture | null;
  materials: Record<FaceGroup, THREE.MeshStandardMaterial>;
}

const GROUP_ORDER: FaceGroup[] = ['front', 'back', 'side'];

export function rgbaToColor(c: RGBA): THREE.Color {
  return new THREE.Color().setRGB(c[0] / 255, c[1] / 255, c[2] / 255, THREE.SRGBColorSpace);
}

function makeMaterial(desc: MaterialDescription | undefined, texture: THREE.Texture | null): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({
    roughness: desc?.roughness ?? 0.8,
    metalness: desc?.metalness ?? 0,
    side: THREE.FrontSide,
  });
  if (desc?.source === 'texture' && texture) { m.map = texture; m.color.set(0xffffff); }
  else if (desc) m.color.copy(rgbaToColor(desc.color));
  const opacity = desc?.opacity ?? 1;
  if (opacity < 1) { m.transparent = true; m.opacity = opacity; m.depthWrite = false; }
  return m;
}

/** Builds one Mesh per part sharing one texture and three materials (front/back/side). */
export function buildObject(result: ConversionResult, name = 'drawing'): BuiltObject {
  const group = new THREE.Group();
  group.name = name;
  let texture: THREE.DataTexture | null = null;
  if (result.texture) {
    const t = result.texture;
    const bytes = new Uint8Array(t.data.buffer as ArrayBuffer, t.data.byteOffset, t.data.byteLength);
    texture = new THREE.DataTexture(bytes, t.width, t.height, THREE.RGBAFormat);
    texture.flipY = false; // engine UVs use glTF convention (v down)
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.magFilter = THREE.LinearFilter;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.generateMipmaps = true;
    texture.anisotropy = 4;
    texture.needsUpdate = true;
  }
  const materials = {} as Record<FaceGroup, THREE.MeshStandardMaterial>;
  for (const g of GROUP_ORDER) materials[g] = makeMaterial(result.materials.find((m) => m.group === g), texture);
  materials.front.name = 'front'; materials.back.name = 'back'; materials.side.name = 'side';
  const matArray = GROUP_ORDER.map((g) => materials[g]);
  const meshes: THREE.Mesh[] = [];
  for (const p of result.parts) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(p.positions, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(p.normals, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(p.uvs, 2));
    geo.setIndex(new THREE.BufferAttribute(p.indices, 1));
    for (const g of p.groups) geo.addGroup(g.start, g.count, GROUP_ORDER.indexOf(g.group));
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, matArray);
    mesh.name = p.id;
    mesh.userData = { componentIndex: p.componentIndex, partId: p.id };
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    meshes.push(mesh);
  }
  return { group, meshes, texture, materials };
}

/** Disposes geometries, materials and textures under `root` (including helpers). */
export function disposeObject(root: THREE.Object3D): void {
  const mats = new Set<THREE.Material>();
  root.traverse((o) => {
    const any = o as THREE.Mesh;
    if (any.geometry) any.geometry.dispose();
    const m = any.material as THREE.Material | THREE.Material[] | undefined;
    if (Array.isArray(m)) m.forEach((x) => mats.add(x)); else if (m) mats.add(m);
    if ('dispose' in o && typeof (o as unknown as { dispose: () => void }).dispose === 'function' && !(o instanceof THREE.Mesh)) {
      (o as unknown as { dispose: () => void }).dispose();
    }
  });
  for (const m of mats) {
    for (const v of Object.values(m)) if (v instanceof THREE.Texture) v.dispose();
    m.dispose();
  }
  root.removeFromParent();
}

/** Binary glTF of the object (meters, +Y up, +Z front: already glTF conventions). */
export async function exportGLB(root: THREE.Object3D): Promise<ArrayBuffer> {
  const exporter = new GLTFExporter();
  const out = await exporter.parseAsync(root, { binary: true, onlyVisible: true });
  return out as ArrayBuffer;
}
