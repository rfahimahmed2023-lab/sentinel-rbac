import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef, useState } from "react";
import { BufferAttribute, BufferGeometry, Color, CylinderGeometry, ExtrudeGeometry, type Group, type InstancedMesh, MathUtils, type Mesh, MeshStandardMaterial, Object3D, Shape } from "three";
import { APERTURE_COLOR, type ApertureProps, type ApertureState, bladeAngle, BLADES, closedness, FlatAperture, NOTCHES, PIVOT } from "./aperture";
import { bifrost } from "./bifrost";
import { machined, turnedRing } from "./metal";
import { BEAM_AT, OPEN_AT } from "./fire";
import { RUNES, STROKES } from "./runes";
import Stage from "./stage";

const { clamp, damp, smoothstep } = MathUtils;
const TEETH = 150;
const TICKS = 60;
const WAVE_SECONDS = 0.75;
const BEAM_LENGTH = 6.4;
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
    spark: Math.max(0, t - beam),
    // The gate turns aside so that the beam is seen from the side, and faces the viewer again as it opens.
    yaw: smoothstep(t, 0, beam) * (1 - smoothstep(t, open, open + 0.35)),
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
 * All blades share one turn, so one value is enough. Returns that value.
 */
function hideOutside(material: MeshStandardMaterial) {
  const turn = { value: 0 };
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

/** An open cone along the z axis, from the middle of the gate outward. */
const along = (near: number, far: number) => new CylinderGeometry(far, near, BEAM_LENGTH, 72, 1, true).rotateX(Math.PI / 2).translate(0, 0, BEAM_LENGTH / 2);

/** Where each spark starts and how it flies. The shader does the rest. */
function sparkCloud(count = 260) {
  const seeds = Float32Array.from({ length: count * 4 }, () => Math.random());
  return new BufferGeometry().setAttribute("position", new BufferAttribute(new Float32Array(count * 3), 3)).setAttribute("seed", new BufferAttribute(seeds, 4));
}

/** The gate itself. Exported on its own so it can be drawn frame by frame. */
export function Gate({ state, charge = 0, warm = false, shot = null, room = 0.1 }: ApertureProps) {
  const { viewport, pointer, gl } = useThree();
  const all = useRef<Group>(null!);
  const outer = useRef<Group>(null!);
  const middle = useRef<Group>(null!);
  const blades = useRef<Group>(null!);
  const teeth = useRef<InstancedMesh>(null!);
  const ticks = useRef<InstancedMesh>(null!);
  const runes = useRef<InstancedMesh>(null!);
  const beam = useRef<Group>(null!);
  const waves = useRef<(Mesh | null)[]>([]);

  const made = useMemo(() => ({
    bezel: turnedRing(2.05, 2.29, 0.2), gold: turnedRing(2, 2.05, 0.26, 0.012), dial: turnedRing(1.74, 1.985, 0.14), blade: bladeShape(),
    cone: along(0.34, 1.35), heartCone: along(0.12, 0.42), sparks: sparkCloud(),
    knurl: new MeshStandardMaterial({ color: "#3a3f4a", metalness: 0.92, roughness: 0.42 }),
    titanium: machined("#6b7280", { repeat: [10, 1] }), steel: machined("#454b58", { repeat: [8, 1] }),
    champagne: machined(APERTURE_COLOR.idle, { repeat: [12, 1], depth: 0.3 }), obsidian: machined("#4b5262", { repeat: [0.7, 1.6], depth: 0.35, roughness: 0.3 }),
  }), []);
  const energy = useMemo(bifrost, []);
  const turn = useMemo(() => hideOutside(made.obsidian), [made]);
  useEffect(() => () => {
    for (const thing of Object.values(made)) {
      if (thing instanceof MeshStandardMaterial) { thing.normalMap?.dispose(); thing.roughnessMap?.dispose(); }
      thing.dispose();
    }
    for (const material of [energy.core, energy.flare, energy.beam, energy.heart, energy.sparks, ...energy.rings]) material.dispose();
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
    runes.current.instanceMatrix.needsUpdate = teeth.current.instanceMatrix.needsUpdate = ticks.current.instanceMatrix.needsUpdate = true;
  }, []);

  const lit = Math.min(charge, NOTCHES);
  useEffect(() => {
    // Every fourth mark stands for one character of the 15.
    const color = new Color();
    for (let i = 0; i < TICKS; i++) ticks.current.setColorAt(i, color.set(i % 4 === 0 ? (i / 4 < lit ? "#ffdf9a" : "#7b8494") : i / 4 < lit ? "#8f7a4e" : "#474d58"));
    ticks.current.instanceColor!.needsUpdate = true;
  }, [lit]);

  const now = useRef({ ...MOOD.idle, closed: 0.9, speed: 0, turn: 0, notch: 0, kick: 0, shock: 0, warm: 0, runes: 0, stage: "" });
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
      m.speed += ((closedness(state, lit, shot?.stage) - m.closed) * stiffness - m.speed * drag) * (dt / 2);
      m.closed += m.speed * (dt / 2);
    }
    if (m.closed > 1.02) { m.closed = 1.02; m.speed *= -0.35; }
    turn.value = bladeAngle(m.closed);
    for (const one of blades.current.children) one.children[0]!.rotation.z = turn.value;

    m.kick = damp(m.kick, 0, 7, dt);
    all.current.rotation.z = Math.sin(m.kick * 9) * m.kick * 0.035;
    all.current.position.z = -m.kick * 0.18;
    all.current.rotation.y = damp(all.current.rotation.y, pointer.x * 0.24 - 0.1 - (fire?.yaw ?? 0) * 0.62, fire ? 9 : 3, dt);
    all.current.rotation.x = damp(all.current.rotation.x, -pointer.y * 0.18 - 0.08 + (fire?.yaw ?? 0) * 0.2, fire ? 9 : 3, dt);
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
    u.uSpark.value = fire?.spark ?? 0;
    gl.getDrawingBufferSize(u.uSize.value);
    u.uScale.value = u.uSize.value.y * 1.45;
    beam.current.visible = Boolean(fire && fire.spark > 0);
    waves.current.forEach((wave, i) => {
      const age = clamp(((fire?.spark ?? 0) - i * 0.12) / 0.62, 0, 1);
      wave!.position.z = 0.3 + age * 4.4;
      wave!.scale.setScalar(0.5 + age * 1.7);
      energy.rings[i]!.uniforms.uAge!.value = age;
    });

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

  const fit = Math.min(viewport.width, viewport.height) / (4.7 * (1 + room));
  return (
    <group ref={all} scale={fit}>
      <group ref={outer}>
        <mesh geometry={made.bezel} material={made.titanium} />
        <instancedMesh ref={teeth} args={[undefined, undefined, TEETH]} material={made.knurl}><boxGeometry args={[0.055, 0.05, 0.17]} /></instancedMesh>
        <instancedMesh ref={ticks} args={[undefined, undefined, TICKS]}><boxGeometry args={[0.07, 0.014, 0.006]} /><meshBasicMaterial toneMapped={false} /></instancedMesh>
        <mesh geometry={made.gold} material={made.champagne} />
      </group>
      <group ref={middle}>
        <mesh geometry={made.dial} material={made.steel} />
        <instancedMesh ref={runes} args={[undefined, undefined, STROKES.length]}><boxGeometry args={[1, 0.013, 0.006]} /><meshBasicMaterial toneMapped={false} /></instancedMesh>
      </group>
      <group ref={blades}>
        {Array.from({ length: BLADES }, (_, i) => (
          <group key={i} rotation-z={(i / BLADES) * Math.PI * 2}>
            {/* A slight tilt, as in a real iris, lets each blade lie over the next all the way round. */}
            <mesh geometry={made.blade} material={made.obsidian} position={[PIVOT, 0, -0.1]} rotation={[0.05, 0.02, 0]} />
          </group>
        ))}
      </group>
      <mesh position-z={-0.4} material={energy.core}><circleGeometry args={[1.8, 72]} /></mesh>
      <mesh position-z={0.2} material={energy.flare} renderOrder={5}><circleGeometry args={[3.7, 72]} /></mesh>
      <group ref={beam} visible={false}>
        <mesh geometry={made.cone} material={energy.beam} renderOrder={6} />
        <mesh geometry={made.heartCone} material={energy.heart} renderOrder={7} />
        {energy.rings.map((material, i) => <mesh key={i} ref={(mesh) => { waves.current[i] = mesh; }} material={material} renderOrder={8}><ringGeometry args={[0.5, 1.1, 72]} /></mesh>)}
        <points geometry={made.sparks} material={energy.sparks} renderOrder={9} frustumCulled={false} />
      </group>
    </group>
  );
}

export default function ApertureScene(props: ApertureProps) {
  const [lost, setLost] = useState(false);
  if (lost) return <FlatAperture {...props} />;
  return <Stage camera={{ position: [0, 0, 8], fov: 38 }} onLost={() => setLost(true)}><Gate {...props} /></Stage>;
}
