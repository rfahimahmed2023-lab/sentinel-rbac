import { AdditiveBlending, Color, ShaderMaterial } from "three";

const VERTEX = /* glsl */ `
  varying vec2 at;
  void main() {
    at = position.xy;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }`;

const SHARED = /* glsl */ `
  precision highp float;
  varying vec2 at;
  uniform float uTime, uFlow, uEnergy, uScan, uPrism, uAlarm, uSurge, uShock;
  uniform vec3 uGold, uEmerald, uIce, uCrimson;

  float hash(vec3 p) { p = fract(p * 0.3183 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
  float noise(vec3 p) {
    vec3 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(hash(i), hash(i + vec3(1,0,0)), f.x), mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
               mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x), mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y), f.z);
  }
  // Champagne at rest. The bridge shows its colours only when it opens.
  vec3 bridge(float angle, float r) {
    float band = 0.5 + 0.5 * sin(angle * 2.0 + r * 3.0 - uTime * 1.4);
    vec3 prism = mix(mix(uGold, uEmerald, smoothstep(0.15, 0.55, band)), uIce, smoothstep(0.55, 0.95, band));
    return mix(mix(uGold, prism, uPrism), uCrimson, uAlarm);
  }`;

/** The energy behind the blades: filaments that spiral into a bright middle. */
const CORE = /* glsl */ `${SHARED}
  // Bright along the lines where the noise crosses its middle value, which gives thin threads instead of clouds.
  float threads(float angle, float r, float twist, float density, float seed) {
    float a = angle + twist * log(r + 0.06) + uFlow * 0.35;
    vec3 p = vec3(cos(a) * density, sin(a) * density, r * 1.7 - uFlow * 0.9 + seed);
    float n = noise(p) * 0.65 + noise(p * 2.1 + 5.0) * 0.35;
    return pow(1.0 - abs(n * 2.0 - 1.0), 14.0);
  }
  void main() {
    float r = length(at) / 1.75;
    float angle = atan(at.y, at.x);
    float web = threads(angle, r, 1.5, 3.4, 0.0) + 0.6 * threads(angle, r, -0.9, 5.6, 9.0);
    float heart = exp(-r * r * 40.0) * 1.1 + exp(-r * 5.0) * 0.45;
    // A clockwise comet while the server works.
    float behind = fract((angle - uTime * 5.0) / 6.2832);
    float sweep = pow(behind, 9.0) * uScan * (0.5 + web);
    float light = (web * (0.35 + exp(-r * 2.6)) + heart) * uEnergy + sweep * 1.3;
    light *= 1.0 - smoothstep(0.86, 1.0, r);
    light *= 1.0 + uAlarm * 0.55 * sin(uTime * 7.0);
    vec3 color = bridge(angle, r) * light;
    color += vec3(1.0, 0.95, 0.86) * pow(max(light - 0.75, 0.0), 1.5) * 0.28 * (1.0 - uAlarm);
    gl_FragColor = vec4(vec3(0.013, 0.015, 0.019) + color, 1.0);
    #include <colorspace_fragment>
  }`;

/** What spills out in front: rays, the shock wave, and the light that runs round the rim. */
const FLARE = /* glsl */ `${SHARED}
  void main() {
    float r = length(at);
    float angle = atan(at.y, at.x);
    float ray = pow(noise(vec3(cos(angle) * 7.0, sin(angle) * 7.0, uTime * 0.7)), 3.0) * 2.4;
    float bloom = uSurge * (ray * exp(-r * 0.85) + exp(-r * r * 0.9) * 0.3);
    float wave = exp(-pow((r - uShock * 3.4) * 9.0, 2.0)) * (1.0 - smoothstep(0.55, 1.0, uShock)) * step(0.001, uShock);
    float behind = fract((angle - uTime * 4.2) / 6.2832);
    float rim = exp(-pow((r - 2.03) * 26.0, 2.0)) * pow(behind, 7.0) * uScan;
    float ring = exp(-pow((r - 2.03) * 20.0, 2.0)) * uAlarm * (0.55 + 0.45 * sin(uTime * 7.0));
    vec3 color = bridge(angle, r) * (bloom + wave * 0.9 + rim * 1.8 + ring * 0.8);
    float edge = 1.0 - smoothstep(2.2, 2.65, r);
    gl_FragColor = vec4(color * edge, 1.0);
    #include <colorspace_fragment>
    // Light only: as opaque as it is bright, so the page behind stays its own colour.
    gl_FragColor.a = min(max(gl_FragColor.r, max(gl_FragColor.g, gl_FragColor.b)), 1.0);
  }`;

/** Both layers read the same values, so one update moves them together. */
export function bifrost() {
  const uniforms = {
    uTime: { value: 0 }, uFlow: { value: 0 }, uEnergy: { value: 0.5 }, uScan: { value: 0 }, uPrism: { value: 0 },
    uAlarm: { value: 0 }, uSurge: { value: 0 }, uShock: { value: 0 },
    uGold: { value: new Color("#C8A96A") }, uEmerald: { value: new Color("#10B981") }, uIce: { value: new Color("#8FD8E8") }, uCrimson: { value: new Color("#EF4444") },
  };
  return {
    uniforms,
    core: new ShaderMaterial({ uniforms, vertexShader: VERTEX, fragmentShader: CORE }),
    flare: new ShaderMaterial({ uniforms, vertexShader: VERTEX, fragmentShader: FLARE, transparent: true, depthWrite: false, depthTest: false, blending: AdditiveBlending, premultipliedAlpha: true }),
  };
}
