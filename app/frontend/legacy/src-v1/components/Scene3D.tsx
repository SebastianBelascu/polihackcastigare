import { useMemo, useRef } from 'react';
import { Canvas, useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { Edges, Html, OrbitControls, OrthographicCamera, PerspectiveCamera } from '@react-three/drei';
import * as THREE from 'three';
import { useApp } from '../store';
import type { FurnitureModule, Room } from '../types';
import { bounds, describeProblem, keepOutZones, problemsFor, snapToWalls, walls } from '../lib/geometry';
import { colorHex, templateById } from '../lib/catalog';

const M = 0.001; // mm -> m
const YELLOW = '#F2C230';
const RED = '#D9443A';

export function Scene3D() {
  const room = useApp((s) => s.room);
  const view = useApp((s) => s.view);
  if (!room) return null;
  return (
    <Canvas shadows="percentage" dpr={[1, 2]} onPointerMissed={() => useApp.getState().set({ selectedId: null })}>
      <color attach="background" args={['#E3E6E1']} />
      <Cameras room={room} view={view} />
      <ambientLight intensity={0.6} />
      <hemisphereLight args={['#ffffff', '#c9c4b6', 1.5]} />
      <directionalLight position={[4, 7, 3]} intensity={2.2} castShadow={view === '3d'} shadow-mapSize={[2048, 2048]} shadow-camera-left={-8} shadow-camera-right={8} shadow-camera-top={8} shadow-camera-bottom={-8} />
      <RoomMesh room={room} />
      <Furniture room={room} />
    </Canvas>
  );
}

function Cameras({ room, view }: { room: Room; view: 'plan' | '3d' }) {
  const size = useThree((s) => s.size);
  const b = bounds(room.vertices);
  const cx = ((b.minX + b.maxX) / 2) * M;
  const cz = ((b.minZ + b.maxZ) / 2) * M;
  const w = (b.maxX - b.minX) * M;
  const l = (b.maxZ - b.minZ) * M;
  const zoom = Math.min(size.width / (w + 1.2), size.height / (l + 1.2));
  return view === 'plan' ? (
    <>
      <OrthographicCamera key="ortho" makeDefault position={[cx, 20, cz]} zoom={zoom} up={[0, 0, -1]} />
      <OrbitControls key="oc-plan" makeDefault target={[cx, 0, cz]} enableRotate={false} />
    </>
  ) : (
    <>
      <PerspectiveCamera key="persp" makeDefault position={[cx + w * 0.35, Math.max(w, l) * 1.05 + 1.5, cz + l * 1.15 + 1.5]} fov={42} />
      <OrbitControls key="oc-3d" makeDefault target={[cx, 0.6, cz]} maxPolarAngle={Math.PI / 2.1} minDistance={2} maxDistance={25} />
    </>
  );
}

function RoomMesh({ room }: { room: Room }) {
  const floor = useMemo(() => {
    const shape = new THREE.Shape(room.vertices.map(([x, z]) => new THREE.Vector2(x * M, -z * M)));
    return new THREE.ShapeGeometry(shape);
  }, [room.vertices]);
  const ws = walls(room);
  const H = room.height * M;

  return (
    <group>
      <mesh geometry={floor} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <meshStandardMaterial color="#E4DED1" roughness={0.9} />
      </mesh>
      {ws.map((w) => (
        <Wall key={w.index} room={room} wallIndex={w.index} height={H} />
      ))}
      {/* zonele care trebuie lăsate libere: deschiderea ușii și fața ferestrei */}
      {keepOutZones(room).map(({ box, opening }) => (
        <mesh
          key={opening.id}
          position={[((box.minX + box.maxX) / 2) * M, 0.003, ((box.minZ + box.maxZ) / 2) * M]}
          rotation={[-Math.PI / 2, 0, 0]}
        >
          <planeGeometry args={[(box.maxX - box.minX) * M, (box.maxZ - box.minZ) * M]} />
          <meshBasicMaterial color={opening.type === 'door' ? '#F2C230' : '#9EC3D6'} transparent opacity={0.45} />
        </mesh>
      ))}
    </group>
  );
}

/** Pereții dintre cameră și cameră (aparat) devin aproape transparenți, ca o casă de păpuși. */
function Wall({ room, wallIndex, height }: { room: Room; wallIndex: number; height: number }) {
  const w = walls(room)[wallIndex];
  const mats = useRef<(THREE.MeshStandardMaterial | null)[]>([]);
  const plan = useApp((s) => s.view === 'plan');
  const T = 0.1;
  const len = w.length * M;
  const mid = new THREE.Vector3(((w.a[0] + w.b[0]) / 2) * M - w.normal[0] * T / 2, height / 2, ((w.a[1] + w.b[1]) / 2) * M - w.normal[1] * T / 2);
  const angle = Math.atan2(-w.dir[1], w.dir[0]);
  const normal = new THREE.Vector3(w.normal[0], 0, w.normal[1]);
  const tmp = new THREE.Vector3();

  useFrame(({ camera }) => {
    const facingAway = tmp.copy(camera.position).sub(mid).dot(normal) < 0;
    const topDown = camera.position.y > 15;
    const hidden = facingAway && !topDown;
    mats.current.forEach((m, i) => {
      if (!m) return;
      m.opacity = hidden ? (i === 0 ? 0.08 : 0) : 1;
      m.depthWrite = !hidden;
    });
  });

  const openings = room.openings.filter((o) => o.wall === wallIndex);
  return (
    <group>
      <mesh position={mid} rotation={[0, angle, 0]} receiveShadow>
        <boxGeometry args={[len + T * 2, height, T]} />
        <meshStandardMaterial ref={(m) => { mats.current[0] = m; }} color={plan ? '#22262A' : '#F4F4F0'} transparent roughness={0.95} />
      </mesh>
      {openings.map((o, oi) => {
        const along = (o.offset + o.width / 2) * M;
        const y = o.type === 'window' ? ((o.sill ?? 900) + o.height / 2) * M : (o.height / 2) * M;
        const pos: [number, number, number] = [
          w.a[0] * M + w.dir[0] * along + w.normal[0] * 0.006,
          y,
          w.a[1] * M + w.dir[1] * along + w.normal[1] * 0.006,
        ];
        return (
          <mesh key={o.id} position={pos} rotation={[0, angle, 0]}>
            <planeGeometry args={[o.width * M, o.height * M]} />
            <meshStandardMaterial ref={(m) => { mats.current[oi + 1] = m; }} transparent color={o.type === 'window' ? '#9EC3D6' : '#8C6E52'} side={THREE.DoubleSide} roughness={0.4} />
          </mesh>
        );
      })}
    </group>
  );
}

function Furniture({ room }: { room: Room }) {
  const modules = useApp((s) => s.modules);
  const options = useApp((s) => s.options);
  const color = colorHex(options.material, options.color);
  return (
    <>
      {modules.map((m) => (
        <ModuleMesh key={m.id} m={m} room={room} others={modules} color={color} />
      ))}
    </>
  );
}

const floorPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

function ModuleMesh({ m, room, others, color }: { m: FurnitureModule; room: Room; others: FurnitureModule[]; color: string }) {
  const selected = useApp((s) => s.selectedId === m.id);
  const controls = useThree((s) => s.controls) as unknown as { enabled: boolean } | null;
  const drag = useRef<{ dx: number; dz: number; start: { x: number; z: number } } | null>(null);
  const problems = problemsFor(m, room, others);
  const bad = problems.length > 0;
  const hit = new THREE.Vector3();

  const onDown = (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation();
    useApp.getState().set({ selectedId: m.id, notice: null });
    if (!e.ray.intersectPlane(floorPlane, hit)) return;
    drag.current = { dx: hit.x / M - m.x, dz: hit.z / M - m.z, start: { x: m.x, z: m.z } };
    (e.target as Element).setPointerCapture(e.pointerId);
    if (controls) controls.enabled = false;
  };
  const onMove = (e: ThreeEvent<PointerEvent>) => {
    if (!drag.current || !e.ray.intersectPlane(floorPlane, hit)) return;
    const raw = { ...m, x: hit.x / M - drag.current.dx, z: hit.z / M - drag.current.dz };
    useApp.getState().updateModule(m.id, snapToWalls(raw, room));
  };
  const onUp = (e: ThreeEvent<PointerEvent>) => {
    if (!drag.current) return;
    (e.target as Element).releasePointerCapture(e.pointerId);
    if (controls) controls.enabled = true;
    const st = useApp.getState();
    const now = st.modules.find((x) => x.id === m.id)!;
    const p = problemsFor(now, room, st.modules);
    if (p.length) {
      st.updateModule(m.id, drag.current.start);
      st.set({ notice: `${m.name} nu încape acolo: ${describeProblem(p[0])}. L-am pus înapoi.` });
    }
    drag.current = null;
  };

  const W = m.w * M, D = m.d * M, H = m.h * M;
  const edge = bad ? RED : selected ? YELLOW : '#3a3d40';

  return (
    <group position={[m.x * M, 0, m.z * M]} rotation={[0, (m.rot * Math.PI) / 180, 0]}>
      <group onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp}
        onPointerOver={() => (document.body.style.cursor = 'grab')} onPointerOut={() => (document.body.style.cursor = '')}>
        <Body m={m} W={W} D={D} H={H} color={color} edge={edge} />
      </group>
      {(selected || bad) && (
        <Html position={[0, H + 0.18, 0]} center zIndexRange={[10, 0]} style={{ pointerEvents: 'none' }}>
          <div className={`dim-tag ${bad ? 'is-bad' : ''}`}>
            {bad ? describeProblem(problems[0]) : `${m.w / 10} × ${m.d / 10} × ${m.h / 10} cm`}
          </div>
        </Html>
      )}
    </group>
  );
}

