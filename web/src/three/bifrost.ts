import { AdditiveBlending, Color, DoubleSide, ShaderMaterial, Vector2 } from "three";
import { PRISM } from "./aperture";

const VERTEX = /* glsl */ `
  varying vec2 at;
  void main() {
    at = position.xy;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }`;

const SHARED = /* glsl */ `
  precision highp float;
  uniform float uTime, uFlow, uEnergy, uScan, uAlarm, uSurge, uShock, uIgnite, uWarm, uFlash, uHead, uTail;
  uniform vec2 uSize;
  uniform vec3 uCyan, uViolet, uMagenta, uGold, uCrimson;

  float hash(vec3 p) { p = fract(p * 0.3183 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
  float noise(vec3 p) {
    vec3 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(hash(i), hash(i + vec3(1,0,0)), f.x), mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
               mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x), mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y), f.z);
  }
  // The four colours of the bridge in a circle, so that there is no seam. t = 1 is t = 0 again.
  vec3 prism(float t) {
    t = fract(t) * 4.0;
    vec3 c = mix(uCyan, uViolet, smoothstep(0.0, 1.0, t));
    c = mix(c, uMagenta, smoothstep(1.0, 2.0, t));
    c = mix(c, uGold, smoothstep(2.0, 3.0, t));
    c = mix(c, uCyan, smoothstep(3.0, 4.0, t));
    vec3 warm = mix(uMagenta, uGold, 0.5 + 0.5 * sin(t * 1.5708));
    return mix(mix(c, warm, uWarm * 0.72), uCrimson, uAlarm);
  }
  // Bright along the lines where the noise crosses its middle value, which gives thin threads instead of clouds.
  float threads(float angle, float r, float twist, float density, float flow, float seed) {
    float a = angle + twist * log(r + 0.06);
    vec3 p = vec3(cos(a) * density, sin(a) * density, r * 1.7 + flow + seed);
    float n = noise(p) * 0.65 + noise(p * 2.1 + 5.0) * 0.35;
    return pow(1.0 - abs(n * 2.0 - 1.0), 13.0);
  }
  // Light must not end at the edge of the drawing like a cut photograph.
  float inside() {
    vec2 p = gl_FragCoord.xy / uSize;
    vec2 e = smoothstep(vec2(0.0), vec2(0.13), p) * smoothstep(vec2(0.0), vec2(0.13), 1.0 - p);
    return e.x * e.y;
  }`;

/** Light only: as opaque as it is bright, so the page behind keeps its own colour, light or dark. */
const LIGHT_ONLY = /* glsl */ `
    #include <colorspace_fragment>
    gl_FragColor.a = min(max(gl_FragColor.r, max(gl_FragColor.g, gl_FragColor.b)), 1.0);`;

/** The living core behind the blades: a white heart in a whirl of plasma. */
const CORE = /* glsl */ `${SHARED}
  varying vec2 at;
  void main() {
    float r = length(at) / 1.75;
    float angle = atan(at.y, at.x);
    float a = angle + 2.1 * log(r + 0.09) + uFlow * 0.5;
    vec2 way = vec2(cos(a), sin(a));
    float bend = noise(vec3(way * 1.6, r * 2.0 - uFlow * 0.5));
    float plasma = noise(vec3(way * (2.1 + bend), r * 2.6 - uFlow * 0.8 + bend * 1.6)) * 0.62 + noise(vec3(way * 5.0, r * 5.0 - uFlow * 1.5)) * 0.38;
    float web = threads(angle + uFlow * 0.35, r, 1.7, 3.2, -uFlow * 0.9, 0.0) + 0.6 * threads(angle + uFlow * 0.2, r, 2.4, 5.6, -uFlow * 1.2, 9.0);
    float body = smoothstep(0.22, 0.8, plasma);
    float heart = exp(-r * r * (70.0 - uIgnite * 58.0)) * 1.7 + exp(-r * 8.0) * (0.35 + uIgnite);
    float behind = fract((angle - uTime * 5.0) / 6.2832);
    float sweep = pow(behind, 9.0) * uScan * (0.6 + web);
    vec3 tint = prism((angle + 1.4 * log(r + 0.12)) / 6.2832 + bend * 0.42 - uTime * 0.05);
    float fall = 0.42 + exp(-r * 1.5) * 0.9;
    vec3 color = tint * (body * 1.15 + web * 1.25 + 0.1) * fall * uEnergy * (0.86 + uIgnite * 0.9);
    color += mix(vec3(1.0, 0.985, 0.95), uCrimson * 1.5, uAlarm * 0.8) * (heart + web * 0.2 * fall) * min(uEnergy, 1.3);
    color += vec3(1.0, 0.94, 0.82) * sweep * 1.2;
    color *= 1.0 + uAlarm * 0.45 * sin(uTime * 7.0);
    color *= 1.0 - smoothstep(0.88, 1.0, r) * 0.8;
    color += vec3(1.0, 0.98, 0.93) * uFlash * (0.62 - r * 0.45);
    gl_FragColor = vec4(vec3(0.02, 0.014, 0.036) + color, 1.0);
    #include <colorspace_fragment>
  }`;

