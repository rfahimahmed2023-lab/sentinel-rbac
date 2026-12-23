/**
 * Drop-in slots. A file in src/brand/art replaces the drawing in the code, with no code change:
 *   heimdall-crest.svg, role-owner.svg, role-admin.svg, role-auditor.svg, role-member.svg
 *   bifrost-unlock.json, chain-verified.json, tamper-alert.json   (After Effects, exported with Bodymovin)
 *   metal_brushed_normal.png, metal_brushed_roughness.png         (tileable, scratches running sideways)
 */
const images = import.meta.glob<string>("./art/*.svg", { eager: true, query: "?url", import: "default" });
const textures = import.meta.glob<string>("./art/*.png", { eager: true, query: "?url", import: "default" });
const animations = import.meta.glob<object>("./art/*.json", { import: "default" });

export const artImage = (name: string): string | undefined => images[`./art/${name}.svg`];
export const artTexture = (name: string): string | undefined => textures[`./art/${name}.png`];
export const artAnimation = (name: string): (() => Promise<object>) | undefined => animations[`./art/${name}.json`];
