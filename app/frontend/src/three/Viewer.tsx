// Scena 3D. Desenează orice piesă din contur + grosime + transformare (FRONTEND.md §4.3),
// deci nu are șabloane de mobilier proprii: geometria vine toată din backend.

import { Suspense, useEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent } from 'react';
import { capabilities } from '../api';
import { Canvas, useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { Edges, Gltf, Html, OrbitControls } from '@react-three/drei';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import type { Component, Furniture, Material, RoomGeometry, Vec2, Vec3 } from '../contract/snapshot';
import { useApp } from '../state/store';
import { patchComponent, removeFurniture, select } from '../state/actions';
import { bounds, snapPosition, snapToWall, walls } from '../lib/room';
import { cmLabel, dims, findPart, isFront, outlineSize } from '../lib/model';
import { meshMaterial, parquet, partMaterial, type Variant } from './textures';
import { PieceTools } from '../ui/parts/PieceTools';

const M = 0.001;
const toM = (v: Vec3): [number, number, number] => [v[0] * M, v[1] * M, v[2] * M];
const noRaycast = () => null;

export function Environment() {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  useEffect(() => {
    const pmrem = new THREE.PMREMGenerator(gl);
    const env = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = env;
    scene.environmentIntensity = 0.45;
    return () => {
      env.dispose();
      pmrem.dispose();
    };
  }, [gl, scene]);
  return null;
}

function Lights({ shadows = true }: { shadows?: boolean }) {
  return (
    <>
      <hemisphereLight args={['#ffffff', '#d8cfc2', 0.4]} />
      <directionalLight
        position={[-3, 5, 4]}
        intensity={2}
        color="#fff3e2"
        castShadow={shadows}
        shadow-mapSize={[2048, 2048]}
        shadow-bias={-0.0004}
        shadow-camera-left={-6}
        shadow-camera-right={6}
        shadow-camera-top={6}
        shadow-camera-bottom={-6}
      />
      <directionalLight position={[4, 3, -2]} intensity={0.55} color="#f2f4ff" />
    </>
  );
}

// ---------- scena principală ----------

export function Viewer() {
  const snapshot = useApp((s) => s.snapshot);
  const geometry = snapshot?.room.geometry ?? null;
  const modelUrl = snapshot?.room.model_url ?? null;

  // tasta Delete scoate corpul selectat (Ctrl+Z îl aduce înapoi)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Delete' || e.repeat) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      const { selection, snapshot: snap } = useApp.getState();
      const f = selection.length === 1 ? snap?.furniture.find((x) => x.id === selection[0]) : undefined;
      if (f) void removeFurniture(f.id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <Canvas
      shadows
      dpr={[1, 2]}
      frameloop="demand"
      camera={{ fov: 36, near: 0.05, far: 80, position: [4, 3, 6] }}
      gl={{ antialias: true, preserveDrawingBuffer: true }}
      onCreated={({ gl }) => {
        gl.toneMapping = THREE.ACESFilmicToneMapping;
        gl.toneMappingExposure = 0.85;
      }}
      onPointerMissed={(e) => {
        if (e.type === 'click') select(null);
      }}
    >
      <color attach="background" args={['#ECEBE7']} />
      <Environment />
      <Lights />
      {modelUrl ? (
        <Suspense fallback={null}>
          <Gltf src={modelUrl} receiveShadow />
        </Suspense>
      ) : (
        <RoomMesh g={geometry} />
      )}
      {snapshot?.furniture.map((f) => <FurnitureGroup key={f.id} f={f} outline={geometry?.outline_mm ?? null} interactive />)}
      <CameraRig g={geometry} />
    </Canvas>
  );
}

// ---------- camera și vederile ----------

function CameraRig({ g }: { g: RoomGeometry | null }) {
  const camera = useThree((s) => s.camera) as THREE.PerspectiveCamera;
  const controls = useThree((s) => s.controls) as unknown as { target: THREE.Vector3; update: () => void } | null;
  const invalidate = useThree((s) => s.invalidate);
  const size = useThree((s) => s.size);
  const view = useApp((s) => s.view);
  // reîncadrăm când apare sau dispare mobilier (nu la fiecare editare)
  const furnitureKey = useApp((s) => s.snapshot?.furniture.map((f) => f.id).join(',') ?? '');

  // panoul asistentului acoperă dreapta scenei pe desktop: mutăm centrul imaginii în zona liberă
  useEffect(() => {
    const shift = size.width > 860 ? 198 : 0;
    if (shift) camera.setViewOffset(size.width + shift * 2, size.height, shift * 2, 0, size.width, size.height);
    else camera.clearViewOffset();
    camera.updateProjectionMatrix();
    invalidate();
  }, [camera, size.width, size.height, invalidate]);
  const anim = useRef<{ pos: THREE.Vector3; target: THREE.Vector3; t: number } | null>(null);

  const box = useMemo(() => {
    if (g) {
      const b = bounds(g.outline_mm);
      return { cx: ((b.minX + b.maxX) / 2) * M, cz: ((b.minZ + b.maxZ) / 2) * M, w: (b.maxX - b.minX) * M, l: (b.maxZ - b.minZ) * M, h: g.height_mm * M };
    }
    return { cx: 1, cz: 0.5, w: 3, l: 3, h: 2.6 };
  }, [g]);

  const goal = () => {
    const s = useApp.getState();
    const { cx, cz, w, l } = box;
    const size = Math.max(w, l);
    if (view.mode === 'top') return { pos: new THREE.Vector3(cx, size * 1.55 + 1.5, cz + 0.01), target: new THREE.Vector3(cx, 0, cz) };
    if (view.mode === 'front') {
      const found = s.selection.length ? findPart(s.snapshot, s.selection[0]) : null;
      const f = found?.furniture ?? s.snapshot?.furniture[0];
      if (f) {
        const d = dims(f);
        const rot = f.rotation_rad[1];
        const local = new THREE.Vector3(d.width / 2, d.height / 2, d.depth).multiplyScalar(M);
        local.applyAxisAngle(new THREE.Vector3(0, 1, 0), rot);
        const center = new THREE.Vector3(...toM(f.position_mm)).add(local);
        const normal = new THREE.Vector3(Math.sin(rot), 0, Math.cos(rot));
        const dist = Math.max(d.width, d.height) * M * 1.6 + 0.6;
        return { pos: center.clone().add(normal.multiplyScalar(dist)).setY(center.y + 0.1), target: center };
      }
    }
    const fs = s.snapshot?.furniture ?? [];
    if (fs.length) {
      // vedere de trei sferturi spre fața mobilierului, cât să încapă tot
      const b = new THREE.Box3();
      for (const f of fs) {
        const d = dims(f);
        for (const [x, y, z] of [[0, 0, 0], [d.width, d.height, d.depth], [d.width, 0, 0], [0, d.height, d.depth]]) {
          const p = new THREE.Vector3(x, y, z).multiplyScalar(M).applyAxisAngle(new THREE.Vector3(0, 1, 0), f.rotation_rad[1]);
          b.expandByPoint(p.add(new THREE.Vector3(...toM(f.position_mm))));
        }
      }
      const center = b.getCenter(new THREE.Vector3());
      const span = b.getSize(new THREE.Vector3());
      const rot = fs[0].rotation_rad[1];
      const dir = new THREE.Vector3(Math.sin(rot), 0, Math.cos(rot)).applyAxisAngle(new THREE.Vector3(0, 1, 0), -0.5);
      const dist = Math.max(span.x, span.z, span.y) * 1.9 + 1.6;
      const pos = center.clone().add(dir.multiplyScalar(dist));
      pos.y = center.y + dist * 0.32;
      return { pos, target: center.clone().setY(center.y * 0.9) };
    }
    return { pos: new THREE.Vector3(cx + w * 0.42, Math.max(1.7, size * 0.62), cz + l * 0.5 + size * 0.95), target: new THREE.Vector3(cx - w * 0.05, 1.0, cz - l * 0.15) };
  };

  useEffect(() => {
    const gl = goal();
    anim.current = { ...gl, t: 0 };
    invalidate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view.nonce, view.mode, box, furnitureKey]);

  useFrame((_, dt) => {
    const a = anim.current;
    if (!a || !controls) return;
    a.t = Math.min(1, a.t + dt * 2.2);
    const k = a.t < 1 ? 0.18 : 1;
    camera.position.lerp(a.pos, k);
    controls.target.lerp(a.target, k);
    controls.update();
    if (a.t >= 1) anim.current = null;
    invalidate();
  });

  return <OrbitControls makeDefault enableDamping maxPolarAngle={Math.PI / 2.02} minDistance={1.2} maxDistance={22} />;
}

// ---------- camera (podea, pereți, goluri) ----------

function RoomMesh({ g }: { g: RoomGeometry | null }) {
  const floor = useMemo(() => {
    if (!g) return new THREE.CircleGeometry(4, 64);
    const shape = new THREE.Shape(g.outline_mm.map(([x, z]) => new THREE.Vector2(x * M, -z * M)));
    return new THREE.ShapeGeometry(shape);
  }, [g]);
  return (
    <group>
      <mesh geometry={floor} rotation={[-Math.PI / 2, 0, 0]} position={g ? [0, 0, 0] : [1, 0, 0.5]} receiveShadow raycast={noRaycast}>
        <meshStandardMaterial map={parquet()} roughness={0.78} />
      </mesh>
      {g && walls(g.outline_mm).map((w) => <Wall key={w.index} g={g} index={w.index} />)}
    </group>
  );
}

function Wall({ g, index }: { g: RoomGeometry; index: number }) {
  const w = walls(g.outline_mm)[index];
  const mats = useRef<(THREE.MeshStandardMaterial | null)[]>([]);
  const T = 0.1;
  const H = g.height_mm * M;
  const len = w.length * M;
  const mid = useMemo(
    () => new THREE.Vector3(((w.a[0] + w.b[0]) / 2) * M - (w.normal[0] * T) / 2, H / 2, ((w.a[1] + w.b[1]) / 2) * M - (w.normal[1] * T) / 2),
    [w.a, w.b, w.normal, H],
  );
  const angle = Math.atan2(-w.dir[1], w.dir[0]);
  const normal = useMemo(() => new THREE.Vector3(w.normal[0], 0, w.normal[1]), [w.normal]);
  const tmp = useMemo(() => new THREE.Vector3(), []);

  // pereții dintre cameră și privitor devin transparenți, ca o casă de păpuși
  useFrame(({ camera }) => {
    const away = tmp.copy(camera.position).sub(mid).dot(normal) < 0;
    const top = camera.position.y > H * 2.2;
    const hide = away || top;
    mats.current.forEach((m, i) => {
      if (!m) return;
      m.opacity = hide ? (i === 0 ? (top ? 0.9 : 0.06) : top ? 1 : 0) : 1;
      m.depthWrite = !hide || top;
    });
  });

  const openings = g.openings.filter((o) => o.wall_index === index);
  return (
    <group>
      <mesh position={mid} rotation={[0, angle, 0]} receiveShadow raycast={noRaycast}>
        <boxGeometry args={[len + T * 2, H, T]} />
        <meshStandardMaterial ref={(m) => void (mats.current[0] = m)} color="#E9E7E2" roughness={0.95} transparent />
      </mesh>
      {openings.map((o, oi) => {
        const along = (o.offset_mm + o.width_mm / 2) * M;
        const y = o.type === 'window' ? ((o.sill_mm ?? 900) + o.height_mm / 2) * M : (o.height_mm / 2) * M;
        const pos: [number, number, number] = [w.a[0] * M + w.dir[0] * along + w.normal[0] * 0.004, y, w.a[1] * M + w.dir[1] * along + w.normal[1] * 0.004];
        return (
          <mesh key={o.id} position={pos} rotation={[0, angle, 0]} raycast={noRaycast}>
            <planeGeometry args={[o.width_mm * M, o.height_mm * M]} />
            <meshStandardMaterial
              ref={(m) => void (mats.current[oi + 1] = m)}
              transparent
              side={THREE.DoubleSide}
              color={o.type === 'window' ? '#FFFFFF' : '#B89B7A'}
              emissive={o.type === 'window' ? '#FFFFFF' : '#000000'}
              emissiveIntensity={o.type === 'window' ? 0.6 : 0}
              roughness={0.5}
            />
          </mesh>
        );
      })}
    </group>
  );
}

// ---------- mobilierul ----------

const floorPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

function FurnitureGroup({ f, outline, interactive, sketch = false }: { f: Furniture; outline: [number, number][] | null; interactive: boolean; sketch?: boolean }) {
  const preview = useApp((s) => (s.preview?.furnitureId === f.id ? s.preview : null));
  const selection = useApp((s) => s.selection);
  const interior = useApp((s) => s.interior);
  const materials = useApp((s) => s.materials);
  const validation = useApp((s) => s.snapshot?.validation);
  const issueIds = useMemo(() => validation?.issues.filter((i) => i.severity === 'error').flatMap((i) => i.component_ids) ?? [], [validation]);
  const controls = useThree((s) => s.controls) as unknown as { enabled: boolean } | null;
  const gl = useThree((s) => s.gl);
  const camera = useThree((s) => s.camera);
  const drag = useRef<{ x: number; y: number; hit0: THREE.Vector3; pos0: Vec3; moved: boolean; picked: string } | null>(null);
  const hit = useMemo(() => new THREE.Vector3(), []);
  const raycaster = useMemo(() => new THREE.Raycaster(), []);
  const d = dims(f);
  // bara de unelte: apare la hover și rămâne puțin, ca să ajungi cu mouse-ul pe ea
  const [hover, setHover] = useState(false);
  const [moving, setMoving] = useState(false);
  const hideTimer = useRef(0);
  const showTools = () => {
    window.clearTimeout(hideTimer.current);
    setHover(true);
  };
  const hideTools = () => {
    window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => setHover(false), 380);
  };
  useEffect(() => () => window.clearTimeout(hideTimer.current), []);

  const pos = preview?.position ?? f.position_mm;
  const rotation: Vec3 = preview?.rotY != null ? [0, preview.rotY, 0] : f.rotation_rad;
  const wholeSelected = selection.includes(f.id);
  const wholeIssue = issueIds.includes(f.id);

  const onDown = (e: ThreeEvent<PointerEvent>) => {
    if (!interactive || e.button !== 0) return;
    e.stopPropagation();
    if (!e.ray.intersectPlane(floorPlane, hit)) return;
    drag.current = { x: e.nativeEvent.clientX, y: e.nativeEvent.clientY, hit0: hit.clone(), pos0: f.position_mm, moved: false, picked: (e.object.userData.componentId as string) ?? f.id };
    (e.target as unknown as Element).setPointerCapture?.(e.pointerId);
  };
  const dragTo = (ray: THREE.Ray, clientX: number, clientY: number, threshold = 6) => {
    const dr = drag.current;
    if (!dr) return;
    if (!dr.moved && (!capabilities.move || Math.hypot(clientX - dr.x, clientY - dr.y) < threshold)) return;
    if (!ray.intersectPlane(floorPlane, hit)) return;
    if (!dr.moved) {
      dr.moved = true;
      if (controls) controls.enabled = false;
      document.body.style.cursor = 'grabbing';
      setMoving(true);
    }
    const raw: Vec3 = [dr.pos0[0] + (hit.x - dr.hit0.x) / M, 0, dr.pos0[2] + (hit.z - dr.hit0.z) / M];
    // lângă un perete (oricât de înclinat) corpul ia unghiul lui și se lipește; altfel doar snap pe axe
    const onWall = outline ? snapToWall(d.width, d.depth, raw, f.rotation_rad[1], outline) : null;
    if (onWall) useApp.setState({ preview: { furnitureId: f.id, position: onWall.position, rotY: onWall.rotY } });
    else useApp.setState({ preview: { furnitureId: f.id, position: outline ? snapPosition(d.width, d.depth, raw, f.rotation_rad[1], outline) : raw } });
  };
  const onMove = (e: ThreeEvent<PointerEvent>) => dragTo(e.ray, e.nativeEvent.clientX, e.nativeEvent.clientY);
  /** Sfârșitul tragerii: salvează poziția; un clic fără mișcare selectează (doar în scenă). */
  const finish = (click: (() => void) | null) => {
    const dr = drag.current;
    if (!dr) return;
    drag.current = null;
    setMoving(false);
    if (controls) controls.enabled = true;
    document.body.style.cursor = '';
    if (dr.moved) {
      const pv = useApp.getState().preview;
      const p = pv?.position;
      const turned = pv?.rotY != null && Math.abs(pv.rotY - f.rotation_rad[1]) > 1e-4;
      if (p && (p[0] !== f.position_mm[0] || p[2] !== f.position_mm[2] || turned))
        void patchComponent(f.id, turned ? { position_mm: p, rotation_rad: [0, pv!.rotY!, 0] } : { position_mm: p }, `${f.label ?? 'Corpul'} mutat`);
      else useApp.setState({ preview: null });
    } else click?.();
  };
  const onUp = (e: ThreeEvent<PointerEvent>) => {
    (e.target as unknown as Element).releasePointerCapture?.(e.pointerId);
    const picked = drag.current?.picked ?? f.id;
    finish(() => select(picked, e.nativeEvent.shiftKey));
  };

  // mânerul „Mută” din bară: aceeași tragere, cu raza camerei prin cursor
  const rayAt = (x: number, y: number) => {
    const r = gl.domElement.getBoundingClientRect();
    raycaster.setFromCamera(new THREE.Vector2(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1), camera);
    return raycaster.ray;
  };
  const startHandle = (e: RPointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0 || !rayAt(e.clientX, e.clientY).intersectPlane(floorPlane, hit)) return;
    e.preventDefault();
    drag.current = { x: e.clientX, y: e.clientY, hit0: hit.clone(), pos0: f.position_mm, moved: false, picked: f.id };
    const move = (ev: PointerEvent) => dragTo(rayAt(ev.clientX, ev.clientY), ev.clientX, ev.clientY, 2);
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      finish(null);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const selectedComp = selection.map((id) => f.components.find((c) => c.id === id)).find(Boolean) ?? null;

  return (
    <group position={toM(pos)} rotation={rotation}>
      <group
        scale={preview?.scale ?? [1, 1, 1]}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onDoubleClick={(e) => {
          if (!interactive) return;
          e.stopPropagation();
          select(f.id);
        }}
        onPointerOver={() => {
          if (!interactive) return;
          document.body.style.cursor = 'pointer';
          showTools();
        }}
        onPointerOut={() => {
          if (!interactive) return;
          if (!drag.current) document.body.style.cursor = '';
          hideTools();
        }}
      >
        {f.components.map((c) => {
          const front = isFront(c);
          const variant: Variant = interior && front ? 'ghost' : selection.includes(c.id) ? 'selected' : issueIds.includes(c.id) || wholeIssue ? 'issue' : 'normal';
          return <Part key={c.id} c={c} furnitureId={f.id} material={materials[c.material_id]} variant={variant} outlined={wholeSelected} ghost={interior && front} sketch={sketch} />;
        })}
      </group>
      {interactive && (hover || moving || wholeSelected || selectedComp) && (
        <Html position={[(d.width / 2) * M, d.height * M + 0.16, (d.depth / 2) * M]} center zIndexRange={[5, 0]} style={{ pointerEvents: 'none' }}>
          <PieceTools
            f={f}
            onMoveStart={startHandle}
            onEnter={showTools}
            onLeave={hideTools}
            label={
              selectedComp
                ? `${selectedComp.label ?? selectedComp.type} · ${cmLabel(outlineSize(selectedComp).w)} × ${cmLabel(outlineSize(selectedComp).h)}`
                : wholeSelected || moving
                  ? `${f.label ?? 'Corp'} · ${cmLabel(d.width)} × ${cmLabel(d.depth)} × ${cmLabel(d.height)}`
                  : null
            }
          />
        </Html>
      )}
    </group>
  );
}

