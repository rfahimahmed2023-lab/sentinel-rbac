/**
 * Drop-in slots. A file in src/brand/art replaces the drawing in the code, with no code change:
 *   logo.svg, role-owner.svg, role-admin.svg, role-auditor.svg, role-member.svg
 *   verified.json, locked.json, checking.json   (After Effects, exported with Bodymovin)
 */
const images = import.meta.glob<string>("./art/*.svg", { eager: true, query: "?url", import: "default" });
const animations = import.meta.glob<object>("./art/*.json", { import: "default" });

export const artImage = (name: string): string | undefined => images[`./art/${name}.svg`];
export const artAnimation = (name: string): (() => Promise<object>) | undefined => animations[`./art/${name}.json`];