function Panel({ args, position, color, edge }: { args: [number, number, number]; position: [number, number, number]; color: string; edge: string }) {
  return (
    <mesh position={position} castShadow receiveShadow>
      <boxGeometry args={args} />
      <meshStandardMaterial color={color} roughness={0.7} />
      <Edges color={edge} threshold={15} />
    </mesh>
  );
}

const GAP_COLOR = '#2a2c2e';
const HANDLE = '#8f9499';

function Body({ m, W, D, H, color, edge }: { m: FurnitureModule; W: number; D: number; H: number; color: string; edge: string }) {
  const t = templateById(m.templateId);
  const T = 0.018;

  if (m.templateId === 'pat') {
    return (
      <group>
        <Panel args={[W, H, D]} position={[0, H / 2, 0]} color={color} edge={edge} />
        <mesh position={[0, H + 0.09, 0.05]} castShadow>
          <boxGeometry args={[W - 0.06, 0.18, D - 0.16]} />
          <meshStandardMaterial color="#EDEBE6" roughness={1} />
        </mesh>
        <Panel args={[W, 1.0, 0.06]} position={[0, 0.5, -D / 2 + 0.03]} color={color} edge={edge} />
      </group>
    );
  }
  if (m.templateId === 'birou') {
    return (
      <group>
        <Panel args={[W, T * 1.5, D]} position={[0, H - T * 0.75, 0]} color={color} edge={edge} />
        <Panel args={[T, H - T * 1.5, D]} position={[-W / 2 + T / 2, (H - T * 1.5) / 2, 0]} color={color} edge={edge} />
        <Panel args={[0.42, H - 0.1, D - 0.04]} position={[W / 2 - 0.21, (H - 0.1) / 2 + 0.02, 0]} color={color} edge={edge} />
        {Array.from({ length: t?.drawers ?? 0 }, (_, i) => (
          <mesh key={i} position={[W / 2 - 0.21, 0.12 + i * 0.2, D / 2 - 0.02 + 0.002]}>
            <boxGeometry args={[0.18, 0.012, 0.012]} />
            <meshStandardMaterial color={HANDLE} metalness={0.6} roughness={0.3} />
          </mesh>
        ))}
      </group>
    );
  }

  const doors = t?.doors ?? 0;
  const drawers = t?.drawers ?? 0;
  const shelves = t?.shelves ?? 0;
  const front = D / 2 + 0.001;
  const open = doors === 0 && drawers === 0; // bibliotecă: corp deschis cu polițe
  const drawerH = doors ? 0.18 : (H - 0.1) / Math.max(drawers, 1);

  return (
    <group>
      {open ? (
        <>
          <Panel args={[T, H, D]} position={[-W / 2 + T / 2, H / 2, 0]} color={color} edge={edge} />
          <Panel args={[T, H, D]} position={[W / 2 - T / 2, H / 2, 0]} color={color} edge={edge} />
          <Panel args={[W - 2 * T, T, D]} position={[0, H - T / 2, 0]} color={color} edge={edge} />
          <Panel args={[W - 2 * T, T, D]} position={[0, 0.06, 0]} color={color} edge={edge} />
          <Panel args={[W - 2 * T, H, 0.004]} position={[0, H / 2, -D / 2 + 0.002]} color={color} edge={edge} />
          {Array.from({ length: shelves }, (_, i) => (
            <Panel key={i} args={[W - 2 * T, T, D - 0.02]} position={[0, ((i + 1) * H) / (shelves + 1), 0.01]} color={color} edge={edge} />
          ))}
        </>
      ) : (
        <Panel args={[W, H, D]} position={[0, H / 2, 0]} color={color} edge={edge} />
      )}
      {/* rosturile ușilor și mânerele */}
      {Array.from({ length: Math.max(doors - 1, 0) }, (_, i) => (
        <mesh key={`g${i}`} position={[-W / 2 + ((i + 1) * W) / doors, (H + (drawers ? drawers * drawerH : 0)) / 2, front]}>
          <boxGeometry args={[0.004, H - (drawers ? drawers * drawerH : 0), 0.002]} />
          <meshBasicMaterial color={GAP_COLOR} />
        </mesh>
      ))}
      {Array.from({ length: doors }, (_, i) => {
        const cx = -W / 2 + (i + 0.5) * (W / doors) + (i % 2 === 0 ? W / doors / 2 - 0.05 : -(W / doors / 2 - 0.05));
        return (
          <mesh key={`h${i}`} position={[cx, H * 0.5, front + 0.01]}>
            <boxGeometry args={[0.012, 0.22, 0.012]} />
            <meshStandardMaterial color={HANDLE} metalness={0.6} roughness={0.3} />
          </mesh>
        );
      })}
      {Array.from({ length: drawers }, (_, i) => (
        <group key={`d${i}`}>
          <mesh position={[0, 0.05 + (i + 1) * drawerH, front]}>
            <boxGeometry args={[W, 0.004, 0.002]} />
            <meshBasicMaterial color={GAP_COLOR} />
          </mesh>
          <mesh position={[0, 0.05 + (i + 0.6) * drawerH, front + 0.01]}>
            <boxGeometry args={[Math.min(0.3, W * 0.4), 0.012, 0.012]} />
            <meshStandardMaterial color={HANDLE} metalness={0.6} roughness={0.3} />
          </mesh>
        </group>
      ))}
    </group>
  );
}
