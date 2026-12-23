import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef, useState } from "react";
import { Color, ExtrudeGeometry, type Group, type Mesh, type MeshStandardMaterial, MathUtils, Path, Shape } from "three";
import { BLOCK_COLOR, type ChainBlock, type ChainProps, FlatChain } from "./chain";
import Stage from "./stage";

const GAP = 1.18;
const SWEEP_SECONDS = 1.4;

function roundedRect<T extends Path>(path: T, width: number, height: number, radius: number): T {
  const [x, y] = [width / 2, height / 2];
  path.moveTo(-x + radius, -y);
  path.lineTo(x - radius, -y).quadraticCurveTo(x, -y, x, -y + radius);
  path.lineTo(x, y - radius).quadraticCurveTo(x, y, x - radius, y);
  path.lineTo(-x + radius, y).quadraticCurveTo(-x, y, -x, y - radius);
  path.lineTo(-x, -y + radius).quadraticCurveTo(-x, -y, -x + radius, -y);
  return path;
}

/** An open frame, wider than the gap between blocks, so each one passes through its neighbours. */
function linkShape() {
  const shape = roundedRect(new Shape(), 1.5, 0.98, 0.2);
  shape.holes.push(roundedRect(new Path(), 1.16, 0.64, 0.1));
  return new ExtrudeGeometry(shape, { depth: 0.2, bevelEnabled: true, bevelSize: 0.03, bevelThickness: 0.03, bevelSegments: 3 }).center();
}

function Block({ block, index, link, reached, selected, onSelect, onHover }: {
  block: ChainBlock; index: number; link: ExtrudeGeometry; reached: { current: number }; selected: boolean;
} & Pick<ChainProps, "onSelect" | "onHover">) {
  const frame = useRef<Mesh>(null!);
  const core = useRef<Mesh>(null!);
  const body = useRef<Group>(null!);
  const [over, setOver] = useState(false);
  const glow = useRef(0);
  const wasReached = useRef(false);
  const color = useMemo(() => new Color(), []);

  useFrame((_, delta) => {
    const dt = Math.min(delta, 0.05);
    const isReached = reached.current >= index;
    if (isReached && !wasReached.current && block.state !== "plain") glow.current = 1;
    wasReached.current = isReached;
    glow.current = MathUtils.damp(glow.current, 0, 2.4, dt);
    color.set(BLOCK_COLOR[isReached ? block.state : "plain"]);

    const heart = core.current.material as MeshStandardMaterial;
    heart.color.lerp(color, 1 - Math.exp(-10 * dt));
    heart.emissive.copy(heart.color);
    heart.emissiveIntensity = 0.25 + glow.current * 1.6 + (over || selected ? 0.5 : 0);
    const shell = frame.current.material as MeshStandardMaterial;
    shell.emissive.copy(heart.color);
    shell.emissiveIntensity = glow.current * 0.35 + (selected ? 0.12 : 0);

    core.current.rotation.x += dt * 0.25;
    core.current.rotation.y += dt * 0.35;
    const broken = isReached && block.state === "broken";
    body.current.position.y = MathUtils.damp(body.current.position.y, broken ? -0.34 : 0, 5, dt);
    body.current.rotation.z = MathUtils.damp(body.current.rotation.z, broken ? 0.22 : 0, 5, dt);
  });

  return (
    <group position-x={index * GAP}>
      <group ref={body}>
        <mesh ref={frame} geometry={link} rotation-x={index % 2 ? Math.PI / 4 : -Math.PI / 4}
          onClick={(event) => { event.stopPropagation(); onSelect(block.event); }}
          onPointerOver={(event) => { event.stopPropagation(); setOver(true); onHover(block.event); }}
          onPointerOut={() => { setOver(false); onHover(null); }}>
          <meshStandardMaterial color={over || selected ? "#4a5160" : "#2c313a"} metalness={0.78} roughness={0.34} />
        </mesh>
        <mesh ref={core} onClick={(event) => { event.stopPropagation(); onSelect(block.event); }}>
          <boxGeometry args={[0.26, 0.26, 0.26]} />
          <meshStandardMaterial metalness={0.85} roughness={0.28} />
        </mesh>
      </group>
      {index > 0 && (
        <mesh position-x={-GAP / 2} rotation-z={Math.PI / 2}>
          <cylinderGeometry args={[0.012, 0.012, GAP - 0.3, 8]} />
          <meshBasicMaterial color="#C8A96A" toneMapped={false} />
        </mesh>
      )}
    </group>
  );
}

function Links({ blocks, checking, selected, onSelect, onHover }: ChainProps) {
  const { viewport, pointer } = useThree();
  const all = useRef<Group>(null!);
  const beam = useRef<Mesh>(null!);
  const reached = useRef(-1);
  const link = useMemo(linkShape, []);
  useEffect(() => () => link.dispose(), [link]);
  // A new result starts a new sweep.
  const result = blocks.map((block) => block.state).join();
  useEffect(() => { reached.current = -1; }, [result]);

  const length = (blocks.length - 1) * GAP;
  const scale = Math.min(viewport.width / (length + 3.2), viewport.height / 2);

  useFrame(({ clock }, delta) => {
    const dt = Math.min(delta, 0.05);
    const sweeping = blocks.some((block) => block.state !== "plain") && reached.current < blocks.length;
    if (sweeping) reached.current += (dt / SWEEP_SECONDS) * (blocks.length + 1);
    // While the server works, the light goes back and forth.
    const at = checking ? ((Math.sin(clock.elapsedTime * 3) + 1) / 2) * (blocks.length - 1) : reached.current;
    beam.current.visible = checking || sweeping;
    beam.current.position.x = at * GAP;
    all.current.rotation.y = MathUtils.damp(all.current.rotation.y, pointer.x * 0.1, 3, dt);
    all.current.rotation.x = MathUtils.damp(all.current.rotation.x, 0.12 - pointer.y * 0.12, 3, dt);
  });

  return (
    <group ref={all} scale={scale}>
      <group position-x={-length / 2}>
        {blocks.map((block, index) => (
          <Block key={block.event.id} {...{ block, index, link, reached, onSelect, onHover }} selected={selected === block.event.sequence} />
        ))}
        <mesh ref={beam}>
          <boxGeometry args={[0.03, 1.9, 0.03]} />
          <meshBasicMaterial color={checking ? "#D8BC82" : "#10B981"} toneMapped={false} />
        </mesh>
      </group>
    </group>
  );
}

export default function ChainScene(props: ChainProps) {
  const [lost, setLost] = useState(false);
  if (lost) return <FlatChain {...props} />;
  return <Stage camera={{ position: [0, 0, 9], fov: 30 }} onLost={() => setLost(true)}><Links {...props} /></Stage>;
}
