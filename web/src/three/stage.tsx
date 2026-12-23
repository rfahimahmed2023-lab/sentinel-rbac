import { Canvas, useThree } from "@react-three/fiber";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { BackSide, BoxGeometry, Color, Mesh, MeshBasicMaterial, PMREMGenerator, Scene } from "three";

/**
 * A dark photo studio, made in code: long soft lights left and right, a warm one above and a thin cool one
 * below. Polished metal shows only what it reflects, so these strips are what draw its edges.
 */
function studio() {
  const room = new Scene();
  const box = new BoxGeometry();
  const add = (color: string, strength: number, position: [number, number, number], size: [number, number, number]) => {
    const light = new Mesh(box, new MeshBasicMaterial({ color: new Color(color).multiplyScalar(strength) }));
    light.position.set(...position);
    light.scale.set(...size);
    room.add(light);
  };
  room.add(new Mesh(new BoxGeometry(20, 20, 20), new MeshBasicMaterial({ color: "#0b0d12", side: BackSide })));
  add("#fff0d4", 11, [4, 7, 5], [5, 0.4, 2]);
  add("#dfe9ff", 7, [-8, 1, 3], [0.3, 7, 1.6]);
  add("#ffdca0", 6, [8, -1, 4], [0.3, 6, 1.2]);
  add("#c5d3ea", 3, [-2, -8, 2], [7, 0.3, 1]);
  add("#ffffff", 1.6, [0, 1.5, 9.5], [9, 1.2, 0.2]);
  return room;
}

function Reflections() {
  const { gl, scene } = useThree();
  useEffect(() => {
    const generator = new PMREMGenerator(gl);
    const room = studio();
    const target = generator.fromScene(room, 0.02);
    scene.environment = target.texture;
    generator.dispose();
    room.traverse((part) => { if (part instanceof Mesh) { part.geometry.dispose(); (part.material as MeshBasicMaterial).dispose(); } });
    return () => { scene.environment = null; target.dispose(); };
  }, [gl, scene]);
  return null;
}

/** The studio, a warm key light and two sharp rim lights from behind. */
export const Lights = () => (
  <>
    <Reflections />
    <directionalLight position={[3, 5, 6]} intensity={1.5} color="#fff1d6" />
    <directionalLight position={[-7, 2.5, 1.2]} intensity={2.6} color="#d3e0f5" />
    <directionalLight position={[6.5, -4, 1]} intensity={2.4} color="#ffd48a" />
  </>
);

/** A 3D drawing that fills its box, and stops drawing while it is out of sight. The Canvas follows the box with a ResizeObserver. */
export default function Stage({ children, camera, untouched = false, onLost }: {
  children: ReactNode; camera: { position: [number, number, number]; fov: number }; onLost: () => void;
  /** Clicks and movements go through the drawing to what lies below it. */
  untouched?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [inView, setInView] = useState(true);
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setInView(entry!.isIntersecting));
    observer.observe(box.current!);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={box} className={`absolute inset-0 ${untouched ? "pointer-events-none" : ""}`}>
      <Canvas dpr={[1, 1.5]} camera={camera} frameloop={inView ? "always" : "never"} aria-hidden {...(untouched && { style: { pointerEvents: "none" as const } })}
        gl={{ antialias: true, alpha: true, powerPreference: "low-power" }}
        onCreated={({ gl }) => gl.domElement.addEventListener("webglcontextlost", onLost)}>
        <Lights />
        {children}
      </Canvas>
    </div>
  );
}
