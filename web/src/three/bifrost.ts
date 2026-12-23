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
  uniform float uTime, uFlow, uEnergy, uScan, uAlarm, uSurge, uShock, uIgnite, uWarm, uFlash, uHead, uTail, uRest, uGlass;
  uniform vec2 uSize, uSheath;
  uniform vec3 uCyan, uViolet, uMagenta, uGold, uCrimson, uChampagne;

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

/** Cyan at the upper left, then violet, then champagne gold at the lower right, and the same way back. No seam and no wedges. */
const RIM_HUE = /* glsl */ `
  vec3 rimHue(float angle) {
    float t = 0.5 - 0.5 * cos(angle - 2.35 - 0.25 * sin(uTime * 0.18));
    vec3 hue = mix(uCyan, uViolet, smoothstep(0.02, 0.5, t));
    hue = mix(hue, uChampagne, smoothstep(0.5, 0.96, t));
    return mix(mix(hue, uChampagne, uWarm * 0.6), uCrimson, uAlarm);
  }`;

/** The lens behind the blades: deep glass with a small white heart. Smooth, with no grain in it. As a portal it is dark glass with light only at its rim. */
const CORE = /* glsl */ `${SHARED}${RIM_HUE}
  varying vec2 at;
  void main() {
    float r = length(at) / 1.75;
    float angle = atan(at.y, at.x);
    if (uGlass > 0.5) {
      vec3 hue = rimHue(angle);
      float edge = max(0.0, 1.0 - r);
      float glow = (exp(-edge * 30.0) * 0.8 + exp(-edge * 8.0) * 0.27 + exp(-edge * 2.6) * 0.06) * uEnergy;
      // Two wide, faint bands of the studio, as a pane reflects them.
      float slant = at.x * 0.42 + at.y;
      float sheen = smoothstep(0.35, 0.9, slant) * (1.0 - smoothstep(1.0, 1.5, slant)) * 0.05 + smoothstep(-1.0, -0.8, slant) * (1.0 - smoothstep(-0.72, -0.5, slant)) * 0.025;
      float behind = fract((angle - uTime * 5.0) / 6.2832);
      float lit = exp(-r * r * (9.0 - uIgnite * 6.0)) * uIgnite * 0.9 + uSurge * exp(-r * r * 3.0) * 0.8;
      vec3 light = hue * glow * (1.0 + uAlarm * 0.5 * sin(uTime * 5.0)) + vec3(0.62, 0.72, 1.0) * sheen;
      light += vec3(1.0, 0.95, 0.85) * pow(behind, 9.0) * exp(-edge * 7.0) * uScan * 0.8;
      light += mix(hue, vec3(1.0), 0.6) * lit + vec3(1.0, 0.98, 0.93) * uFlash * (0.72 - r * 0.4);
      float body = mix(0.66, 0.9, smoothstep(0.2, 1.0, r));
      gl_FragColor = vec4(vec3(0.007, 0.009, 0.022) + light, min(1.0, max(body, max(light.r, max(light.g, light.b)))));
      #include <colorspace_fragment>
      return;
    }
    vec2 way = vec2(cos(angle), sin(angle));
    float sway = noise(vec3(way * 0.8, uFlow * 0.3)) - 0.5;
    vec3 tint = prism((angle + 1.1 * r) / 6.2832 + sway * 0.4 - uTime * 0.03);
    float veil = exp(-r * 2.3) * 0.72 + smoothstep(0.3, 1.0, r) * 0.3;
    // Three wide, soft folds of light that turn slowly, like oil on glass.
    float fold = 0.5 + 0.5 * sin(angle * 3.0 + 5.0 * r - uFlow * 0.7 + sway * 2.0);
    float heart = exp(-r * r * (150.0 - uIgnite * 135.0)) * 1.8 + exp(-r * 9.0) * (0.42 + uIgnite * 1.2);
    float behind = fract((angle - uTime * 5.0) / 6.2832);
    vec3 color = tint * veil * (0.62 + fold * 0.5) * uEnergy * (0.9 + uIgnite);
    color += mix(vec3(1.0, 0.985, 0.95), uCrimson * 1.5, uAlarm * 0.8) * heart * min(uEnergy, 1.3);
    color += vec3(1.0, 0.94, 0.82) * pow(behind, 9.0) * uScan * 0.7;
    color *= 1.0 + uAlarm * 0.4 * sin(uTime * 5.0);
    color += vec3(1.0, 0.98, 0.93) * uFlash * (0.62 - r * 0.45);
    gl_FragColor = vec4(vec3(0.012, 0.014, 0.034) + color, 1.0);
    #include <colorspace_fragment>
  }`;