/** What spills out in front: halo, filaments drawn inward, rays, the shock wave, and the light that runs round the rim. */
const FLARE = /* glsl */ `${SHARED}
  varying vec2 at;
  void main() {
    float r = length(at);
    float angle = atan(at.y, at.x);
    vec3 tint = prism(angle / 6.2832 + r * 0.16 - uTime * 0.05);
    float halo = (exp(-r * 1.55) * 0.42 + exp(-abs(r - 2.3) * 5.0) * 0.16) * uEnergy;
    float pulled = 0.0;
    if (uIgnite > 0.001) pulled = threads(angle, r, 2.8, 3.4, uTime * 3.4, 4.0) + threads(angle, r, 2.2, 5.0, uTime * 4.4, 11.0) * 0.7;
    pulled *= uIgnite * smoothstep(0.25, 0.7, r) * (1.0 - smoothstep(2.3, 3.0, r)) * 1.5;
    float ray = pow(noise(vec3(cos(angle) * 6.0, sin(angle) * 6.0, uTime * 1.1)), 2.4) * 2.6;
    float burst = uSurge * (ray * exp(-r * 0.62) + exp(-r * r * 0.8) * 0.55);
    float wave = exp(-pow((r - uShock * 4.2) * 6.0, 2.0)) * (1.0 - smoothstep(0.6, 1.0, uShock)) * step(0.001, uShock);
    float behind = fract((angle - uTime * 4.2) / 6.2832);
    float rim = exp(-pow((r - 2.03) * 26.0, 2.0)) * pow(behind, 7.0) * uScan;
    float ring = exp(-pow((r - 2.03) * 20.0, 2.0)) * (uAlarm * (0.55 + 0.45 * sin(uTime * 7.0)) + uIgnite * 0.9);
    vec3 color = tint * (halo + pulled + burst + wave * 1.3 + rim * 1.8 + ring * 0.8);
    color += vec3(1.0, 0.98, 0.94) * (uSurge * exp(-r * r * 3.2) * 0.9 + uFlash * exp(-r * r * 0.5) * 0.8);
    gl_FragColor = vec4(color * (1.0 - smoothstep(2.35, 3.15 + uSurge * 0.5, r)) * inside(), 1.0);${LIGHT_ONLY}
  }`;

/** The beam: a cone of streaming light along the axis of the gate. uHead runs out in front, uTail follows it. */
const BEAM_VERTEX = /* glsl */ `
  varying float along, facing, turn;
  void main() {
    along = uv.y;
    turn = uv.x;
    vec4 seen = modelViewMatrix * vec4(position, 1.0);
    facing = abs(dot(normalize(normalMatrix * normal), normalize(-seen.xyz)));
    gl_Position = projectionMatrix * seen;
  }`;
const BEAM = /* glsl */ `${SHARED}
  uniform float uWhite;
  varying float along, facing, turn;
  void main() {
    float lit = smoothstep(uHead, uHead - 0.1, along) * smoothstep(uTail - 0.25, uTail, along);
    float angle = turn * 6.2832;
    float streak = noise(vec3(cos(angle) * 5.0, sin(angle) * 5.0, along * 5.0 - uTime * 16.0));
    float fine = pow(noise(vec3(cos(angle) * 14.0, sin(angle) * 14.0, along * 3.0 - uTime * 22.0)), 3.0) * 2.0;
    float thick = mix(0.3, 1.0, smoothstep(0.05, 0.7, facing)) * mix(1.0, facing * facing * 1.5, uWhite);
    float front = exp(-pow((along - uHead) * 11.0, 2.0)) * 1.4;
    float light = (0.32 + streak * 0.75 + fine + front) * thick * lit * (1.0 - along * 0.35);
    vec3 color = mix(prism(turn + along * 0.7 - uTime * 0.5), vec3(1.0, 0.985, 0.96), uWhite) * light * mix(0.75, 1.15, uWhite);
    gl_FragColor = vec4(color * inside(), 1.0);${LIGHT_ONLY}
  }`;

