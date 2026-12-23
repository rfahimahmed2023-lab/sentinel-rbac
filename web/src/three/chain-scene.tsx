import { useFrame, useThree } from "@react-three/fiber";
import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import {
  AdditiveBlending, BufferGeometry, CanvasTexture, Color, EdgesGeometry, ExtrudeGeometry, type Group, type LineBasicMaterial, type LineLoop, type LineSegments,
  MathUtils, type Mesh, type MeshPhysicalMaterial, ShaderMaterial, Shape, SRGBColorSpace, Vector2, Vector3,
} from "three";
import type { AuditEvent } from "../api/types";
import { BLOCK_COLOR, type ChainBlock, type ChainProps, FlatChain, Hud, placeHud, SWEEP_STEP, sweepEnd } from "./chain";
import Stage from "./stage";

const { damp } = MathUtils;
const RADIUS = 0.6;
const DEPTH = 0.5;
const STEP = 1.62;
const GAP_STEP = 2.5;

const corners = (radius: number) => Array.from({ length: 6 }, (_, i) => new Vector2(radius * Math.sin((i * Math.PI) / 3), radius * Math.cos((i * Math.PI) / 3)));
const outline = (radius: number, z: number) => new BufferGeometry().setFromPoints(corners(radius).map(({ x, y }) => new Vector3(x, y, z)));