const geoCache = new Map<string, THREE.ExtrudeGeometry>();
function panelGeometry(c: Component) {
  const radii = c.corner_radii_mm ?? [];
  const key = `${c.outline_mm.map((v) => v.join(',')).join(';')}|${c.thickness_mm}|${radii.join(',')}`;
  let g = geoCache.get(key);
  if (!g) {
    const shape = radii.some((r) => r > 0) ? roundedShape(c.outline_mm, radii) : new THREE.Shape(c.outline_mm.map(([x, y]) => new THREE.Vector2(x * M, y * M)));
    g = new THREE.ExtrudeGeometry(shape, { depth: c.thickness_mm * M, bevelEnabled: false, curveSegments: 16 });
    geoCache.set(key, g);
  }
  return g;
}

/** Contur cu colțuri rotunjite: fiecare colț cu rază devine un arc tangent la cele două laturi. */
function roundedShape(outline: Vec2[], radii: number[]) {
  const n = outline.length;
  const shape = new THREE.Shape();
  outline.forEach((p, i) => {
    const r = radii[i] ?? 0;
    const prev = outline[(i - 1 + n) % n];
    const next = outline[(i + 1) % n];
    const toward = (q: Vec2, len: number): [number, number] => {
      const l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
      return [(p[0] + ((q[0] - p[0]) / l) * len) * M, (p[1] + ((q[1] - p[1]) / l) * len) * M];
    };
    const start = r > 0 ? toward(prev, r) : [p[0] * M, p[1] * M];
    if (i === 0) shape.moveTo(start[0], start[1]);
    else shape.lineTo(start[0], start[1]);
    if (r > 0) {
      const end = toward(next, r);
      shape.quadraticCurveTo(p[0] * M, p[1] * M, end[0], end[1]);
    }
  });
  shape.closePath();
  return shape;
}

