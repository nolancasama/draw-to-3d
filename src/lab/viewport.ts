// 3D viewport: cameras, controls, lighting, display modes, debug helpers, stats.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { VertexNormalsHelper } from 'three/addons/helpers/VertexNormalsHelper.js';
import { ConvexGeometry } from 'three/addons/geometries/ConvexGeometry.js';
import type { ConversionResult } from '../engine';
import { buildObject, disposeObject, type BuiltObject } from '../adapters/three';
import { PART_COLORS } from './partColors';

export type DisplayMode = 'texture' | 'solid' | 'wireframe' | 'collision' | 'parts' | 'joints' | 'exploded';
export type ViewName = 'front' | 'back' | 'left' | 'right' | 'top' | 'bottom' | 'iso';

export interface ViewportStats { fps: number; drawCalls: number; triangles: number; geometries: number; textures: number; renderer: string }

export class Viewport {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  private persp: THREE.PerspectiveCamera;
  private ortho: THREE.OrthographicCamera;
  private camera: THREE.Camera;
  private controls: OrbitControls;
  private built: BuiltObject | null = null;
  private result: ConversionResult | null = null;
  /** Side-by-side comparison objects (replaces `built` while active). */
  private compare: { built: BuiltObject; label: THREE.Sprite }[] = [];
  private helpers = new THREE.Group();
  /** Per-part flat materials for the anatomy debug modes (disposed with the object). */
  private partMats: THREE.MeshStandardMaterial[] = [];
  private skinMat: THREE.MeshStandardMaterial | null = null;
  private key: THREE.DirectionalLight;
  private hemi: THREE.HemisphereLight;
  private grid: THREE.GridHelper;
  private ground: THREE.Mesh;
  private axes: THREE.AxesHelper;
  private comMarker: THREE.Group;
  private mode: DisplayMode = 'texture';
  private showNormals = false;
  private showCom = true;
  private comAvailable = false;
  private showBounds = false;
  private frames = 0;
  private lastFpsAt = performance.now();
  private size = new THREE.Vector3(1, 1, 1);
  private center = new THREE.Vector3(0, 0.5, 0);
  stats: ViewportStats = { fps: 0, drawCalls: 0, triangles: 0, geometries: 0, textures: 0, renderer: '' };
  onStats: ((s: ViewportStats) => void) | null = null;

  constructor(private host: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.domElement.dataset.testid = 'viewport-canvas';
    host.append(this.renderer.domElement);
    const gl = this.renderer.getContext();
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    this.stats.renderer = String(dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));