const VERTEX = /* glsl */ `
  varying vec2 at;
  void main() { at = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;

/** Three fine strands on one flat strip, with packets of light that travel from the oldest block to the newest. */
const FILAMENT = /* glsl */ `
  precision highp float;
  varying vec2 at;
  uniform float uTime, uStart, uLength, uHot, uLit, uDashed;
  uniform vec3 uColor;
  void main() {
    float along = uStart + at.x * uLength;
    float y = (at.y - 0.5) * 0.7;
    float hold = sin(at.x * 3.14159);
    float light = 0.0;
    for (int i = 0; i < 3; i++) {
      float strand = 0.075 * hold * sin(along * 5.0 + uTime * 0.7 + float(i) * 2.094);
      float away = abs(y - strand);
      float way = fract(along / 3.4 - uTime * 0.32 + float(i) * 0.37);
      float packet = exp(-pow((way - 0.5) * 26.0, 2.0));
      light += exp(-away * 150.0) * (0.38 + uHot * 0.5 + uLit * 0.9) + exp(-away * 24.0) * (0.05 + uHot * 0.14 + uLit * 0.3);
      light += packet * (exp(-away * 70.0) * 1.5 + exp(-away * 16.0) * 0.28);
    }
    if (uDashed > 0.5) light *= smoothstep(0.35, 0.5, abs(fract(along * 3.0) - 0.5) * 2.0);
    vec3 color = mix(uColor, vec3(1.0, 0.97, 0.9), clamp(light - 1.1, 0.0, 0.7)) * light;
    gl_FragColor = vec4(color, 1.0);
    #include <colorspace_fragment>
    gl_FragColor.a = min(max(gl_FragColor.r, max(gl_FragColor.g, gl_FragColor.b)), 1.0);
  }`;

/** The laser: a hard line, a soft body, and a tail over the blocks it has passed. */
const BEAM = /* glsl */ `
  precision highp float;
  varying vec2 at;
  uniform vec3 uColor;
  uniform float uFlare;
  void main() {
    float x = (at.x - 0.75) * 2.4;
    float y = abs(at.y - 0.5) * 2.0;
    float tail = x < 0.0 ? exp(x * 2.6) * 0.3 : 0.0;
    float light = exp(-abs(x) * 130.0) * 1.6 + exp(-abs(x) * 11.0) * 0.5 + tail;
    light *= smoothstep(1.0, 0.55, y) * (1.0 + uFlare);
    gl_FragColor = vec4(mix(uColor, vec3(1.0), clamp(light - 1.0, 0.0, 0.75)) * light, 1.0);
    #include <colorspace_fragment>
    gl_FragColor.a = min(max(gl_FragColor.r, max(gl_FragColor.g, gl_FragColor.b)), 1.0);
  }`;

const glow = (fragmentShader: string, uniforms: ShaderMaterial["uniforms"]) => new ShaderMaterial({
  uniforms, vertexShader: VERTEX, fragmentShader, transparent: true, depthWrite: false, blending: AdditiveBlending, premultipliedAlpha: true,
});

/** The event number, cut into the front face. */
function engraving(text: string) {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 128;
  const context = canvas.getContext("2d")!;
  context.font = `500 ${text.length > 5 ? 50 : 62}px "JetBrains Mono Variable", monospace`;
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.fillStyle = "#fff";
  context.fillText(text, 128, 66);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

/** Where the light is: the last block it reached, and whether it has finished. */
interface Sweep { at: number; end: number; done: boolean }
const seen = (sweep: Sweep, index: number, block: ChainBlock) => (sweep.done || index <= sweep.at ? block.state : "plain");

type Shapes = ReturnType<typeof useShapes>;
function useShapes() {
  const shapes = useMemo(() => {
    const body = new ExtrudeGeometry(new Shape(corners(RADIUS - 0.035)), { depth: DEPTH, bevelEnabled: true, bevelSize: 0.035, bevelThickness: 0.035, bevelSegments: 2 }).translate(0, 0, -DEPTH / 2);
    const face = DEPTH / 2 + 0.037;
    return { body, edges: new EdgesGeometry(body, 25), rim: outline(RADIUS - 0.035, face), inlay: outline(RADIUS * 0.76, face) };
  }, []);
  useEffect(() => () => Object.values(shapes).forEach((shape) => shape.dispose()), [shapes]);
  return shapes;
}

function Monolith({ block, index, x, shapes, sweep, lifted, selected, onSelect, onOver }: {
  block: ChainBlock; index: number; x: number; shapes: Shapes; sweep: Sweep; lifted: boolean; selected: boolean;
  onSelect: (event: AuditEvent) => void; onOver: (index: number | null) => void;
}) {
  const body = useRef<Group>(null!);
  const solid = useRef<Mesh>(null!);
  const rim = useRef<LineLoop>(null!);
  const inlay = useRef<LineLoop>(null!);
  const edges = useRef<LineSegments>(null!);
  const label = useMemo(() => engraving(`#${block.event.sequence}`), [block.event.sequence]);
  useEffect(() => () => label.dispose(), [label]);
  const flash = useRef(0);
  const was = useRef<string>(block.state);
  const color = useMemo(() => new Color(BLOCK_COLOR[block.state]), []); // eslint-disable-line -- starts at the first state, then follows it
  const wanted = useMemo(() => new Color(), []);

  useFrame(({ clock }, delta) => {
    const dt = Math.min(delta, 0.05);
    const state = seen(sweep, index, block);
    if (state !== was.current && (state === "verified" || state === "broken")) flash.current = 1;
    was.current = state;
    flash.current = damp(flash.current, 0, 2.6, dt);
    color.lerp(wanted.set(BLOCK_COLOR[state]), 1 - Math.exp(-12 * dt));
    const active = lifted || selected ? 1 : 0;

    const metal = solid.current.material as MeshPhysicalMaterial;
    metal.emissive.copy(color);
    metal.emissiveIntensity = damp(metal.emissiveIntensity, flash.current * 0.32 + active * 0.07 + (state === "broken" ? 0.12 : 0), 14, dt);
    for (const [line, strength] of [[rim, 0.8], [inlay, 0.34], [edges, 0.16]] as const) {
      const ink = line.current.material as LineBasicMaterial;
      ink.color.copy(color);
      ink.opacity = Math.min(1, strength * (state === "suspect" ? 0.6 : 1) + flash.current * 0.6 + active * 0.35);
    }
    const broken = state === "broken";
    const float = Math.sin(clock.elapsedTime * 0.8 + index * 0.7) * 0.018;
    body.current.position.y = damp(body.current.position.y, (broken ? -0.2 : float) + (lifted ? 0.17 : 0), 11, dt);
    body.current.position.z = damp(body.current.position.z, lifted ? 0.2 : 0, 11, dt);
    body.current.rotation.z = damp(body.current.rotation.z, broken ? 0.16 : 0, 9, dt);
  });

  return (
    <group position-x={x}>
      <group ref={body}>
        <mesh ref={solid} geometry={shapes.body}
          onClick={(event) => { event.stopPropagation(); onSelect(block.event); }}
          onPointerOver={(event) => { event.stopPropagation(); onOver(index); }} onPointerOut={() => onOver(null)}>
          <meshPhysicalMaterial color="#1b1f27" metalness={0.5} roughness={0.42} clearcoat={0.7} clearcoatRoughness={0.3} envMapIntensity={0.75} />
        </mesh>
        <lineLoop ref={rim} geometry={shapes.rim}><lineBasicMaterial transparent toneMapped={false} /></lineLoop>
        <lineLoop ref={inlay} geometry={shapes.inlay}><lineBasicMaterial transparent toneMapped={false} /></lineLoop>
        <lineSegments ref={edges} geometry={shapes.edges}><lineBasicMaterial transparent toneMapped={false} /></lineSegments>
        <mesh position-z={DEPTH / 2 + 0.04}><planeGeometry args={[1.12, 0.56]} /><meshBasicMaterial map={label} transparent depthWrite={false} color="#d9dde4" toneMapped={false} /></mesh>
      </group>
    </group>
  );
}

