/** HEIMDALL in the Elder Futhark, three times around the gate, which makes 24 signs: as many as the alphabet has. */
type Stroke = readonly [x1: number, y1: number, x2: number, y2: number];
const SIGNS: Record<string, Stroke[]> = {
  H: [[-0.4, -0.7, -0.4, 0.7], [0.4, -0.7, 0.4, 0.7], [-0.4, 0.3, 0.4, -0.2]],
  E: [[-0.45, -0.7, -0.45, 0.7], [0.45, -0.7, 0.45, 0.7], [-0.45, 0.7, 0, 0.3], [0, 0.3, 0.45, 0.7]],
  I: [[0, -0.7, 0, 0.7]],
  M: [[-0.45, -0.7, -0.45, 0.7], [0.45, -0.7, 0.45, 0.7], [-0.45, 0.7, 0.45, 0], [-0.45, 0, 0.45, 0.7]],
  D: [[-0.45, -0.7, -0.45, 0.7], [0.45, -0.7, 0.45, 0.7], [-0.45, 0.7, 0.45, -0.7], [-0.45, -0.7, 0.45, 0.7]],
  A: [[-0.25, -0.7, -0.25, 0.7], [-0.25, 0.7, 0.3, 0.35], [-0.25, 0.25, 0.3, -0.1]],
  L: [[-0.2, -0.7, -0.2, 0.7], [-0.2, 0.7, 0.3, 0.3]],
};
export const RUNES = [..."HEIMDALL".repeat(3)].map((letter) => SIGNS[letter]!);
/** Every stroke with the sign it belongs to. */
export const STROKES = RUNES.flatMap((strokes, rune) => strokes.map((stroke) => ({ rune, stroke })));
