import { CanvasTexture, LatheGeometry, MeshPhysicalMaterial, RepeatWrapping, Texture, TextureLoader, Vector2 } from "three";
import { artTexture } from "../brand/art";

const SIZE = 256;

/** Fine scratches that run sideways, as a grid of heights from 0 to 1. */
function scratches(): Float32Array {
  const heights = new Float32Array(SIZE * SIZE);
  // A fixed seed, so the metal looks the same on every visit.
  let seed = 7;
  const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let y = 0; y < SIZE; y++) {
    const line = 0.35 + random() * 0.3;
    for (let x = 0; x < SIZE; x++) heights[y * SIZE + x] = line;
    for (let stroke = 0; stroke < 3; stroke++) {
      const start = Math.floor(random() * SIZE);
      const length = 30 + random() * 160;
      const depth = (random() - 0.5) * 0.7;
      for (let i = 0; i < length; i++) heights[y * SIZE + ((start + i) % SIZE)]! += depth * Math.sin((i / length) * Math.PI);
    }
  }
  return heights;
}

function paint(pixel: (heights: Float32Array, x: number, y: number) => [number, number, number]): Texture {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = SIZE;
  const context = canvas.getContext("2d")!;
  const image = context.createImageData(SIZE, SIZE);
  const heights = scratches();
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) image.data.set([...pixel(heights, x, y), 255], (y * SIZE + x) * 4);
  context.putImageData(image, 0, 0);
  return new CanvasTexture(canvas);
}

const DRAWN = {
  metal_brushed_normal: () => paint((heights, x, y) => {
    const at = (dx: number, dy: number) => heights[((y + dy + SIZE) % SIZE) * SIZE + ((x + dx + SIZE) % SIZE)]!;
    return [128 + (at(-1, 0) - at(1, 0)) * 40, 128 + (at(0, -1) - at(0, 1)) * 90, 255];
  }),
  // The material reads roughness from green. This scales the material's own value.
  metal_brushed_roughness: () => paint((heights, x, y) => { const value = 175 + heights[y * SIZE + x]! * 80; return [value, value, value]; }),
};

const textures = new Map<string, Texture>();
/** Copies of a file that is still loading. They go to the graphics card once it is there. */
const early = new Map<Texture, Texture[]>();
/** src/brand/art/<name>.png if it exists, and scratches drawn in code otherwise. Shared by every part, so made once. */
function brushed(name: keyof typeof DRAWN): Texture {
  const made = textures.get(name);
  if (made) return made;
  const file = artTexture(name);
  const texture = file ? new TextureLoader().load(file, (loaded) => { for (const copy of early.get(loaded) ?? []) copy.needsUpdate = true; early.delete(loaded); }) : DRAWN[name]();
  if (file) early.set(texture, []);
  texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.anisotropy = 8;
  textures.set(name, texture);
  return texture;
}

/** Machined metal. The brushing stretches each highlight across the scratches, which is what makes turned metal look turned. */
export function machined(color: string, { repeat = [1, 1], depth = 0.5, roughness = 0.24, along = 0 }: { repeat?: [number, number]; depth?: number; roughness?: number; along?: number } = {}) {
  const map = (name: keyof typeof DRAWN) => {
    const original = brushed(name);
    const waiting = early.get(original);
    // clone() would announce a picture that is not there yet.
    const texture = waiting ? new Texture() : original.clone();
    if (waiting) {
      Object.assign(texture, { source: original.source, wrapS: original.wrapS, wrapT: original.wrapT, anisotropy: original.anisotropy });
      waiting.push(texture);
    }
    texture.repeat.set(...repeat);
    return texture;
  };
  return new MeshPhysicalMaterial({
    color, metalness: 0.92, roughness, normalMap: map("metal_brushed_normal"), normalScale: new Vector2(depth, depth),
    roughnessMap: map("metal_brushed_roughness"), anisotropy: 0.7, anisotropyRotation: along,
  });
}

/** Turns a rectangle with cut corners around the z axis. The scratches run around the ring, as on a lathe. */
export function turnedRing(inner: number, outer: number, depth: number, cut = 0.025) {
  const [near, far] = [depth / 2, -depth / 2];
  const corners = [[inner + cut, near], [outer - cut, near], [outer, near - cut], [outer, far + cut], [outer - cut, far], [inner + cut, far], [inner, far + cut], [inner, near - cut]] as const;
  const points: Vector2[] = [];
  corners.forEach(([x, y], i) => {
    const [nextX, nextY] = corners[(i + 1) % corners.length]!;
    // Extra points close to each corner keep the faces flat and the edges crisp.
    for (const t of [0.04, 0.96]) points.push(new Vector2(x + (nextX - x) * t, y + (nextY - y) * t));
  });
  points.push(points[0]!.clone());
  return new LatheGeometry(points.reverse(), 160).rotateX(Math.PI / 2);
}