function Filament({ from, to, index, block, sweep, hot }: { from: number; to: number; index: number; block: ChainBlock; sweep: Sweep; hot: boolean }) {
  const [start, length] = [from + RADIUS * 0.8, to - from - RADIUS * 1.6];
  const material = useMemo(() => glow(FILAMENT, {
    uTime: { value: 0 }, uStart: { value: start }, uLength: { value: length }, uHot: { value: 0 }, uLit: { value: 0 }, uDashed: { value: block.gap ? 1 : 0 }, uColor: { value: new Color(BLOCK_COLOR.plain) },
  }), [start, length, block.gap]);
  useEffect(() => () => material.dispose(), [material]);
  const wanted = useMemo(() => new Color(), []);

  useFrame(({ clock }, delta) => {
    const dt = Math.min(delta, 0.05);
    const u = material.uniforms;
    const state = seen(sweep, index, block);
    u.uTime!.value = clock.elapsedTime;
    u.uHot!.value = damp(u.uHot!.value, hot ? 1 : 0, 10, dt);
    // Brightest while the light is on this stretch.
    u.uLit!.value = damp(u.uLit!.value, !sweep.done && Math.abs(sweep.at - index + 0.5) < 0.7 ? 1 : 0, 5, dt);
    u.uColor!.value.lerp(wanted.set(BLOCK_COLOR[state]), 1 - Math.exp(-10 * dt));
  });
  return <mesh position={[start + length / 2, 0, 0]} material={material}><planeGeometry args={[length, 0.7]} /></mesh>;
}