/** A ring of light that rides out on the beam. */
const RING = /* glsl */ `${SHARED}
  uniform float uAge;
  varying vec2 at;
  void main() {
    float r = length(at);
    float angle = atan(at.y, at.x);
    float line = exp(-pow((r - 0.86) * 22.0, 2.0)) + exp(-pow((r - 0.86) * 7.0, 2.0)) * 0.3;
    // Red leads and blue trails a little, as at the edge of a lens.
    vec3 color = prism(angle / 6.2832 + uAge) * line + vec3(1.0, 0.4, 0.3) * exp(-pow((r - 0.9) * 24.0, 2.0)) * 0.3 + vec3(0.3, 0.6, 1.0) * exp(-pow((r - 0.82) * 24.0, 2.0)) * 0.4;
    gl_FragColor = vec4(color * smoothstep(0.0, 0.1, uAge) * (1.0 - smoothstep(0.45, 1.0, uAge)) * inside(), 1.0);${LIGHT_ONLY}
  }`;

const SPARK_VERTEX = /* glsl */ `
  attribute vec4 seed;
  uniform float uSpark, uScale;
  varying float glow, hue;
  void main() {
    float t = max(uSpark - seed.w * 0.22, 0.0);
    float angle = seed.x * 6.2832 + t * (seed.y - 0.5) * 3.0;
    float spread = 0.15 + seed.y * 0.5 + t * (0.5 + seed.y * 2.6);
    vec3 p = vec3(cos(angle) * spread, sin(angle) * spread, 0.1 + t * (2.0 + seed.z * 7.0));
    glow = step(0.0001, t) * (1.0 - smoothstep(0.35 + seed.z * 0.3, 0.85 + seed.z * 0.3, t));
    hue = seed.x + seed.z;
    vec4 seen = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * seen;
    gl_PointSize = uScale * (0.028 + seed.y * 0.05) / max(-seen.z, 0.5);
  }`;
const SPARK = /* glsl */ `${SHARED}
  varying float glow, hue;
  void main() {
    float d = length(gl_PointCoord - 0.5) * 2.0;
    float light = (exp(-d * d * 14.0) * 1.6 + exp(-d * 3.5) * 0.5) * glow * (1.0 - smoothstep(0.8, 1.0, d));
    gl_FragColor = vec4(mix(prism(hue), vec3(1.0), exp(-d * d * 20.0)) * light * inside(), 1.0);${LIGHT_ONLY}
  }`;

/** All layers read the same values, so one update moves them together. */
export function bifrost() {
  const uniforms = {
    uTime: { value: 0 }, uFlow: { value: 0 }, uEnergy: { value: 0.8 }, uScan: { value: 0 }, uAlarm: { value: 0 }, uSurge: { value: 0 }, uShock: { value: 0 },
    uIgnite: { value: 0 }, uWarm: { value: 0 }, uFlash: { value: 0 }, uHead: { value: 0 }, uTail: { value: 0 }, uSpark: { value: 0 }, uScale: { value: 800 }, uSize: { value: new Vector2(1, 1) },
    uCyan: { value: new Color(PRISM[0]) }, uViolet: { value: new Color(PRISM[1]) }, uMagenta: { value: new Color(PRISM[2]) }, uGold: { value: new Color(PRISM[3]) }, uCrimson: { value: new Color("#EF4444") },
  };
  const light = (vertexShader: string, fragmentShader: string, more = {}) => new ShaderMaterial({
    uniforms: { ...uniforms, ...more }, vertexShader, fragmentShader, transparent: true, depthWrite: false, depthTest: false, side: DoubleSide, blending: AdditiveBlending, premultipliedAlpha: true,
  });
  return {
    uniforms,
    core: new ShaderMaterial({ uniforms, vertexShader: VERTEX, fragmentShader: CORE }),
    flare: light(VERTEX, FLARE),
    beam: light(BEAM_VERTEX, BEAM, { uWhite: { value: 0 } }),
    heart: light(BEAM_VERTEX, BEAM, { uWhite: { value: 0.85 } }),
    rings: [0, 1, 2].map(() => light(VERTEX, RING, { uAge: { value: 0 } })),
    sparks: light(SPARK_VERTEX, SPARK),
  };
}
