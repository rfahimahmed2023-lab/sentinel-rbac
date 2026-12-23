import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef, useState } from "react";
import { Color, ExtrudeGeometry, type Group, type InstancedMesh, MathUtils, type Mesh, MeshBasicMaterial, MeshStandardMaterial, Object3D, PlaneGeometry, Shape, TorusGeometry } from "three";
import { APERTURE_COLOR, type ApertureProps, type ApertureState, bladeAngle, BLADES, CLAMPS, closedness, FEWER_CLAMPS, FlatAperture, NOTCHES, PIVOT, REACH } from "./aperture";
import { BEAM_LENGTH, BEAM_WIDTH, bifrost } from "./bifrost";
import { champagneGold, machined, satinTitanium, smooth, turnedRing } from "./metal";
import { BEAM_AT, OPEN_AT } from "./fire";
import { RUNES, STROKES } from "./runes";
import Stage from "./stage";

const { clamp, damp, smoothstep } = MathUtils;
const TEETH = 150;
const TICKS = 60;
const WAVE_SECONDS = 0.75;
const COGS = 84;
const NOTCH = (Math.PI * 2) / TICKS;

interface Mood { spin: number; energy: number; scan: number; alarm: number }
const MOOD: Record<ApertureState, Mood> = {
  idle: { spin: 1, energy: 0.95, scan: 0, alarm: 0 },
  checking: { spin: 13, energy: 1.1, scan: 1, alarm: 0 },
  verified: { spin: 1.3, energy: 1.15, scan: 0, alarm: 0 },
  open: { spin: 5, energy: 1.1, scan: 0, alarm: 0 },
  armed: { spin: 0.7, energy: 1.05, scan: 0, alarm: 0 },
  denied: { spin: 0, energy: 0.8, scan: 0, alarm: 1 },
  locked: { spin: 0, energy: 0.65, scan: 0, alarm: 1 },
};

/** The three stages as curves over the seconds since the fire began. */
function fireAt(t: number) {
  const [beam, open] = [BEAM_AT / 1000, OPEN_AT / 1000];
  const fired = smoothstep(t, beam, beam + 0.08);
  return {
    ignite: smoothstep(t, 0, 0.28) * (1 - smoothstep(t, open, open + 0.4)),
    runes: clamp(t / beam, 0, 1),
    head: clamp((t - beam) / 0.2, 0, 1.2) * 1.2,
    tail: clamp((t - open - 0.05) / 0.45, 0, 1) * 1.4,
    surge: fired * (1 - smoothstep(t, open + 0.3, open + 0.9)) * (1 + smoothstep(t, open, open + 0.12) * 0.7),
    flash: smoothstep(t, open + 0.02, open + 0.4) * (1 - smoothstep(t, open + 0.5, open + 1.05)),
    since: Math.max(0, t - beam),
  };
}

function bladeShape() {
  const shape = new Shape();
  shape.moveTo(0.16, 0.1);
  shape.absarc(-PIVOT, 0, PIVOT + 0.16, 0.06, 1.62, false);
  shape.quadraticCurveTo(-1.5, 1.02, -0.98, 0.42);
  shape.quadraticCurveTo(-0.55, -0.1, 0.16, 0.1);
  return new ExtrudeGeometry(shape, { depth: 0.014, bevelEnabled: true, bevelSize: 0.012, bevelThickness: 0.01, bevelSegments: 2, curveSegments: 48 });
}

/**
 * An opened blade swings out past the housing, where a real one would slide inside it. This cuts it off there.
 * All blades share one turn, so one value is enough. Returns that value, and the same one if it is asked twice.
 */
function hideOutside(material: MeshStandardMaterial) {
  const turn = (material.userData.turn ??= { value: 0 }) as { value: number };
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTurn = turn;
    shader.vertexShader = shader.vertexShader.replace("void main() {", `uniform float uTurn;\nvarying vec2 inGate;\nvoid main() {
      inGate = vec2(${PIVOT} + cos(uTurn) * position.x - sin(uTurn) * position.y, sin(uTurn) * position.x + cos(uTurn) * position.y);`);
    shader.fragmentShader = shader.fragmentShader.replace("void main() {", "varying vec2 inGate;\nvoid main() {\n  if (length(inGate) > 1.84) discard;");
  };
  return turn;
}