/** The ledger itself. Exported on its own so it can be drawn frame by frame. */
export function Spine({ blocks, checking, run, selected, onSelect, hud, onNear }: ChainProps & { hud: RefObject<HTMLDivElement | null>; onNear: (event: AuditEvent | null) => void }) {
  const { viewport, camera, size, gl } = useThree();
  const all = useRef<Group>(null!);
  const row = useRef<Group>(null!);
  const beam = useRef<Mesh>(null!);
  const shapes = useShapes();
  const [over, setOver] = useState<number | null>(null);
  const laser = useMemo(() => glow(BEAM, { uColor: { value: new Color(BLOCK_COLOR.verified) }, uFlare: { value: 0 } }), []);
  useEffect(() => () => laser.dispose(), [laser]);

  const sweep = useMemo<Sweep>(() => ({ at: -1, end: 0, done: true }), []);
  const hold = useRef(0);
  const end = sweepEnd(blocks);
  useEffect(() => { sweep.end = end; }, [sweep, end]);
  useEffect(() => { if (run) { sweep.at = -0.8; sweep.done = false; hold.current = 0; } }, [sweep, run]);

  const places = useMemo(() => {
    let x = 0;
    return blocks.map(({ gap }, i) => (x += i === 0 ? 0 : gap ? GAP_STEP : STEP));
  }, [blocks]);
  const length = places.at(-1) ?? 0;
  const scale = Math.min(viewport.width / (length + 3), viewport.height / 2.5);
  const point = useMemo(() => new Vector3(), []);

  function near(index: number | null) {
    setOver(index);
    onNear(index === null ? null : blocks[index]!.event);
    gl.domElement.style.cursor = index === null ? "" : "pointer";
  }

  useFrame(({ clock, pointer }, delta) => {
    const dt = Math.min(delta, 0.05);
    const uniforms = laser.uniforms;
    if (!sweep.done) {
      const stopsAt = sweep.end < blocks.length ? sweep.end : blocks.length - 0.2;
      sweep.at = Math.min(stopsAt, sweep.at + dt / SWEEP_STEP);
      if (sweep.at >= stopsAt) {
        // On a broken block the light stays, turns crimson and flares before it goes out.
        hold.current += dt;
        if (hold.current > (sweep.end < blocks.length ? 0.7 : 0.12)) sweep.done = true;
      }
    }
    const halted = !sweep.done && sweep.end < blocks.length && sweep.at >= sweep.end;
    const at = checking ? ((Math.sin(clock.elapsedTime * 3) + 1) / 2) * (blocks.length - 1) : sweep.at;
    const low = Math.max(0, Math.min(blocks.length - 1, Math.floor(at)));
    const high = Math.min(blocks.length - 1, low + 1);
    beam.current.visible = checking || !sweep.done;
    beam.current.position.x = MathUtils.lerp(places[low] ?? 0, places[high] ?? 0, Math.max(0, at - low)) + (at < 0 ? at * STEP : at > blocks.length - 1 ? (at - blocks.length + 1) * STEP : 0) - 0.6;
    uniforms.uColor!.value.set(checking ? "#D8BC82" : halted ? BLOCK_COLOR.broken : BLOCK_COLOR.verified);
    uniforms.uFlare!.value = halted ? 1.6 * Math.sin((hold.current / 0.7) * Math.PI) : 0;

    all.current.rotation.y = damp(all.current.rotation.y, pointer.x * 0.08 - 0.1, 3, dt);
    all.current.rotation.x = damp(all.current.rotation.x, 0.2 - pointer.y * 0.08, 3, dt);

    if (over !== null && hud.current && places[over] !== undefined) {
      point.set(places[over], RADIUS + 0.24, 0);
      row.current.localToWorld(point).project(camera);
      placeHud(hud.current, ((point.x + 1) / 2) * size.width, ((1 - point.y) / 2) * size.height);
    }
  });

  return (
    <group ref={all} scale={scale}>
      <group ref={row} position-x={-length / 2 - 0.35}>
        {blocks.map((block, index) => (
          <group key={block.event.id}>
            {index > 0 && <Filament {...{ block, index, sweep }} from={places[index - 1]!} to={places[index]!} hot={over === index || over === index - 1} />}
            <Monolith {...{ block, index, shapes, sweep, onSelect }} x={places[index]!} lifted={over === index} selected={selected === block.event.sequence} onOver={near} />
          </group>
        ))}
        <mesh ref={beam} material={laser} position-z={0.45} renderOrder={5}><planeGeometry args={[2.4, 2.3]} /></mesh>
      </group>
    </group>
  );
}

export default function ChainScene(props: ChainProps) {
  const [lost, setLost] = useState(false);
  const [near, setNear] = useState<AuditEvent | null>(null);
  const hud = useRef<HTMLDivElement>(null);
  if (lost) return <FlatChain {...props} />;
  return (
    <>
      <Stage camera={{ position: [0, 0, 16], fov: 17 }} onLost={() => setLost(true)}><Spine {...props} hud={hud} onNear={setNear} /></Stage>
      <Hud box={hud} event={near} />
    </>
  );
}
