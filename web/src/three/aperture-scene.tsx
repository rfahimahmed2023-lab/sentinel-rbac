import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef, useState } from "react";
import { Color, ExtrudeGeometry, type Group, type Mesh, type MeshStandardMaterial, MathUtils, Path, Shape } from "three";
import { APERTURE_COLOR, type ApertureProps, BLADES, CLOSED, FlatAperture } from "./aperture";
import Stage from "./stage";

const { damp } = MathUtils;

/** A flat ring with square teeth on the outside. */
function gear(inner: number, outer: number, teeth: number, depth: number, thickness: number) {
  const shape = new Shape();
  const steps = Math.max(teeth, 1) * 4;
  for (let i = 0; i <= steps * (teeth ? 1 : 24); i++) {
    const angle = (i / (steps * (teeth ? 1 : 24))) * Math.PI * 2;
    const radius = teeth && i % 4 < 2 ? outer + depth : outer;
    if (i === 0) shape.moveTo(radius * Math.cos(angle), radius * Math.sin(angle));
    else shape.lineTo(radius * Math.cos(angle), radius * Math.sin(angle));
  }
  shape.holes.push(new Path().absarc(0, 0, inner, 0, Math.PI * 2, true));
  return new ExtrudeGeometry(shape, {
    depth: thickness, bevelEnabled: true, bevelSize: 0.018, bevelThickness: 0.018, bevelSegments: 2, curveSegments: 96,
  });
}

const PIVOT = 1.62;

/** One iris blade, drawn around its pivot: a crescent that reaches past the middle when shut. */
function blade() {
  const shape = new Shape();
  shape.moveTo(0.16, 0.1);
  shape.absarc(-PIVOT, 0, PIVOT + 0.16, 0.06, 1.62, false);
  shape.quadraticCurveTo(-1.5, 1.02, -0.98, 0.42);
  shape.quadraticCurveTo(-0.55, -0.1, 0.16, 0.1);
  return new ExtrudeGeometry(shape, { depth: 0.012, bevelEnabled: true, bevelSize: 0.008, bevelThickness: 0.008, bevelSegments: 1, curveSegments: 40 });
}

function Iris({ state }: ApertureProps) {
  const { viewport, pointer } = useThree();
  const all = useRef<Group>(null!);
  const outer = useRef<Mesh>(null!);
  const middle = useRef<Mesh>(null!);
  const thin = useRef<Mesh>(null!);
  const blades = useRef<Group>(null!);
  const lens = useRef<Mesh>(null!);
  const accent = useMemo(() => new Color(APERTURE_COLOR.idle), []);
  const wanted = useMemo(() => new Color(), []);
  const pulse = useRef(0);
  const closed = useRef(1);
  const spin = useRef(1);

  const shapes = useMemo(() => ({
    outer: gear(2.02, 2.3, 60, 0.05, 0.16), middle: gear(1.76, 1.98, 0, 0, 0.1), thin: gear(2.005, 2.03, 0, 0, 0.22), blade: blade(),
  }), []);
  useEffect(() => () => Object.values(shapes).forEach((shape) => shape.dispose()), [shapes]);
  useEffect(() => { pulse.current = state === "verified" || state === "locked" ? 1 : 0; }, [state]);

  useFrame((_, delta) => {
    const dt = Math.min(delta, 0.05);
    spin.current = damp(spin.current, { idle: 1, checking: 7, verified: 1.6, locked: 0 }[state], 4, dt);
    outer.current.rotation.z += 0.07 * spin.current * dt;
    middle.current.rotation.z -= 0.11 * spin.current * dt;
    thin.current.rotation.z += 0.2 * spin.current * dt;
    all.current.rotation.y = damp(all.current.rotation.y, pointer.x * 0.28 - 0.18, 3, dt);
    all.current.rotation.x = damp(all.current.rotation.x, -pointer.y * 0.2 - 0.12, 3, dt);

    closed.current = damp(closed.current, CLOSED[state], state === "locked" ? 9 : 4, dt);
    for (const one of blades.current.children) one.children[0]!.rotation.z = 0.02 + closed.current * 0.58;

    pulse.current = damp(pulse.current, 0, 1.6, dt);
    accent.lerp(wanted.set(APERTURE_COLOR[state]), 1 - Math.exp(-6 * dt));
    (thin.current.material as MeshStandardMaterial).color.copy(accent);
    (thin.current.material as MeshStandardMaterial).emissive.copy(accent);
    (thin.current.material as MeshStandardMaterial).emissiveIntensity = 0.12 + pulse.current * 1.4;
    (lens.current.material as MeshStandardMaterial).emissive.copy(accent);
    (lens.current.material as MeshStandardMaterial).emissiveIntensity = 0.3 + pulse.current * 1.2;
  });

  const fit = Math.min(viewport.width, viewport.height) / 5.3;
  return (
    <group ref={all} scale={Math.min(fit, 1.25)}>
      <mesh ref={outer} geometry={shapes.outer} position-z={-0.08}><meshStandardMaterial color="#171a20" metalness={0.75} roughness={0.42} /></mesh>
      <mesh ref={thin} geometry={shapes.thin} position-z={-0.1}><meshStandardMaterial metalness={0.9} roughness={0.25} /></mesh>
      <mesh ref={middle} geometry={shapes.middle}><meshStandardMaterial color="#20242c" metalness={0.8} roughness={0.35} /></mesh>
      {Array.from({ length: 36 }, (_, i) => {
        const angle = (i / 36) * Math.PI * 2;
        return (
          <mesh key={i} position={[1.87 * Math.cos(angle), 1.87 * Math.sin(angle), 0.125]} rotation-z={angle}>
            <boxGeometry args={[i % 9 === 0 ? 0.13 : 0.06, 0.012, 0.01]} />
            <meshStandardMaterial color={i % 9 === 0 ? "#C8A96A" : "#5b6270"} metalness={0.6} roughness={0.4} />
          </mesh>
        );
      })}
      <group ref={blades}>
        {Array.from({ length: BLADES }, (_, i) => (
          <group key={i} rotation-z={(i / BLADES) * Math.PI * 2}>
            {/* A slight tilt, as in a real iris, lets each blade lie over the next all the way round. */}
            <mesh geometry={shapes.blade} position={[PIVOT, 0, -0.06]} rotation={[0.05, 0.02, 0]}>
              <meshStandardMaterial color="#14171c" metalness={0.82} roughness={0.36} />
            </mesh>
          </group>
        ))}
      </group>
      <mesh ref={lens} position-z={-0.32}>
        <torusGeometry args={[0.4, 0.014, 12, 96]} />
        <meshStandardMaterial color="#0b0d11" metalness={0.6} roughness={0.4} />
      </mesh>
      <mesh position-z={-0.4}><circleGeometry args={[1.75, 64]} /><meshBasicMaterial color="#050608" /></mesh>
    </group>
  );
}

export default function ApertureScene(props: ApertureProps) {
  const [lost, setLost] = useState(false);
  if (lost) return <FlatAperture {...props} />;
  return <Stage camera={{ position: [0, 0, 8], fov: 38 }} onLost={() => setLost(true)}><Iris {...props} /></Stage>;
}
