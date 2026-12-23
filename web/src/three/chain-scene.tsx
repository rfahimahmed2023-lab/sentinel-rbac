import { useFrame, useThree } from "@react-three/fiber";
import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import {
  BufferAttribute, CatmullRomCurve3, Color, DoubleSide, type Group, MathUtils, type Mesh, type MeshPhysicalMaterial, ShaderMaterial, SphereGeometry, TubeGeometry, Vector2, Vector3,
} from "three";
import type { AuditEvent } from "../api/types";
import { BLOCK_COLOR, type ChainBlock, type ChainProps, CoreLabel, coreName, FlatChain, Hud, placeHud, SWEEP_STEP, sweepEnd } from "./chain";
import { champagneGold, opticalGlass, satinTitanium, turnedRing } from "./metal";
import Stage from "./stage";

const { damp } = MathUtils;
const GLASS = 0.46;
/** How far the outer ring reaches from the middle of a core. */
const REACH = 0.7;
const STEP = 1.64;
const GAP_STEP = 2.3;
/** The cores that are not selected fade to this. */
export const DIMMED = 0.35;

const TUBE_VERTEX = /* glsl */ `
  attribute float gap;
  varying float along;
  varying float dashed;
  varying float facing;
  uniform float uCount;
  void main() {
    along = uv.x * (uCount - 1.0);
    dashed = gap;
    facing = abs(normalize(normalMatrix * normal).z);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }`;

/** One thread through every core, cyan at the oldest and champagne at the newest. Quiet packets of light travel along it. */
const TUBE = /* glsl */ `
  precision highp float;
  varying float along, dashed, facing;
  uniform float uTime, uAt, uCount, uBroken, uShown;
  uniform vec3 uFrom, uTo, uDead;
  void main() {
    vec3 color = mix(uFrom, uTo, along / max(1.0, uCount - 1.0));
    float packet = exp(-pow((fract(along * 0.34 - uTime * 0.16) - 0.5) * 15.0, 2.0));
    float behind = uAt - along;
    float wave = behind > 0.0 ? exp(-behind * 1.5) : exp(behind * 9.0);
    color = mix(color, uDead, smoothstep(uBroken - 0.05, uBroken + 0.02, along) * 0.85);
    color = mix(color, vec3(1.0), clamp(packet * 0.5 * step(along, uBroken) + wave * 0.75, 0.0, 0.85));
    float line = dashed > 0.5 ? smoothstep(0.3, 0.42, abs(fract(along * 13.0) - 0.5) * 2.0) * 0.75 : 1.0;
    gl_FragColor = vec4(color * (0.78 + facing * 0.3), line * uShown);
    #include <colorspace_fragment>
  }`;

/** The light that runs along the thread: a white point in a soft ball of colour. */
const SPARK = /* glsl */ `
  precision highp float;
  varying vec2 at;
  uniform vec3 uColor;
  uniform float uFlare;
  void main() {
    float r = length(at - 0.5) * 2.0;
    float heart = exp(-r * r * 90.0);
    float glow = exp(-r * 4.2) * (0.75 + uFlare) * (1.0 - smoothstep(0.7, 1.0, r));
    gl_FragColor = vec4(mix(uColor, vec3(1.0), heart), clamp(heart + glow, 0.0, 1.0));
    #include <colorspace_fragment>
  }`;

/** Where the light is: the last core it reached, and whether it has finished. */
interface Sweep { at: number; end: number; done: boolean }
const seen = (sweep: Sweep, index: number, block: ChainBlock) => (sweep.done || index <= sweep.at ? block.state : "plain");