const VERTICAL_GRAIN = new Set(['door', 'side', 'divider', 'back']);

function Part({ c, furnitureId, material, variant, outlined, ghost, sketch = false }: { c: Component; furnitureId: string; material: Material | undefined; variant: Variant; outlined: boolean; ghost: boolean; sketch?: boolean }) {
  const geometry = panelGeometry(c);
  const kind = c.kind ?? 'board';
  const mat = kind === 'board' ? meshMaterial(material, VERTICAL_GRAIN.has(c.type), variant) : partMaterial(kind, variant);
  return (
    <mesh
      geometry={geometry}
      material={mat}
      position={toM(c.position_mm)}
      rotation={c.rotation_rad}
      castShadow={!ghost}
      receiveShadow
      userData={{ componentId: c.id, furnitureId }}
      raycast={ghost ? noRaycast : undefined}
    >
      {(variant === 'selected' || outlined) && !ghost && <Edges color="#23413A" threshold={20} />}
      {sketch && variant === 'normal' && !outlined && <Edges color="#7d6f60" threshold={20} />}
    </mesh>
  );
}

// ---------- scenă salvată (istoric, oferte): camera și mobilierul, doar de privit ----------

export function RoomScene({ room, furniture, className }: { room: RoomGeometry | null; furniture: Furniture[]; className?: string }) {
  const frame = useMemo(() => {
    const b = new THREE.Box3();
    if (room) for (const [x, z] of room.outline_mm) b.expandByPoint(new THREE.Vector3(x * M, 0, z * M));
    for (const f of furniture) {
      const d = dims(f);
      for (const [x, y, z] of [[0, 0, 0], [d.width, d.height, d.depth], [d.width, 0, 0], [0, d.height, d.depth]]) {
        const p = new THREE.Vector3(x, y, z).multiplyScalar(M).applyAxisAngle(new THREE.Vector3(0, 1, 0), f.rotation_rad[1]);
        b.expandByPoint(p.add(new THREE.Vector3(...toM(f.position_mm))));
      }
    }
    if (b.isEmpty()) b.set(new THREE.Vector3(0, 0, 0), new THREE.Vector3(3, 2.6, 3));
    const center = b.getCenter(new THREE.Vector3());
    const span = b.getSize(new THREE.Vector3());
    const dist = Math.max(span.x, span.z, 2) * 1.35 + 1.2;
    // de sus, din colțul dinspre privitor: se văd și pereții, și mobilierul
    const pos = new THREE.Vector3(center.x + dist * 0.55, Math.max(2.4, dist * 0.85), center.z + dist * 0.9);
    return { target: center.clone().setY(0.9), pos };
  }, [room, furniture]);
  return (
    <div className={className}>
      <Canvas shadows dpr={[1, 2]} frameloop="demand" camera={{ fov: 36, near: 0.05, far: 80, position: frame.pos.toArray() }} gl={{ antialias: true, preserveDrawingBuffer: true }} onCreated={({ gl }) => {
        gl.toneMapping = THREE.ACESFilmicToneMapping;
        gl.toneMappingExposure = 0.85;
      }}>
        <color attach="background" args={['#ECEBE7']} />
        <Environment />
        <Lights />
        <RoomMesh g={room} />
        {furniture.map((f) => <FurnitureGroup key={f.id} f={f} outline={null} interactive={false} />)}
        <OrbitControls makeDefault enableDamping maxPolarAngle={Math.PI / 2.02} minDistance={1.2} maxDistance={22} />
        <FrameCamera pos={frame.pos} target={frame.target} />
      </Canvas>
    </div>
  );
}

