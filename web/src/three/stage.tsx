import { Canvas, useThree } from "@react-three/fiber";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { PMREMGenerator } from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";

/** Soft studio reflections, made in code, so the dark metal has something to reflect and nothing is downloaded. */
function Reflections() {
  const { gl, scene } = useThree();
  useEffect(() => {
    const generator = new PMREMGenerator(gl);
    const room = new RoomEnvironment();
    const target = generator.fromScene(room, 0.04);
    scene.environment = target.texture;
    scene.environmentIntensity = 0.55;
    generator.dispose();
    return () => { scene.environment = null; target.dispose(); };
  }, [gl, scene]);
  return null;
}

/** A 3D drawing that fills its box, and stops drawing while it is out of sight. The Canvas follows the box with a ResizeObserver. */
export default function Stage({ children, camera, onLost }: {
  children: ReactNode; camera: { position: [number, number, number]; fov: number }; onLost: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [inView, setInView] = useState(true);
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setInView(entry!.isIntersecting));
    observer.observe(box.current!);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={box} className="absolute inset-0">
      <Canvas dpr={[1, 1.5]} camera={camera} frameloop={inView ? "always" : "never"} aria-hidden
        gl={{ antialias: true, alpha: true, powerPreference: "low-power" }}
        onCreated={({ gl }) => gl.domElement.addEventListener("webglcontextlost", onLost)}>
        <Reflections />
        <directionalLight position={[4, 6, 6]} intensity={1.6} color="#fff1d6" />
        <directionalLight position={[-6, -3, 3]} intensity={0.5} color="#9db4d8" />
        {children}
      </Canvas>
    </div>
  );
}
