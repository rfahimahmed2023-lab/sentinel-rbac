import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef, useState } from "react";
import { Color, ExtrudeGeometry, type Group, type InstancedMesh, MathUtils, MeshStandardMaterial, Object3D, Shape } from "three";
import { APERTURE_COLOR, type ApertureProps, type ApertureState, bladeAngle, BLADES, closedness, FlatAperture, NOTCHES, PIVOT } from "./aperture";
import { bifrost } from "./bifrost";
import { machined, turnedRing } from "./metal";
import Stage from "./stage";

const { damp } = MathUtils;
const TEETH = 150;
const TICKS = 60;
const WAVE_SECONDS = 0.75;
const NOTCH = (Math.PI * 2) / TICKS;

interface Mood { spin: number; energy: number; scan: number; prism: number; alarm: number; surge: number }
const MOOD: Record<ApertureState, Mood> = {
  idle: { spin: 1, energy: 0.5, scan: 0, prism: 0, alarm: 0, surge: 0 },
  checking: { spin: 13, energy: 0.95, scan: 1, prism: 0.1, alarm: 0, surge: 0.08 },
  verified: { spin: 1.3, energy: 0.9, scan: 0, prism: 0.85, alarm: 0, surge: 0.1 },
  open: { spin: 5, energy: 1.7, scan: 0, prism: 1, alarm: 0, surge: 1 },
  armed: { spin: 0.7, energy: 0.8, scan: 0, prism: 0, alarm: 0, surge: 0.06 },
  denied: { spin: 0, energy: 0.75, scan: 0, prism: 0, alarm: 1, surge: 0 },
  locked: { spin: 0, energy: 0.6, scan: 0, prism: 0, alarm: 1, surge: 0 },
};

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