const RUNE = 0.105;
const RUNE_DIM = new Color("#a9874a");
const RUNE_LIT = new Color("#fff0c4");

/** The strip that the beam is drawn on. It stands upright along the axis of the gate, and the gate stands at an angle, so it is seen from the side. */
const strip = () => new PlaneGeometry(BEAM_LENGTH, BEAM_WIDTH).translate(BEAM_LENGTH / 2, 0, 0).rotateY(-Math.PI / 2);

/** A bracket that holds the rings together. */
function clamp3d() {
  const shape = new Shape();
  const [w, h, cut] = [0.2, 0.17, 0.05];
  shape.moveTo(-w + cut, -h).lineTo(w - cut, -h).lineTo(w, -h + cut).lineTo(w, h - cut).lineTo(w - cut, h).lineTo(-w + cut, h).lineTo(-w, h - cut).lineTo(-w, -h + cut).closePath();
  return new ExtrudeGeometry(shape, { depth: 0.3, bevelEnabled: true, bevelSize: 0.018, bevelThickness: 0.018, bevelSegments: 2 }).translate(0, 0, -0.15);
}

/** A block with cut edges. */
function slab(width: number, height: number, depth: number, cut: number) {
  const [w, h] = [width / 2 - cut, height / 2 - cut];
  const shape = new Shape().moveTo(-w, -h).lineTo(w, -h).lineTo(w, h).lineTo(-w, h).closePath();
  return new ExtrudeGeometry(shape, { depth: depth - 2 * cut, bevelEnabled: true, bevelSize: cut, bevelThickness: cut, bevelSegments: 1 }).translate(0, 0, cut - depth / 2);
}

/** The block that the portal rests in. Its top is cut out to the curve of the ring. */
function cradle() {
  const [reach, radius, depth, cut] = [1.22, 2.38, 0.92, 0.05];
  const drop = Math.sqrt(radius ** 2 - reach ** 2);
  const shape = new Shape();
  shape.moveTo(-1.72, -2.92).lineTo(1.72, -2.92).lineTo(1.72, -2.76).lineTo(1.36, -1.98).lineTo(reach + 0.04, -1.98).lineTo(reach, -drop);
  shape.absarc(0, 0, radius, Math.atan2(-drop, reach), Math.atan2(-drop, -reach), true);
  shape.lineTo(-reach - 0.04, -1.98).lineTo(-1.36, -1.98).lineTo(-1.72, -2.76).closePath();
  return new ExtrudeGeometry(shape, { depth, bevelEnabled: true, bevelSize: cut, bevelThickness: cut, bevelSegments: 1, curveSegments: 40 }).translate(0, 0, -depth / 2);
}

/** Where the cursor is in the window, from -1 to 1. The drawing itself lets every click and movement through. */
function useCursor() {
  const at = useRef({ x: 0, y: 0 });
  useEffect(() => {
    const follow = ({ clientX, clientY }: PointerEvent) => { at.current = { x: (clientX / innerWidth) * 2 - 1, y: 1 - (clientY / innerHeight) * 2 }; };
    window.addEventListener("pointermove", follow, { passive: true });
    return () => window.removeEventListener("pointermove", follow);
  }, []);
  return at;
}