    this.scene.background = new THREE.Color(0xe9edf2);
    this.persp = new THREE.PerspectiveCamera(40, 1, 0.01, 200);
    this.ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, -100, 100);
    this.camera = this.persp;
    this.controls = new OrbitControls(this.persp, this.renderer.domElement);
    this.controls.enableDamping = true;

    this.hemi = new THREE.HemisphereLight(0xffffff, 0xc4c8cf, 1.7);
    this.scene.add(this.hemi);
    this.key = new THREE.DirectionalLight(0xffffff, 1.45);
    this.key.position.set(2, 4, 3);
    this.key.castShadow = true;
    this.key.shadow.mapSize.set(1024, 1024);
    this.key.shadow.bias = -0.0005;
    this.scene.add(this.key, this.key.target);
    // weak fill from behind so the back face can be inspected
    const back = new THREE.DirectionalLight(0xffffff, 0.9);
    back.position.set(-2, 2.5, -3);
    this.scene.add(back);

    this.ground = new THREE.Mesh(new THREE.PlaneGeometry(40, 40), new THREE.ShadowMaterial({ opacity: 0.18 }));
    this.ground.rotation.x = -Math.PI / 2;
    this.ground.receiveShadow = true;
    this.scene.add(this.ground);
    this.grid = new THREE.GridHelper(4, 40, 0x8a96a8, 0xc5ccd6);
    this.scene.add(this.grid);
    this.axes = new THREE.AxesHelper(0.25);
    this.axes.position.set(0, 0.0005, 0);
    this.scene.add(this.axes);
    this.comMarker = makeComMarker();
    this.comMarker.visible = false;
    this.scene.add(this.comMarker, this.helpers);

    new ResizeObserver(() => this.resize()).observe(host);
    this.resize();
    this.setView('iso');
    this.renderer.setAnimationLoop(() => this.tick());
  }

  private resize(): void {
    const w = Math.max(1, this.host.clientWidth), h = Math.max(1, this.host.clientHeight);
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.persp.aspect = w / h;
    this.persp.updateProjectionMatrix();
    this.updateOrthoFrustum();
  }

  private updateOrthoFrustum(): void {
    const w = Math.max(1, this.host.clientWidth), h = Math.max(1, this.host.clientHeight);
    const r = Math.max(this.size.x, this.size.y, this.size.z) * 0.75 + 0.05;
    const a = w / h;
    this.ortho.left = -r * a; this.ortho.right = r * a; this.ortho.top = r; this.ortho.bottom = -r;
    this.ortho.updateProjectionMatrix();
  }

  private tick(): void {
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
    this.frames++;
    const now = performance.now();
    if (now - this.lastFpsAt >= 500) {
      const info = this.renderer.info;
      this.stats = {
        ...this.stats,
        fps: Math.round((this.frames * 1000) / (now - this.lastFpsAt)),
        drawCalls: info.render.calls,
        triangles: info.render.triangles,
        geometries: info.memory.geometries,
        textures: info.memory.textures,
      };
      this.frames = 0;
      this.lastFpsAt = now;
      this.onStats?.(this.stats);
    }
  }

  /** Replaces the displayed object (old geometry/materials/textures are disposed). */
  setResult(result: ConversionResult | null): void {
    this.clearObject();
    this.result = result;
    if (!result || !result.ok || !result.parts.length) { this.comMarker.visible = false; return; }
    this.built = buildObject(result);
    for (const m of Object.values(this.built.materials)) {
      m.userData.orig = { map: m.map, color: m.color.clone(), opacity: m.opacity, transparent: m.transparent };
    }
    this.scene.add(this.built.group);
    this.frameObjects([this.built.group]);
    const com = result.properties?.centerOfMass;
    if (com?.available) {
      this.comMarker.position.set(com.value[0], com.value[1], com.value[2]);
      this.comMarker.scale.setScalar(Math.max(this.size.x, this.size.y, this.size.z) * 0.06 + 0.005);
    }
    this.comAvailable = !!com?.available;
    this.comMarker.visible = this.showCom && this.comAvailable;
    this.applyMode();
  }

  /** Shows several results side by side (same drawing, different methods). Failed ones are skipped. */
  setCompare(items: { label: string; result: ConversionResult }[]): void {
    this.clearObject();
    this.result = null;
    this.comMarker.visible = false;
    let x = 0;
    const groups: THREE.Object3D[] = [];
    for (const it of items) {
      if (!it.result.ok || !it.result.parts.length) continue;
      const built = buildObject(it.result, it.label);
      for (const m of Object.values(built.materials)) m.userData.orig = { map: m.map, color: m.color.clone(), opacity: m.opacity, transparent: m.transparent };
      const box = new THREE.Box3().setFromObject(built.group);
      const w = box.max.x - box.min.x;
      built.group.position.x = x + w / 2;
      const label = textSprite(it.label);
      label.position.set(x + w / 2, box.max.y + Math.max(0.04, w * 0.12), 0);
      label.scale.multiplyScalar(Math.max(0.15, w * 0.6));
      this.scene.add(built.group, label);
      groups.push(built.group);
      this.compare.push({ built, label });
      x += w + Math.max(0.08, w * 0.3);
    }
    for (const c of this.compare) { c.built.group.position.x -= x / 2; c.label.position.x -= x / 2; }
    if (groups.length) this.frameObjects(groups);
    this.applyMode();
    this.setView('front');
  }

  get comparing(): boolean { return this.compare.length > 0; }

  private frameObjects(objs: THREE.Object3D[]): void {
    const box = new THREE.Box3();
    for (const o of objs) box.expandByObject(o);
    box.getSize(this.size);
    box.getCenter(this.center);
    const extent = Math.max(this.size.x, this.size.y, this.size.z);
    this.key.shadow.camera.left = -extent; this.key.shadow.camera.right = extent;
    this.key.shadow.camera.top = extent; this.key.shadow.camera.bottom = -extent;
    this.key.shadow.camera.near = 0.01; this.key.shadow.camera.far = extent * 10 + 5;
    this.key.position.set(this.center.x + extent * 1.5, this.center.y + extent * 3, this.center.z + extent * 2);
    this.key.target.position.copy(this.center);
    this.key.shadow.camera.updateProjectionMatrix();
    this.updateOrthoFrustum();
  }

  private clearObject(): void {
    this.clearHelpers();
    for (const m of this.partMats) m?.dispose(); // sparse: indexed by rig part
    this.partMats = [];
    this.skinMat?.dispose(); this.skinMat = null;
    if (this.built) { disposeObject(this.built.group); this.built = null; }
    for (const c of this.compare) {
      disposeObject(c.built.group);
      (c.label.material as THREE.SpriteMaterial).map?.dispose();
      c.label.material.dispose();
      c.label.removeFromParent();
    }
    this.compare = [];
  }

  private clearHelpers(): void {
    for (const h of [...this.helpers.children]) disposeObject(h);
  }

  get object(): THREE.Group | null { return this.built?.group ?? null; }

  setMode(mode: DisplayMode): void { this.mode = mode; this.applyMode(); }
  setNormals(on: boolean): void { this.showNormals = on; this.applyMode(); }
  setBounds(on: boolean): void { this.showBounds = on; this.applyMode(); }
  setCom(on: boolean): void { this.showCom = on; this.comMarker.visible = on && this.comAvailable && !!this.built; }
  setGrid(on: boolean): void { this.grid.visible = on; this.axes.visible = on; }
  setLight(intensity: number): void { this.key.intensity = 1.45 * intensity; this.hemi.intensity = 1.7 * intensity; }

  private applyMode(): void {
    this.clearHelpers();
    const all = this.built ? [this.built] : this.compare.map((c) => c.built);
    if (!all.length) return;
    const textured = this.mode === 'texture' || this.mode === 'collision' || this.mode === 'joints';
    for (const [name, m] of all.flatMap((b) => Object.entries(b.materials))) {
      const orig = m.userData.orig as { map: THREE.Texture | null; color: THREE.Color; opacity: number; transparent: boolean };
      m.map = textured ? orig.map : null;
      m.color.copy(textured ? orig.color : new THREE.Color(name === 'side' ? 0xb9c2cf : 0xd7dde6));
      m.wireframe = this.mode === 'wireframe';
      m.transparent = this.mode === 'collision' || orig.transparent;
      m.opacity = this.mode === 'collision' ? 0.35 : orig.opacity;
      m.needsUpdate = true;
    }
    const b = this.built;
    if (!b) return;
    this.applyAnatomyMode(b);
    if (this.mode === 'collision') this.addCollisionHelpers(b);
    if (this.showNormals) {
      const len = Math.max(this.size.x, this.size.y, this.size.z) * 0.04;
      for (const mesh of b.meshes) this.helpers.add(new VertexNormalsHelper(mesh, len, 0xff3366));
    }
    if (this.showBounds) this.helpers.add(new THREE.Box3Helper(new THREE.Box3().setFromObject(b.group), 0x3366ff));
  }

  /**
   * Anatomy debug modes. parts: one flat colour per anatomical part. exploded: the same, with each part
   * pushed away from the torso along its pivot direction. joints: the textured model with pivots (dots;
   * purple = inferred part), each part's rest axis (cyan, its length) and the link to its parent (grey).
   */
  private applyAnatomyMode(b: BuiltObject): void {
    const a = this.result?.anatomy;
    for (const mesh of b.meshes) {
      if (mesh.userData.restMaterial) mesh.material = mesh.userData.restMaterial;
      mesh.position.set(0, 0, 0);
      const rest = mesh.userData.restPositions as Float32Array | undefined;
      if (rest) { (mesh.geometry.getAttribute('position').array as Float32Array).set(rest); mesh.geometry.getAttribute('position').needsUpdate = true; mesh.geometry.computeBoundingSphere(); }
    }
    if (!a) return;
    const byMesh = new Map(a.parts.map((p, i) => [p.meshPartId, { p, i }]));
    if (this.mode === 'parts' || this.mode === 'exploded') {
      const root = a.parts.find((p) => p.parent === null);
      const span = Math.max(this.size.x, this.size.y, this.size.z);
      // Each part's exploded offset: away from the torso along its pivot direction.
      const offset = a.parts.map((p) => {
        if (!root || !p.parent) return new THREE.Vector3();
        const d = new THREE.Vector3(...p.pivot).sub(new THREE.Vector3(...root.pivot));
        if (d.lengthSq() < 1e-12) d.set(0, 1, 0);
        // Grandchildren (ears, muzzle) move a little further than their parent.
        return d.normalize().multiplyScalar(span * 0.22 * (p.parent === root.id ? 1 : 1.5));
      });
      const skinned = new Map((this.result?.parts ?? []).filter((p) => p.skin).map((p) => [p.id, p.skin!]));
      for (const mesh of b.meshes) {
        const skin = skinned.get(mesh.name);
        if (skin) {
          // One continuous body: colour each vertex by its weights; explode by moving vertices.
          if (!mesh.userData.restMaterial) mesh.userData.restMaterial = mesh.material;
          const geo = mesh.geometry, n = geo.getAttribute('position').count;
          const colours = new Float32Array(n * 3), c = new THREE.Color();
          const pos = geo.getAttribute('position').array as Float32Array;
          if (this.mode === 'exploded' && !mesh.userData.restPositions) mesh.userData.restPositions = pos.slice();
          for (let v = 0; v < n; v++) for (let k = 0; k < 4; k++) {
            const w = skin.weights[v * 4 + k];
            if (!w) continue;
            const j = skin.joints[v * 4 + k];
            c.set(PART_COLORS[j % PART_COLORS.length]);
            colours[3 * v] += c.r * w; colours[3 * v + 1] += c.g * w; colours[3 * v + 2] += c.b * w;
            if (this.mode === 'exploded') { const o = offset[j]; pos[3 * v] += o.x * w; pos[3 * v + 1] += o.y * w; pos[3 * v + 2] += o.z * w; }
          }
          geo.setAttribute('color', new THREE.BufferAttribute(colours, 3));
          if (this.mode === 'exploded') { geo.getAttribute('position').needsUpdate = true; geo.computeBoundingSphere(); }
          mesh.material = this.skinMat ?? (this.skinMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7 }));
          continue;
        }
        const e = byMesh.get(mesh.name);
        if (!e) continue;
        if (!mesh.userData.restMaterial) mesh.userData.restMaterial = mesh.material;
        const mat = this.partMats[e.i] ?? (this.partMats[e.i] = new THREE.MeshStandardMaterial({ color: PART_COLORS[e.i % PART_COLORS.length], roughness: 0.7 }));
        mesh.material = mat;
        if (this.mode === 'exploded') mesh.position.copy(offset[e.i]);
      }
    }
    if (this.mode === 'joints') {
      const dot = new THREE.SphereGeometry(Math.max(this.size.x, this.size.y) * 0.015 + 0.002, 12, 8);
      for (const p of a.parts) {
        const at = new THREE.Vector3(...p.pivot);
        const m = new THREE.Mesh(dot, new THREE.MeshBasicMaterial({ color: p.source === 'inferred' ? 0xb388ff : 0xff6d00, depthTest: false }));
        m.position.copy(at); m.renderOrder = 12;
        this.helpers.add(m);
        const dir = new THREE.Vector3(0, 1, 0).applyQuaternion(new THREE.Quaternion(...p.rotation));
        const bone = new THREE.Line(new THREE.BufferGeometry().setFromPoints([at, at.clone().addScaledVector(dir, p.length)]),
          new THREE.LineBasicMaterial({ color: 0x00bcd4, depthTest: false }));
        bone.renderOrder = 11;
        this.helpers.add(bone);
        const parent = p.parent ? a.parts.find((q) => q.id === p.parent) : null;
        if (parent) {
          const link = new THREE.Line(new THREE.BufferGeometry().setFromPoints([at, new THREE.Vector3(...parent.pivot)]),
            new THREE.LineBasicMaterial({ color: 0x607d8b, depthTest: false }));
          link.renderOrder = 11;
          this.helpers.add(link);
        }
      }
    }
  }

  /** Collision primitives (green), the triangle mesh where that is the collider, and the spine (orange). */
  private addCollisionHelpers(b: BuiltObject): void {
    const r = this.result;
    const mat = new THREE.LineBasicMaterial({ color: 0x00b36b });
    const shapes = r?.collision;
    if (!shapes) {
      for (const mesh of b.meshes) this.helpers.add(new THREE.LineSegments(new THREE.WireframeGeometry(mesh.geometry), mat));
    } else {
      for (const c of shapes) {
        if (c.kind === 'triangle-mesh') {
          const mesh = b.meshes.find((m) => m.name === c.partId);
          if (mesh) this.helpers.add(new THREE.LineSegments(new THREE.WireframeGeometry(mesh.geometry), mat));
        } else if (c.kind === 'sphere') {
          const g = new THREE.LineSegments(new THREE.WireframeGeometry(new THREE.SphereGeometry(c.radius, 16, 10)), mat);
          g.position.set(...c.center);
          this.helpers.add(g);
        } else if (c.kind === 'capsule') {
          const a = new THREE.Vector3(...c.a), e = new THREE.Vector3(...c.b);
          const len = a.distanceTo(e);
          const g = new THREE.LineSegments(new THREE.WireframeGeometry(new THREE.CapsuleGeometry(c.radius, len, 2, 8)), mat);
          g.position.copy(a).add(e).multiplyScalar(0.5);
          if (len > 1e-9) g.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), e.clone().sub(a).normalize());
          this.helpers.add(g);
        } else if (c.kind === 'convex-hull') {
          const pts: THREE.Vector3[] = [];
          for (let i = 0; i < c.points.length; i += 3) pts.push(new THREE.Vector3(c.points[i], c.points[i + 1], c.points[i + 2]));
          try { this.helpers.add(new THREE.LineSegments(new THREE.EdgesGeometry(new ConvexGeometry(pts)), mat)); } catch { /* degenerate hull */ }
        }
      }
    }
    for (const sp of r?.spines ?? []) {
      const pts: THREE.Vector3[] = [];
      for (let i = 0; i < sp.points.length; i += 3) pts.push(new THREE.Vector3(sp.points[i], sp.points[i + 1], sp.points[i + 2]));
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: 0xff8a00, depthTest: false }));
      line.renderOrder = 11;
      this.helpers.add(line);
    }
  }

  setProjection(kind: 'perspective' | 'orthographic'): void {
    const from = this.camera as THREE.PerspectiveCamera | THREE.OrthographicCamera;
    const to = kind === 'perspective' ? this.persp : this.ortho;
    if (from === to) return;
    to.position.copy(from.position);
    to.quaternion.copy(from.quaternion);
    this.camera = to;
    const target = this.controls.target.clone();
    this.controls.dispose();
    this.controls = new OrbitControls(to, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.target.copy(target);
    this.updateOrthoFrustum();
  }

  get projection(): 'perspective' | 'orthographic' { return this.camera === this.persp ? 'perspective' : 'orthographic'; }

  setView(view: ViewName): void {
    const dirs: Record<ViewName, [number, number, number]> = {
      front: [0, 0, 1], back: [0, 0, -1], left: [-1, 0, 0], right: [1, 0, 0], top: [0, 1, 0.0001], bottom: [0, -1, 0.0001], iso: [0.9, 0.6, 1.3],
    };
    const d = new THREE.Vector3(...dirs[view]).normalize();
    const extent = Math.max(this.size.x, this.size.y, this.size.z, 0.2);
    const dist = (extent / Math.tan((this.persp.fov * Math.PI) / 360)) * 0.95 + extent * 0.3;
    for (const cam of [this.persp, this.ortho]) {
      cam.position.copy(this.center).addScaledVector(d, dist);
      cam.up.set(0, 1, 0);
      cam.lookAt(this.center);
    }
    if (this.ortho.zoom !== 1) { this.ortho.zoom = 1; this.ortho.updateProjectionMatrix(); }
    this.controls.target.copy(this.center);
    this.controls.update();
  }

  dispose(): void {
    this.renderer.setAnimationLoop(null);
    this.clearObject();
    this.renderer.dispose();
  }
}