type Shapes = ReturnType<typeof useShapes>;
function useShapes() {
  const shapes = useMemo(() => ({
    glass: new SphereGeometry(GLASS, 40, 28), heart: new SphereGeometry(0.215, 36, 24),
    inner: turnedRing(0.52, 0.58, 0.085, 0.014, 88), outer: turnedRing(0.635, REACH, 0.06, 0.014, 96),
    // The glass in eight pieces, for a core that has broken.
    shards: Array.from({ length: 8 }, (_, i) => new SphereGeometry(GLASS, 10, 10, ((i % 4) * Math.PI) / 2, Math.PI / 2, i < 4 ? 0 : Math.PI / 2, Math.PI / 2)),
  }), []);
  useEffect(() => () => [shapes.glass, shapes.heart, shapes.inner, shapes.outer, ...shapes.shards].forEach((shape) => shape.dispose()), [shapes]);
  return shapes;
}
/** Which way each eighth of the glass flies, matching the order in which three.js builds a sphere. */
const AWAY = Array.from({ length: 8 }, (_, i) => {
  const [turn, tilt] = [((i % 4) + 0.5) * (Math.PI / 2), i < 4 ? Math.PI / 4 : (3 * Math.PI) / 4];
  return new Vector3(-Math.cos(turn) * Math.sin(tilt), Math.cos(tilt), Math.sin(turn) * Math.sin(tilt));
});

type Metals = Record<"titanium" | "gold" | "heart", MeshPhysicalMaterial>;

function Core({ block, index, place, shapes, metals, sweep, over, selected, dimmed, onSelect, onOver }: {
  block: ChainBlock; index: number; place: Vector3; shapes: Shapes; metals: Metals; sweep: Sweep; over: boolean; selected: boolean; dimmed: boolean;
  onSelect: (event: AuditEvent) => void; onOver: (index: number | null) => void;
}) {
  const body = useRef<Group>(null!);
  const inner = useRef<Group>(null!);
  const outer = useRef<Group>(null!);
  const whole = useRef<Mesh>(null!);
  const pieces = useRef<Group>(null!);
  // Each core fades and glows by itself, so it has its own copies. They share their textures and shaders.
  const own = useMemo(() => {
    const solid = (metal: MeshPhysicalMaterial) => Object.assign(metal.clone(), { transparent: true });
    return { inner: solid(metals.titanium), outer: solid(metals.gold), heart: solid(metals.heart), glass: opticalGlass(), shard: Object.assign(opticalGlass(), { side: DoubleSide }) };
  }, [metals]);
  useEffect(() => () => Object.values(own).forEach((material) => material.dispose()), [own]);
  const m = useRef({ flash: 0, crack: 0, shown: 1, speed: 1, turn: index * 1.7, was: block.state as string }).current;
  const color = useMemo(() => new Color(BLOCK_COLOR[block.state]), []); // eslint-disable-line -- starts at the first state, then follows it
  const wanted = useMemo(() => new Color(), []);

  useFrame(({ clock }, delta) => {
    const dt = Math.min(delta, 0.05);
    const state = seen(sweep, index, block);
    const broken = state === "broken";
    if (state !== m.was && (state === "verified" || broken)) m.flash = 1;
    m.was = state;
    m.flash = damp(m.flash, 0, 2.4, dt);
    m.crack = damp(m.crack, broken ? 1 : 0, broken ? 5 : 8, dt);
    m.shown = damp(m.shown, dimmed ? DIMMED : state === "suspect" ? 0.7 : 1, 7, dt);
    m.speed = damp(m.speed, broken ? 0 : selected ? 0.18 : 1, 5, dt);
    m.turn += dt * m.speed;
    color.lerp(wanted.set(BLOCK_COLOR[state]), 1 - Math.exp(-10 * dt));

    // Two rings that turn against each other. In a broken core they stop, knocked off their axes.
    inner.current.rotation.set(0.55 + Math.sin(m.turn * 0.5) * 0.3 + m.crack * 0.8, m.turn * 0.75, m.crack * 0.5);
    outer.current.rotation.set(-0.35 - m.crack * 0.65, -m.turn * 0.5 + 0.5, 0.35 + m.crack * 0.9);

    const lit = state === "plain" ? 0 : state === "suspect" ? 0 : 1;
    own.heart.emissive.copy(color);
    own.heart.emissiveIntensity = 0.16 + lit * (broken ? 0.6 : 0.2) + m.flash * 0.9;
    own.outer.emissive.copy(color);
    own.outer.emissiveIntensity = m.crack * 0.35 + m.flash * 0.25;
    own.glass.color.set("#dfeaff").lerp(color, lit * 0.55);
    own.glass.emissive.copy(color);
    own.glass.emissiveIntensity = lit * 0.16 + m.flash * 0.5;
    own.shard.color.copy(color);
    own.shard.emissive.copy(color);
    own.shard.emissiveIntensity = 0.35 + m.flash * 0.6;
    for (const solid of [own.inner, own.outer, own.heart]) solid.opacity = m.shown;
    own.glass.opacity = (0.24 + m.flash * 0.2) * m.shown;
    own.shard.opacity = 0.58 * m.shown;
    whole.current.visible = m.crack < 0.04;
    pieces.current.visible = !whole.current.visible;
    pieces.current.children.forEach((piece, i) => {
      piece.position.copy(AWAY[i]!).multiplyScalar(m.crack * (0.13 + (i % 3) * 0.05));
      piece.rotation.set(m.crack * 0.12 * (i % 2 ? 1 : -1), 0, m.crack * 0.1 * (i % 3 ? 1 : -1));
    });

    const float = broken ? -0.05 : Math.sin(clock.elapsedTime * 0.7 + index * 0.8) * 0.03;
    body.current.position.set(place.x, damp(body.current.position.y, place.y + float + (over && !selected ? 0.08 : 0), 9, dt), damp(body.current.position.z, place.z + (selected ? 1.9 : over ? 0.3 : 0), 5, dt));
    body.current.scale.setScalar(damp(body.current.scale.x, selected ? 1.22 : 1, 5, dt));
  });

  return (
    <group ref={body} position={place}>
      <group ref={inner}><mesh geometry={shapes.inner} material={own.inner} /></group>
      <group ref={outer}><mesh geometry={shapes.outer} material={own.outer} /></group>
      <mesh geometry={shapes.heart} material={own.heart} />
      <mesh ref={whole} geometry={shapes.glass} material={own.glass} renderOrder={3} />
      <group ref={pieces} visible={false}>{shapes.shards.map((shard, i) => <mesh key={i} geometry={shard} material={own.shard} renderOrder={3} />)}</group>
      {/* Catches the cursor for the whole core, holes in the rings included. */}
      <mesh onClick={(event) => { event.stopPropagation(); onSelect(block.event); }}
        onPointerOver={(event) => { event.stopPropagation(); onOver(index); }} onPointerOut={() => onOver(null)}>
        <sphereGeometry args={[REACH, 12, 8]} /><meshBasicMaterial transparent opacity={0} depthWrite={false} colorWrite={false} />
      </mesh>
    </group>
  );
}