/** The gate itself. Exported on its own so it can be drawn frame by frame. */
export function Gate({ state, charge = 0 }: ApertureProps) {
  const { viewport, pointer } = useThree();
  const all = useRef<Group>(null!);
  const outer = useRef<Group>(null!);
  const middle = useRef<Group>(null!);
  const blades = useRef<Group>(null!);
  const teeth = useRef<InstancedMesh>(null!);
  const ticks = useRef<InstancedMesh>(null!);

  const made = useMemo(() => ({
    bezel: turnedRing(2.05, 2.29, 0.2), gold: turnedRing(2, 2.05, 0.26, 0.012), dial: turnedRing(1.74, 1.985, 0.14), blade: bladeShape(),
    knurl: new MeshStandardMaterial({ color: "#20242b", metalness: 0.92, roughness: 0.42 }),
    titanium: machined("#4a505c", { repeat: [10, 1] }), steel: machined("#343943", { repeat: [8, 1] }),
    champagne: machined(APERTURE_COLOR.idle, { repeat: [12, 1], depth: 0.3 }), obsidian: machined("#3a404b", { repeat: [0.7, 1.6], depth: 0.35, roughness: 0.3 }),
  }), []);
  const energy = useMemo(bifrost, []);
  const turn = useMemo(() => hideOutside(made.obsidian), [made]);
  useEffect(() => () => {
    for (const thing of Object.values(made)) {
      if (thing instanceof MeshStandardMaterial) { thing.normalMap?.dispose(); thing.roughnessMap?.dispose(); }
      thing.dispose();
    }
    energy.core.dispose();
    energy.flare.dispose();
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
    teeth.current.instanceMatrix.needsUpdate = ticks.current.instanceMatrix.needsUpdate = true;
  }, []);

  const lit = Math.min(charge, NOTCHES);
  useEffect(() => {
    // Every fourth mark stands for one character of the 15.
    const color = new Color();
    for (let i = 0; i < TICKS; i++) ticks.current.setColorAt(i, color.set(i % 4 === 0 ? (i / 4 < lit ? "#ffdf9a" : "#7b8494") : i / 4 < lit ? "#8f7a4e" : "#474d58"));
    ticks.current.instanceColor!.needsUpdate = true;
  }, [lit]);

  const now = useRef({ ...MOOD.idle, closed: 0.9, speed: 0, turn: 0, notch: 0, kick: 0, shock: 0 });
  const accent = useMemo(() => new Color(APERTURE_COLOR.idle), []);
  const wanted = useMemo(() => new Color(), []);
  useEffect(() => {
    if (state === "open" || state === "verified") now.current.shock = 0.001;
    if (state === "denied" || state === "locked") now.current.kick = 1;
  }, [state]);

  useFrame((_, delta) => {
    const dt = Math.min(delta, 0.05);
    const m = now.current;
    const mood = MOOD[state];
    const u = energy.uniforms;
    const full = lit / NOTCHES;
    for (const key of ["spin", "scan", "prism", "surge"] as const) m[key] = damp(m[key], mood[key], state === "open" ? 9 : 5, dt);
    m.alarm = damp(m.alarm, mood.alarm, 16, dt);
    m.energy = damp(m.energy, mood.energy + (state === "idle" ? full * 0.6 : 0), 6, dt);

    // The rings counter-rotate. The notches are added on top and arrive with a mechanical snap.
    m.turn += m.spin * dt;
    m.notch = damp(m.notch, lit * NOTCH, 22, dt);
    outer.current.rotation.z = -m.turn * 0.07 - m.notch;
    middle.current.rotation.z = m.turn * 0.11 + m.notch * 0.5;

    // The blades run on a spring. Shutting is stiff enough to bounce once, like a real shutter.
    const slam = state === "denied" || state === "locked";
    const [stiffness, drag] = slam ? [620, 21] : state === "open" ? [52, 13] : [70, 15];
    for (let step = 0; step < 2; step++) {
      m.speed += ((closedness(state, lit) - m.closed) * stiffness - m.speed * drag) * (dt / 2);
      m.closed += m.speed * (dt / 2);
    }
    if (m.closed > 1.02) { m.closed = 1.02; m.speed *= -0.35; }
    turn.value = bladeAngle(m.closed);
    for (const one of blades.current.children) one.children[0]!.rotation.z = turn.value;

    m.kick = damp(m.kick, 0, 7, dt);
    all.current.rotation.z = Math.sin(m.kick * 9) * m.kick * 0.035;
    all.current.position.z = -m.kick * 0.18;
    all.current.rotation.y = damp(all.current.rotation.y, pointer.x * 0.24 - 0.1, 3, dt);
    all.current.rotation.x = damp(all.current.rotation.x, -pointer.y * 0.18 - 0.08, 3, dt);
    if (m.shock > 0) m.shock = m.shock > 1 ? 0 : m.shock + dt / WAVE_SECONDS;

    // A slow breath while waiting, and a steady warm one while the gate is armed.
    const breath = Math.sin(u.uTime.value * (state === "armed" ? 2.2 : 1.1)) * (state === "armed" ? 0.22 : 0.07);
    u.uTime.value += dt;
    u.uFlow.value += dt * (0.55 + m.energy * 0.6 + m.scan * 1.6 + m.surge * 1.4);
    u.uEnergy.value = m.energy * (1 + breath);
    u.uScan.value = m.scan;
    u.uPrism.value = m.prism;
    u.uAlarm.value = m.alarm;
    u.uSurge.value = m.surge;
    u.uShock.value = m.shock;

    accent.lerp(wanted.set(APERTURE_COLOR[state]), 1 - Math.exp(-(slam ? 18 : 6) * dt));
    const gold = made.champagne;
    gold.color.copy(accent);
    gold.emissive.copy(accent);
    gold.emissiveIntensity = 0.1 + full * 0.25 + m.alarm * 0.35 + m.surge * 0.3 + (state === "armed" ? 0.15 + breath : 0);
  });

  const fit = Math.min(viewport.width, viewport.height) / 5.3;
  return (
    <group ref={all} scale={Math.min(fit, 1.25)}>
      <group ref={outer}>
        <mesh geometry={made.bezel} material={made.titanium} />
        <instancedMesh ref={teeth} args={[undefined, undefined, TEETH]} material={made.knurl}><boxGeometry args={[0.055, 0.05, 0.17]} /></instancedMesh>
        <instancedMesh ref={ticks} args={[undefined, undefined, TICKS]}><boxGeometry args={[0.07, 0.014, 0.006]} /><meshBasicMaterial toneMapped={false} /></instancedMesh>
        <mesh geometry={made.gold} material={made.champagne} />
      </group>
      <group ref={middle}>
        <mesh geometry={made.dial} material={made.steel} />
        {Array.from({ length: 12 }, (_, i) => (
          <mesh key={i} position={[1.863 * Math.cos((i * Math.PI) / 6), 1.863 * Math.sin((i * Math.PI) / 6), 0.074]} rotation-z={(i * Math.PI) / 6}>
            <boxGeometry args={[i % 3 ? 0.06 : 0.13, 0.016, 0.006]} /><meshBasicMaterial color={i % 3 ? "#6c7482" : "#C8A96A"} />
          </mesh>
        ))}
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
      <mesh position-z={0.2} material={energy.flare} renderOrder={5}><circleGeometry args={[2.7, 72]} /></mesh>
    </group>
  );
}

export default function ApertureScene(props: ApertureProps) {
  const [lost, setLost] = useState(false);
  if (lost) return <FlatAperture {...props} />;
  return <Stage camera={{ position: [0, 0, 8], fov: 38 }} onLost={() => setLost(true)}><Gate {...props} /></Stage>;
}