/** Reîncadrează când se schimbă scena arătată (alt proiect, altă ofertă). */
function FrameCamera({ pos, target }: { pos: THREE.Vector3; target: THREE.Vector3 }) {
  const camera = useThree((s) => s.camera);
  const controls = useThree((s) => s.controls) as unknown as { target: THREE.Vector3; update: () => void } | null;
  const invalidate = useThree((s) => s.invalidate);
  useEffect(() => {
    camera.position.copy(pos);
    if (controls) {
      controls.target.copy(target);
      controls.update();
    } else camera.lookAt(target);
    invalidate();
  }, [pos, target, camera, controls, invalidate]);
  return null;
}

// ---------- previzualizare mică (ofertă, atelier) ----------

export function FurniturePreview({ furniture, className, orbit = false }: { furniture: Furniture[]; className?: string; orbit?: boolean }) {
  // piesele stau în rând, cu 20 cm între ele: fiecare pornește după lățimea tuturor celor dinainte
  const GAP = 200;
  const { box, local } = useMemo(() => {
    let x = 0;
    let maxY = 0;
    const local: Furniture[] = [];
    for (const f of furniture) {
      const d = dims(f);
      local.push({ ...f, position_mm: [x, 0, 0], rotation_rad: [0, 0, 0] });
      x += d.width + GAP;
      maxY = Math.max(maxY, d.height);
    }
    return { box: { w: Math.max(0, x - GAP) * M, h: maxY * M }, local };
  }, [furniture]);
  const size = Math.max(box.w, box.h);
  // miniatura din chat: vedere de trei sferturi, ca să se vadă și adâncimea; oferta rămâne aproape frontală
  const dist = size * (orbit ? 2.25 : 2.9) + (orbit ? 0.4 : 0.6);
  const camPos: [number, number, number] = orbit ? [box.w / 2 + dist * Math.sin(0.55), box.h * 0.75, 0.3 + dist * Math.cos(0.55)] : [box.w / 2 + size * 0.75, box.h * 0.72, dist];
  return (
    <div className={className}>
      <Canvas shadows dpr={[1, 2]} frameloop="demand" camera={{ fov: 30, position: camPos, near: 0.05, far: 50 }} gl={{ preserveDrawingBuffer: true }} onCreated={({ gl, camera }) => {
        gl.toneMapping = THREE.ACESFilmicToneMapping;
        gl.toneMappingExposure = 0.85;
        camera.lookAt(box.w / 2, box.h * 0.48, 0.3);
      }}>
        <color attach="background" args={['#EEEDEA']} />
        <Environment />
        <Lights />
        <mesh rotation={[-Math.PI / 2, 0, 0]} receiveShadow raycast={noRaycast}>
          <circleGeometry args={[6, 48]} />
          <meshStandardMaterial color="#E6E3DC" roughness={0.9} />
        </mesh>
        {local.map((f) => <FurnitureGroup key={f.id} f={f} outline={null} interactive={false} sketch={orbit} />)}
        {orbit && <OrbitControls makeDefault target={[box.w / 2, box.h * 0.48, 0.3]} enableZoom={false} enablePan={false} enableDamping minPolarAngle={Math.PI / 5} maxPolarAngle={Math.PI / 2.05} />}
      </Canvas>
    </div>
  );
}