/** The thread. It is bent through the middle of every core, and its position along the way counts in cores. */
function threadThrough(places: Vector3[], blocks: ChainBlock[]) {
  const curve = new CatmullRomCurve3(places, false, "catmullrom", 0.5);
  curve.getPointAt = curve.getPoint.bind(curve);
  curve.getTangentAt = curve.getTangent.bind(curve);
  const tube = new TubeGeometry(curve, (places.length - 1) * 24, 0.02, 8);
  const uv = tube.getAttribute("uv");
  tube.setAttribute("gap", new BufferAttribute(Float32Array.from({ length: uv.count }, (_, i) => {
    const along = uv.getX(i) * (places.length - 1);
    const to = Math.min(places.length - 1, Math.ceil(along - 1e-4));
    return blocks[to]?.gap && Math.abs(along - Math.round(along)) > 0.2 ? 1 : 0;
  }), 1));
  return { curve, tube };
}

/** The chain itself. Exported on its own so it can be drawn frame by frame. */
export function Spine({ blocks, checking, run, selected, onSelect, hud, labels, onNear }: ChainProps & {
  hud: RefObject<HTMLDivElement | null>; labels: RefObject<HTMLOListElement | null>; onNear: (event: AuditEvent | null) => void;
}) {
  const { viewport, camera, size, gl } = useThree();
  const all = useRef<Group>(null!);
  const row = useRef<Group>(null!);
  const spark = useRef<Mesh>(null!);
  const shapes = useShapes();
  const [over, setOver] = useState<number | null>(null);
  const metals = useMemo<Metals>(() => ({ titanium: satinTitanium([6, 1]), gold: champagneGold([6, 1]), heart: Object.assign(champagneGold([1, 1]), { roughness: 0.38, normalScale: new Vector2(0.1, 0.1) }) }), []);
  useEffect(() => () => Object.values(metals).forEach((metal) => { metal.normalMap?.dispose(); metal.roughnessMap?.dispose(); metal.dispose(); }), [metals]);

  const sweep = useMemo<Sweep>(() => ({ at: -1, end: 0, done: true }), []);
  const hold = useRef(0);
  const end = sweepEnd(blocks);
  useEffect(() => { sweep.end = end; }, [sweep, end]);
  useEffect(() => { if (run) { sweep.at = -0.8; sweep.done = false; hold.current = 0; } }, [sweep, run]);

  // A long wave: up and down, and towards the viewer and back.
  const shape = blocks.map(({ gap }) => (gap ? 1 : 0)).join("");
  const { places, curve, tube, length } = useMemo(() => {
    let x = 0;
    const xs = blocks.map(({ gap }, i) => (x += i === 0 ? 0 : gap ? GAP_STEP : STEP));
    const places = xs.map((at) => { const t = x ? (at / x) * Math.PI * 2 : 0; return new Vector3(at - x / 2, Math.sin(t - 0.5) * 0.3, Math.cos(t + 0.3) * 0.7); });
    return { places, length: x, ...(places.length > 1 ? threadThrough(places, blocks) : { curve: null, tube: null }) };
  }, [shape]); // eslint-disable-line -- only the number of cores and their gaps shape it
  useEffect(() => () => tube?.dispose(), [tube]);
  const thread = useMemo(() => new ShaderMaterial({
    vertexShader: TUBE_VERTEX, fragmentShader: TUBE, transparent: true,
    uniforms: {
      uTime: { value: 0 }, uAt: { value: -9 }, uCount: { value: 2 }, uBroken: { value: 99 }, uShown: { value: 1 },
      uFrom: { value: new Color("#16b8cc") }, uTo: { value: new Color("#c89b4b") }, uDead: { value: new Color("#7f8794") },
    },
  }), []);
  const light = useMemo(() => new ShaderMaterial({
    vertexShader: "varying vec2 at; void main() { at = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
    fragmentShader: SPARK, transparent: true, depthWrite: false, depthTest: false, uniforms: { uColor: { value: new Color() }, uFlare: { value: 0 } },
  }), []);
  useEffect(() => () => { thread.dispose(); light.dispose(); }, [thread, light]);

  const scale = Math.min(viewport.width / (length + 2.6), viewport.height / 3.1);
  const focus = blocks.findIndex(({ event }) => event.sequence === selected);
  const point = useMemo(() => new Vector3(), []);

  function near(index: number | null) {
    setOver(index);
    onNear(index === null ? null : blocks[index]!.event);
    gl.domElement.style.cursor = index === null ? "" : "pointer";
  }

  useFrame(({ clock, pointer }, delta) => {
    const dt = Math.min(delta, 0.05);
    if (!sweep.done) {
      const stopsAt = sweep.end < blocks.length ? sweep.end : blocks.length - 0.2;
      sweep.at = Math.min(stopsAt, sweep.at + dt / SWEEP_STEP);
      if (sweep.at >= stopsAt) {
        // At a broken core the light stays, turns crimson and flares before it goes out.
        hold.current += dt;
        if (hold.current > (sweep.end < blocks.length ? 0.7 : 0.12)) sweep.done = true;
      }
    }
    const halted = !sweep.done && sweep.end < blocks.length && sweep.at >= sweep.end;
    const at = checking ? ((Math.sin(clock.elapsedTime * 3) + 1) / 2) * (blocks.length - 1) : sweep.at;
    const running = checking || !sweep.done;
    const u = thread.uniforms;
    u.uTime!.value = clock.elapsedTime;
    u.uCount!.value = places.length;
    u.uAt!.value = running ? at : -9;
    u.uBroken!.value = sweep.end < blocks.length && (sweep.done || halted) ? sweep.end : 99;
    u.uShown!.value = damp(u.uShown!.value, focus >= 0 ? DIMMED + 0.1 : 1, 7, dt);
    spark.current.visible = running && Boolean(curve);
    if (curve) curve.getPoint(MathUtils.clamp(at / (places.length - 1), 0, 1), spark.current.position);
    light.uniforms.uColor!.value.set(halted ? BLOCK_COLOR.broken : "#16b8cc");
    light.uniforms.uFlare!.value = halted ? 1.4 * Math.sin((hold.current / 0.7) * Math.PI) : 0;

    all.current.rotation.y = damp(all.current.rotation.y, pointer.x * 0.05, 3, dt);
    all.current.rotation.x = damp(all.current.rotation.x, 0.06 - pointer.y * 0.04, 3, dt);
    // The proof drawer covers the right side, so the selected core moves out from under it.
    const x = focus >= 0 ? places[focus]!.x * scale : 0;
    row.current.position.x = damp(row.current.position.x, focus >= 0 && x > -viewport.width * 0.14 ? (-viewport.width * 0.14 - x) / scale : 0, 5, dt);

    row.current.updateWorldMatrix(true, false);
    places.forEach((place, i) => {
      const label = labels.current?.children[i] as HTMLElement | undefined;
      if (!label) return;
      point.copy(place).setY(place.y - REACH - 0.2 - (i === focus ? 0.12 : 0)).setZ(place.z + (i === focus ? 1.9 : 0));
      row.current.localToWorld(point).project(camera);
      label.style.transform = `translate(${(((point.x + 1) / 2) * size.width).toFixed(1)}px, ${(((1 - point.y) / 2) * size.height).toFixed(1)}px) translateX(-50%)`;
    });
    if (over !== null && hud.current && places[over]) {
      point.copy(places[over]).setY(places[over].y + REACH + 0.1);
      row.current.localToWorld(point).project(camera);
      placeHud(hud.current, ((point.x + 1) / 2) * size.width, ((1 - point.y) / 2) * size.height);
    }
  });

  return (
    <group ref={all} scale={scale} position-y={viewport.height * 0.04}>
      <group ref={row}>
        {tube && <mesh geometry={tube} material={thread} renderOrder={1} />}
        {places.map((place, index) => {
          const block = blocks[index]!;
          return <Core key={block.event.id} {...{ block, index, place, shapes, metals, sweep, onSelect }} over={over === index} selected={focus === index} dimmed={focus >= 0 && focus !== index} onOver={near} />;
        })}
        <mesh ref={spark} material={light} renderOrder={6} visible={false}><planeGeometry args={[1.5, 1.5]} /></mesh>
      </group>
    </group>
  );
}

export default function ChainScene(props: ChainProps) {
  const [lost, setLost] = useState(false);
  const [near, setNear] = useState<AuditEvent | null>(null);
  const hud = useRef<HTMLDivElement>(null);
  const labels = useRef<HTMLOListElement>(null);
  if (lost) return <FlatChain {...props} />;
  const focused = props.blocks.some(({ event }) => event.sequence === props.selected);
  return (
    <>
      <Stage camera={{ position: [0, 0, 16], fov: 17 }} onLost={() => setLost(true)}><Spine {...props} hud={hud} labels={labels} onNear={setNear} /></Stage>
      <ol ref={labels} aria-label="Ledger, oldest first" data-live>
        {props.blocks.map(({ event, state }) => (
          <li key={event.id} className="absolute top-0 left-0">
            <button type="button" onClick={() => props.onSelect(event)} aria-label={coreName(event, state)} data-state={state}
              className={`rounded-control px-1 py-1 text-center transition-opacity duration-300 hover:bg-hover ${focused && event.sequence !== props.selected ? "opacity-55" : ""}`}><CoreLabel event={event} state={state} /></button>
          </li>
        ))}
      </ol>
      <Hud box={hud} event={near} />
    </>
  );
}