/** What spills out in front: the coloured rim of the opening, a soft halo, the filaments of ignition and the shock wave. */
const FLARE = /* glsl */ `${SHARED}${RIM_HUE}
  varying vec2 at;
  void main() {
    float r = length(at);
    float angle = atan(at.y, at.x);
    float turn = angle / 6.2832 - uTime * 0.03;
    // Red leads and blue trails a little, as at the edge of a lens.
    vec3 split = vec3(r - 1.722, r - 1.71, r - 1.698);
    vec3 line = exp(-pow(split * 60.0, vec3(2.0)));
    vec3 color = (prism(turn) * 0.75 + 0.25) * line * (0.95 + uIgnite) * uEnergy;
    color += prism(turn + 0.06) * (exp(-abs(r - 1.71) * 9.0) * 0.4 + exp(-r * 1.7) * 0.2 * uEnergy);
    // The portal keeps a thin line and a short, soft edge. Nothing spills over the metal.
    color = mix(color, rimHue(angle) * (line * 0.55 + exp(-abs(r - 1.71) * 11.0) * 0.26) * uEnergy, uGlass);
    float pulled = 0.0;
    if (uIgnite > 0.001) pulled = threads(angle, r, 2.8, 3.4, uTime * 3.4, 4.0);
    pulled *= uIgnite * smoothstep(0.25, 0.7, r) * (1.0 - smoothstep(2.3, 3.0, r)) * 1.2;
    float burst = uSurge * exp(-r * r * 0.9) * 0.6;
    float wave = exp(-pow((r - uShock * 4.2) * 7.0, 2.0)) * (1.0 - smoothstep(0.6, 1.0, uShock)) * step(0.001, uShock);
    float behind = fract((angle - uTime * 4.2) / 6.2832);
    float rim = exp(-pow((r - 2.03) * 26.0, 2.0)) * pow(behind, 7.0) * uScan;
    float ring = exp(-pow((r - 2.03) * 20.0, 2.0)) * uAlarm * (0.55 + 0.45 * sin(uTime * 5.0));
    color += prism(turn + r * 0.16) * (pulled + burst + wave * 1.2 + rim * 1.8 + ring * 0.8);
    color += vec3(1.0, 0.98, 0.94) * (uSurge * exp(-r * r * 3.2) * 0.8 + uFlash * exp(-r * r * 0.5) * 0.8);
    gl_FragColor = vec4(color * (1.0 - smoothstep(2.35, 3.15 + uSurge * 0.5, r)) * inside(), 1.0);${LIGHT_ONLY}
  }`;