/** The gate itself. Exported on its own so it can be drawn frame by frame. */
export function Gate({ state, charge = 0, warm = false, shot = null, room = 0.1, yaw = 0.42, beam: always = false, mode }: ApertureProps) {
  const { viewport, gl } = useThree();
  const cursor = useCursor();
  const all = useRef<Group>(null!);
  const outer = useRef<Group>(null!);
  const middle = useRef<Group>(null!);
  const blades = useRef<Group>(null!);
  const teeth = useRef<InstancedMesh>(null!);
  const cogs = useRef<InstancedMesh>(null!);
  const ticks = useRef<InstancedMesh>(null!);
  const runes = useRef<InstancedMesh>(null!);
  const beam = useRef<Group>(null!);
  const halo = useRef<Mesh>(null!);
  const wave = useRef<Mesh>(null!);

  const made = useMemo(() => ({
    bezel: turnedRing(2.05, 2.29, 0.2), gold: turnedRing(2, 2.05, 0.26, 0.012), dial: turnedRing(1.74, 1.985, 0.14), blade: bladeShape(),
    strip: strip(), clamp: clamp3d(), bolt: turnedRing(0.028, 0.07, 0.05, 0.01),
    cradle: cradle(), plinth: slab(4.5, 0.24, 2.05, 0.045), inlay: slab(4.2, 0.022, 0.03, 0.004), well: turnedRing(1.36, 1.66, 0.1, 0.03), well2: turnedRing(1.02, 1.24, 0.1, 0.03), well3: turnedRing(0.7, 0.86, 0.1, 0.03),
    disc: turnedRing(0.002, 1.95, 0.15, 0.04).rotateX(-Math.PI / 2), foot: turnedRing(0.002, 1.66, 0.1, 0.03).rotateX(-Math.PI / 2), hoop: new TorusGeometry(1.7, 0.017, 12, 160).rotateX(Math.PI / 2),
    flat: new PlaneGeometry(14, 14).rotateX(-Math.PI / 2), base: smooth("#7b879f", 0.42), dark: smooth("#454c5f", 0.36), glow: new MeshBasicMaterial({ color: "#d8a04c", toneMapped: false }),
    knurl: new MeshStandardMaterial({ color: "#6f7683", metalness: 0.92, roughness: 0.4 }),
    titanium: satinTitanium([10, 1]), steel: machined("#5b6270", { repeat: [8, 1], roughness: 0.32 }),
    champagne: champagneGold([12, 1]), bracket: smooth("#e3c08a", 0.33, "#1d1508"), scratched: champagneGold([1, 1]), champagneFixed: champagneGold([4, 1]), iris: machined("#6d7585", { repeat: [0.7, 1.6], depth: 0.35, roughness: 0.3 }),
  }), []);
  const energy = useMemo(() => bifrost(mode === "portal"), [mode]);
  const turn = useMemo(() => hideOutside(made.iris), [made]);
  useEffect(() => () => {
    for (const thing of Object.values(made)) {
      if (thing instanceof MeshStandardMaterial) { thing.normalMap?.dispose(); thing.roughnessMap?.dispose(); }
      thing.dispose();
    }
    for (const material of [energy.core, energy.flare, energy.beam, energy.halo, energy.wave, energy.floor, energy.plate, energy.shadow]) material.dispose();
  }, [made, energy]);

  useEffect(() => {
    const at = new Object3D();
    for (let i = 0; i < TEETH; i++) {
      const angle = (i / TEETH) * Math.PI * 2;
      at.position.set(2.3 * Math.cos(angle), 2.3 * Math.sin(angle), 0);
      at.rotation.set(0, 0, angle);
      at.updateMatrix();
      teeth.current.setMatrixAt(i, at.matrix);
    }
    for (let i = 0; i < COGS; i++) {
      const angle = (i / COGS) * Math.PI * 2;
      at.position.set(1.735 * Math.cos(angle), 1.735 * Math.sin(angle), 0);
      at.rotation.set(0, 0, angle);
      at.updateMatrix();
      cogs.current.setMatrixAt(i, at.matrix);
    }
    for (let i = 0; i < TICKS; i++) {
      // Clockwise from the top, the way a dial is read.
      const angle = Math.PI / 2 - i * NOTCH;
      at.position.set(2.17 * Math.cos(angle), 2.17 * Math.sin(angle), 0.104);
      at.rotation.set(0, 0, angle);
      at.scale.set(i % 4 ? 0.6 : 1.25, 1, 1);
      at.updateMatrix();
      ticks.current.setMatrixAt(i, at.matrix);
    }
    STROKES.forEach(({ rune, stroke: [x1, y1, x2, y2] }, i) => {
      // The strokes are drawn at the top of the ring and turned into place with their sign.
      const angle = -(rune / RUNES.length) * Math.PI * 2;
      const [x, y] = [((x1 + x2) / 2) * RUNE, 1.863 + ((y1 + y2) / 2) * RUNE];
      at.position.set(x * Math.cos(angle) - y * Math.sin(angle), x * Math.sin(angle) + y * Math.cos(angle), 0.076);
      at.rotation.set(0, 0, angle + Math.atan2(y2 - y1, x2 - x1));
      at.scale.set(Math.hypot(x2 - x1, y2 - y1) * RUNE, 1, 1);
      at.updateMatrix();
      runes.current.setMatrixAt(i, at.matrix);
      runes.current.setColorAt(i, RUNE_DIM);
    });
    at.scale.set(1, 1, 1);
    runes.current.instanceMatrix.needsUpdate = teeth.current.instanceMatrix.needsUpdate = cogs.current.instanceMatrix.needsUpdate = ticks.current.instanceMatrix.needsUpdate = true;
  }, []);

  const lit = Math.min(charge, NOTCHES);
  useEffect(() => {
    // Every fourth mark stands for one character of the 15.
    const color = new Color();
    for (let i = 0; i < TICKS; i++) ticks.current.setColorAt(i, color.set(i % 4 === 0 ? (i / 4 < lit ? "#ffdf9a" : "#7b8494") : i / 4 < lit ? "#8f7a4e" : "#474d58"));
    ticks.current.instanceColor!.needsUpdate = true;
  }, [lit]);

  const now = useRef({ ...MOOD.idle, closed: mode === "portal" ? -1.5 : 0.9, speed: 0, turn: 0, notch: 0, kick: 0, shock: 0, warm: 0, runes: 0, stage: "" });
  const accent = useMemo(() => new Color(APERTURE_COLOR.idle), []);
  const wanted = useMemo(() => new Color(), []);
  useEffect(() => {
    if (state === "verified") now.current.shock = 0.001;
    if (state === "denied" || state === "locked") now.current.kick = 1;
  }, [state]);

  useFrame((_, delta) => {
    const dt = Math.min(delta, 0.05);
    const m = now.current;
    const mood = MOOD[state];
    const u = energy.uniforms;
    const full = lit / NOTCHES;
    // By the clock and not by frames, so a slow device drops pictures instead of falling behind the sign-in.
    const fire = shot ? fireAt((performance.now() - shot.at) / 1000) : null;
    if (m.stage !== (shot?.stage ?? "")) {
      m.stage = shot?.stage ?? "";
      if (m.stage === "beam" || m.stage === "open") m.shock = 0.001;
      if (m.stage === "open") m.kick = 1.6;
    }
    for (const key of ["spin", "scan"] as const) m[key] = damp(m[key], fire ? 6 * Number(key === "spin") : mood[key], 5, dt);
    m.alarm = damp(m.alarm, fire ? 0 : mood.alarm, 16, dt);
    m.warm = damp(m.warm, warm ? 1 : 0, 3, dt);
    m.energy = damp(m.energy, fire ? 1.5 : mood.energy + (state === "idle" ? full * 0.5 : 0), 6, dt);

    // The rings counter-rotate. The notches are added on top and arrive with a mechanical snap.
    m.turn += m.spin * dt;
    m.notch = damp(m.notch, lit * NOTCH, 22, dt);
    outer.current.rotation.z = -m.turn * 0.07 - m.notch;
    middle.current.rotation.z = m.turn * 0.11 + m.notch * 0.5;

    // The blades run on a spring. Shutting is stiff enough to bounce once, like a real shutter.
    const slam = state === "denied" || state === "locked";
    const blast = shot?.stage === "open";
    const [stiffness, drag] = slam && !shot ? [620, 21] : blast ? [170, 15] : shot ? [420, 34] : [70, 15];
    for (let step = 0; step < 2; step++) {
      m.speed += ((closedness(state, lit, shot?.stage, mode) - m.closed) * stiffness - m.speed * drag) * (dt / 2);
      m.closed += m.speed * (dt / 2);
    }
    if (m.closed > 1.02) { m.closed = 1.02; m.speed *= -0.35; }
    turn.value = bladeAngle(m.closed);
    blades.current.visible = m.closed > -1.3;
    for (const one of blades.current.children) one.children[0]!.rotation.z = turn.value;

    // The gate stands at an angle, and turns to face the person it lets in.
    const facing = state === "open" && shot?.stage === "open" ? 0 : yaw;
    m.kick = damp(m.kick, 0, 7, dt);
    all.current.rotation.z = Math.sin(m.kick * 9) * m.kick * 0.035;
    all.current.position.z = -m.kick * 0.18;
    // What stands on a pedestal turns with the cursor, but hardly leans.
    const standing = mode === "portal";
    all.current.rotation.y = damp(all.current.rotation.y, facing + cursor.current.x * (standing ? 0.07 : 0.12), fire ? 7 : 3, dt);
    all.current.rotation.x = damp(all.current.rotation.x, standing ? 0.07 - cursor.current.y * 0.015 : -cursor.current.y * 0.09 - 0.05, 3, dt);
    u.uGlass.value = Number(standing);
    if (!mode) u.uSheath.value.set(7, 0.13);
    energy.plate.uniforms.uYaw!.value = all.current.rotation.y;
    if (m.shock > 0) m.shock = m.shock > 1 ? 0 : m.shock + dt / WAVE_SECONDS;

    // A slow breath while waiting, and a steady warm one while the gate is armed.
    const breath = Math.sin(u.uTime.value * (state === "armed" ? 2.2 : 1.1)) * (state === "armed" ? 0.22 : 0.07);
    u.uTime.value += dt;
    u.uFlow.value += dt * (0.55 + m.energy * 0.6 + m.scan * 1.6 + (fire ? 2.4 : 0));
    u.uEnergy.value = m.energy * (1 + breath);
    u.uScan.value = m.scan;
    u.uAlarm.value = m.alarm;
    u.uWarm.value = m.warm;
    u.uShock.value = m.shock;
    u.uIgnite.value = damp(u.uIgnite.value, fire?.ignite ?? 0, 30, dt);
    u.uSurge.value = fire?.surge ?? 0;
    u.uFlash.value = fire?.flash ?? 0;
    u.uHead.value = fire?.head ?? 0;
    u.uTail.value = fire?.tail ?? 0;
    u.uRest.value = damp(u.uRest.value, always ? 1 : 0, 4, dt);
    gl.getDrawingBufferSize(u.uSize.value);
    beam.current.visible = u.uRest.value > 0.01 || Boolean(fire && fire.since > 0);
    const age = clamp((fire?.since ?? 0) / 0.8, 0, 1);
    wave.current.visible = age > 0;
    // The beam's ring stands beside the gate, as far out as the drawing has room for.
    const [size, aside] = [all.current.scale.x, Math.max(0.7, Math.min(3, viewport.width / 2 / all.current.scale.x - 1.1))];
    halo.current.position.z = damp(halo.current.position.z, (8 * aside) / (8 * Math.sin(yaw) + size * aside * Math.cos(yaw)), 4, dt);
    wave.current.position.z = 0.4 + age * 4.4;
    wave.current.scale.setScalar(0.5 + age * 0.45);
    energy.wave.uniforms.uAge!.value = age;

    // The signs light up one after the other, and all go out together.
    const signs = fire ? Math.round(fire.runes * RUNES.length) : 0;
    if (signs !== m.runes) {
      m.runes = signs;
      STROKES.forEach(({ rune }, i) => runes.current.setColorAt(i, rune < signs ? RUNE_LIT : RUNE_DIM));
      runes.current.instanceColor!.needsUpdate = true;
    }

    accent.lerp(wanted.set(APERTURE_COLOR[state]), 1 - Math.exp(-(slam ? 18 : 6) * dt));
    const gold = made.champagne;
    gold.color.copy(accent);
    gold.emissive.copy(accent);
    gold.emissiveIntensity = 0.1 + full * 0.25 + m.alarm * 0.35 + u.uIgnite.value * 0.6 + (state === "armed" ? 0.15 + breath : 0);
  });

  const clamps = mode ? CLAMPS : FEWER_CLAMPS;
  const [top, bottom] = REACH[mode ?? "free"];
  const fit = Math.min(viewport.width / 4.7, viewport.height / (top - bottom)) / (1 + room);
  const lift = -(top + bottom) / 2 * fit;
  return (
    <>
    {mode === "portal" && <mesh geometry={made.flat} material={energy.floor} position-y={lift - 3.18 * fit} scale={fit} rotation-y={yaw} renderOrder={-2} />}
    {mode === "hero" && (
      <group position-y={lift - 2.9 * fit} scale={fit}>
        <mesh geometry={made.flat} material={energy.shadow} position-y={-0.2} renderOrder={-1} />
        <mesh geometry={made.foot} material={made.champagneFixed} position-y={-0.12} /><mesh geometry={made.disc} material={made.dark} />
        <mesh geometry={made.hoop} material={made.glow} position-y={0.08} />
        <mesh geometry={made.flat} material={energy.plate} position-y={0.082} renderOrder={1} />
      </group>
    )}
    <group ref={all} scale={fit} position-y={lift}>
      {mode === "portal" && (
        <group>
          <mesh geometry={made.cradle} material={made.base} /><mesh geometry={made.plinth} material={made.base} position-y={-3.06} />
          <mesh geometry={made.inlay} material={made.champagneFixed} position={[0, -3.06, 1.025]} />
          {/* Rings that step back into the dark, seen through the glass. */}
          {[made.well, made.well2, made.well3].map((ring, i) => <mesh key={i} geometry={ring} material={made.dark} position-z={-0.75 - i * 0.55} />)}
        </group>
      )}
      <group ref={outer}>
        <mesh geometry={made.bezel} material={made.titanium} />
        <instancedMesh ref={teeth} args={[undefined, undefined, TEETH]} material={made.knurl}><boxGeometry args={[0.055, 0.05, 0.17]} /></instancedMesh>
        <instancedMesh ref={ticks} args={[undefined, undefined, TICKS]}><boxGeometry args={[0.07, 0.014, 0.006]} /><meshBasicMaterial toneMapped={false} /></instancedMesh>
        <mesh geometry={made.gold} material={made.champagne} />
      </group>
      <group ref={middle}>
        <mesh geometry={made.dial} material={made.steel} />
        <instancedMesh ref={cogs} visible={mode === "hero" || mode === "free"} args={[undefined, undefined, COGS]} material={made.champagneFixed}><boxGeometry args={[0.085, 0.066, 0.1]} /></instancedMesh>
        <instancedMesh ref={runes} args={[undefined, undefined, STROKES.length]}><boxGeometry args={[1, 0.013, 0.006]} /><meshBasicMaterial toneMapped={false} /></instancedMesh>
      </group>
      <group ref={blades}>
        {Array.from({ length: BLADES }, (_, i) => (
          <group key={i} rotation-z={(i / BLADES) * Math.PI * 2}>
            {/* A slight tilt, as in a real iris, lets each blade lie over the next all the way round. */}
            <mesh geometry={made.blade} material={made.iris} position={[PIVOT, 0, -0.1]} rotation={[0.05, 0.02, 0]} />
          </group>
        ))}
      </group>
      <mesh position-z={mode === "portal" ? -0.08 : -0.4} material={energy.core}><circleGeometry args={[1.8, 72]} /></mesh>
      <mesh position-z={0.2} material={energy.flare} renderOrder={5}><circleGeometry args={[3.7, 72]} /></mesh>
      {Array.from({ length: clamps }, (_, i) => (
        <group key={i} rotation-z={((i + 0.5) / clamps) * Math.PI * 2}>
          <mesh geometry={made.clamp} material={mode ? made.bracket : made.scratched} position={[2.21, 0, 0]} />
          <mesh geometry={made.bolt} material={made.titanium} position={[2.21, 0, 0.185]} />
        </group>
      ))}
      <group ref={beam} visible={false}>
        <mesh geometry={made.strip} position-z={-0.4} material={energy.beam} renderOrder={6} />
        <mesh ref={halo} position-z={2.6} scale={0.62} material={energy.halo} renderOrder={7}><ringGeometry args={[0.5, 1.15, 96]} /></mesh>
        <mesh ref={wave} material={energy.wave} renderOrder={8}><ringGeometry args={[0.5, 1.15, 96]} /></mesh>
      </group>
    </group>
    </>
  );
}

export default function ApertureScene(props: ApertureProps) {
  const [lost, setLost] = useState(false);
  if (lost) return <FlatAperture {...props} />;
  return <Stage camera={{ position: [0, 0, 8], fov: 38 }} untouched onLost={() => setLost(true)}><Gate {...props} /></Stage>;
}