function makeComMarker(): THREE.Group {
  const g = new THREE.Group();
  g.name = 'center-of-mass';
  const mat = new THREE.MeshBasicMaterial({ color: 0xff2d55, depthTest: false, transparent: true });
  const s = new THREE.Mesh(new THREE.SphereGeometry(0.12, 16, 12), mat);
  s.renderOrder = 10;
  g.add(s);
  const lm = new THREE.LineBasicMaterial({ color: 0xff2d55, depthTest: false });
  for (const axis of [[1, 0, 0], [0, 1, 0], [0, 0, 1]]) {
    const geo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(...axis).multiplyScalar(-0.5), new THREE.Vector3(...axis).multiplyScalar(0.5)]);
    const l = new THREE.Line(geo, lm);
    l.renderOrder = 10;
    g.add(l);
  }
  return g;
}

function textSprite(text: string): THREE.Sprite {
  const c = document.createElement('canvas');
  c.width = 512; c.height = 96;
  const g = c.getContext('2d')!;
  g.font = '600 44px system-ui, sans-serif';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillStyle = 'rgba(255,255,255,0.85)';
  const w = Math.min(500, g.measureText(text).width + 40);
  g.fillRect((512 - w) / 2, 8, w, 80);
  g.fillStyle = '#1f2a37';
  g.fillText(text, 256, 50);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false }));
  sp.scale.set(1, 96 / 512, 1);
  sp.renderOrder = 12;
  return sp;
}