const STRIP_VERTEX = /* glsl */ `
  varying vec2 at;
  void main() { at = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;

/** One beam on a flat strip: a hard white line with a coloured edge, from cyan through violet to champagne gold. */
const BEAM = /* glsl */ `${SHARED}
  uniform float uWidth;
  varying vec2 at;
  void main() {
    float along = at.x;
    float y = (at.y - 0.5) * uWidth;
    float head = smoothstep(uHead, uHead - 0.12, along) * smoothstep(uTail - 0.3, uTail, along);
    float front = exp(-pow((along - uHead) * 9.0, 2.0)) * step(0.001, uHead) * (1.0 - step(1.3, uTail));
    float power = uRest * 0.8 + head * 1.1 + front;
    float slim = 0.0115 * (1.0 + power * 0.35);
    vec3 off = vec3(y - slim * 0.55, y, y + slim * 0.55);
    vec3 line = exp(-pow(off / slim, vec3(2.0)));
    vec3 hue = mix(uCyan, uViolet, smoothstep(0.02, 0.32, along));
    hue = mix(hue, uGold, smoothstep(0.3, 0.72, along));
    hue = mix(mix(hue, uGold, uWarm * 0.6), uCrimson, uAlarm);
    float sheath = exp(-abs(y) * 26.0) * 0.5 + exp(-abs(y) * uSheath.x) * uSheath.y;
    vec3 color = (line * mix(hue, vec3(1.0), 0.72) * 1.5 + hue * sheath) * power;
    color *= smoothstep(0.0, 0.05, along) * (1.0 - smoothstep(0.86, 1.0, along));
    gl_FragColor = vec4(color, 1.0);${LIGHT_ONLY}
  }`;

/** The crisp ring that the beam passes through. A pulse sends a second one outward. */
const RING = /* glsl */ `${SHARED}
  uniform float uAge;
  varying vec2 at;
  void main() {
    float r = length(at);
    float angle = atan(at.y, at.x);
    vec3 split = vec3(r - 0.868, r - 0.86, r - 0.852);
    vec3 line = exp(-pow(split * 90.0, vec3(2.0)));
    vec3 color = (prism(angle / 6.2832 + uAge * 0.5 + uTime * 0.04) * 0.6 + 0.4) * line * 1.25 + prism(angle / 6.2832 + uTime * 0.04) * exp(-abs(r - 0.86) * 13.0) * 0.32;
    float shown = uAge > 0.0 ? smoothstep(0.0, 0.1, uAge) * (1.0 - smoothstep(0.4, 1.0, uAge)) : max(uRest, uSurge);
    gl_FragColor = vec4(color * shown, 1.0);${LIGHT_ONLY}
  }`;

const FLAT_VERTEX = /* glsl */ `
  varying vec2 at;
  void main() { at = position.xz; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;

/** The quiet floor that the portal stands on: a fine grid that fades into the dark, and the shadow under the pedestal. */
const FLOOR = /* glsl */ `${SHARED}
  varying vec2 at;
  void main() {
    vec2 cell = abs(fract(at / 0.8 - 0.5) - 0.5) / (fwidth(at / 0.8) * 1.1);
    float grid = 1.0 - min(min(cell.x, cell.y), 1.0);
    float far = length(at * vec2(0.75, 1.0));
    float shown = 1.0 - smoothstep(1.6, 6.2, far);
    vec2 foot = abs(at) - vec2(2.2, 1.0);
    float shade = exp(-max(length(max(foot, 0.0)), 0.0) * 2.2);
    vec3 pool = mix(uViolet, uChampagne, smoothstep(-2.0, 2.6, at.x)) * exp(-dot(at * vec2(0.42, 0.62), at * vec2(0.42, 0.62))) * 0.09 * uEnergy;
    vec3 color = vec3(0.0052, 0.006, 0.0125) * (1.0 - shade * 0.7) + mix(pool, uCrimson * 0.05, uAlarm) + vec3(0.32, 0.37, 0.58) * grid * 0.11 * (1.0 - shade * 0.6);
    gl_FragColor = vec4(color, shown);
    #include <colorspace_fragment>
  }`;

/** What the polished plate below the start page's gate reflects: the gate as a soft band of light, in line with it. */
const PLATE = /* glsl */ `${SHARED}
  uniform float uYaw;
  varying vec2 at;
  void main() {
    float along = at.x * cos(uYaw) - at.y * sin(uYaw);
    float across = at.x * sin(uYaw) + at.y * cos(uYaw);
    float r = length(at);
    vec3 hue = mix(mix(uCyan, uViolet, smoothstep(-1.2, 0.0, along)), uChampagne, smoothstep(0.0, 1.2, along));
    float band = exp(-across * across * 9.0) * (1.0 - smoothstep(0.7, 1.55, abs(along)));
    float ring = exp(-abs(r - 1.7) * 14.0) * 0.1;
    vec3 color = (hue * band * (0.12 + uSurge * 0.5 + uIgnite * 0.25) + uChampagne * ring * (1.0 + uSurge)) * uEnergy;
    gl_FragColor = vec4(color * (1.0 - smoothstep(1.86, 1.96, r)), 1.0);${LIGHT_ONLY}
  }`;

/** The shadow around the plate, on a light wall as on a dark one. */
const SHADOW = /* glsl */ `
  precision highp float;
  varying vec2 at;
  void main() { gl_FragColor = vec4(0.02, 0.022, 0.05, 0.34 * exp(-pow(max(0.0, length(at) - 1.5) * 1.9, 2.0)) * (1.0 - smoothstep(2.4, 3.2, length(at)))); }`;

export const BEAM_LENGTH = 6.6;
export const BEAM_WIDTH = 1.3;

/** All layers read the same values, so one update moves them together. */
export function bifrost(portal = false) {
  const uniforms = {
    uTime: { value: 0 }, uFlow: { value: 0 }, uEnergy: { value: 0.8 }, uScan: { value: 0 }, uAlarm: { value: 0 }, uSurge: { value: 0 }, uShock: { value: 0 },
    uIgnite: { value: 0 }, uWarm: { value: 0 }, uFlash: { value: 0 }, uHead: { value: 0 }, uTail: { value: 0 }, uRest: { value: 0 }, uGlass: { value: 0 }, uSize: { value: new Vector2(1, 1) }, uSheath: { value: new Vector2(8, 0.06) },
    uCyan: { value: new Color(PRISM[0]) }, uViolet: { value: new Color(PRISM[1]) }, uMagenta: { value: new Color(PRISM[2]) }, uGold: { value: new Color(PRISM[3]) }, uCrimson: { value: new Color("#EF4444") }, uChampagne: { value: new Color("#E5B45C") },
  };
  const light = (vertexShader: string, fragmentShader: string, more = {}) => new ShaderMaterial({
    uniforms: { ...uniforms, ...more }, vertexShader, fragmentShader, transparent: true, depthWrite: false, depthTest: false, side: DoubleSide, blending: AdditiveBlending, premultipliedAlpha: true,
  });
  return {
    uniforms,
    core: new ShaderMaterial({ uniforms, vertexShader: VERTEX, fragmentShader: CORE, transparent: portal }),
    flare: light(VERTEX, FLARE),
    beam: light(STRIP_VERTEX, BEAM, { uWidth: { value: BEAM_WIDTH } }),
    halo: light(VERTEX, RING, { uAge: { value: 0 } }),
    wave: light(VERTEX, RING, { uAge: { value: 0 } }),
    floor: new ShaderMaterial({ uniforms, vertexShader: FLAT_VERTEX, fragmentShader: FLOOR, transparent: true, depthWrite: false }),
    plate: light(FLAT_VERTEX, PLATE, { uYaw: { value: 0 } }),
    shadow: new ShaderMaterial({ vertexShader: FLAT_VERTEX, fragmentShader: SHADOW, transparent: true, depthWrite: false }),
  };
}
