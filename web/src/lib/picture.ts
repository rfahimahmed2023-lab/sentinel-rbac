const SIDE = 256;
/** As base64 this stays below the server's limit of 64 KB of text. */
const MAX_BYTES = 47 * 1024;
const MAX_FILE = 20 * 1024 * 1024;

const encode = (canvas: HTMLCanvasElement, type: string, quality: number) => new Promise<Blob | null>((done) => canvas.toBlob(done, type, quality));

async function dataUrl(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let text = "";
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return `data:${blob.type};base64,${btoa(text)}`;
}

/**
 * Turns any picture the browser can open into a small square one, before anything is sent. Drawing it again also
 * drops what the file says about where and when it was taken.
 */
export async function squarePicture(file: File): Promise<string> {
  if (!file.type.startsWith("image/")) throw new Error("Choose a picture, such as a JPEG, PNG or WebP file.");
  if (file.size > MAX_FILE) throw new Error("Choose a picture below 20 MB.");
  const source = await createImageBitmap(file).catch(() => { throw new Error("This browser cannot open that picture. Try a JPEG or PNG file."); });
  const canvas = Object.assign(document.createElement("canvas"), { width: SIDE, height: SIDE });
  const context = canvas.getContext("2d");
  if (!context) throw new Error("This browser cannot edit pictures.");
  const side = Math.min(source.width, source.height);
  context.imageSmoothingQuality = "high";
  // JPEG has no transparency, and clear areas would turn black.
  context.fillStyle = "#fff";
  context.fillRect(0, 0, SIDE, SIDE);
  context.drawImage(source, (source.width - side) / 2, (source.height - side) / 2, side, side, 0, 0, SIDE, SIDE);
  source.close();
  for (const type of ["image/webp", "image/jpeg"]) {
    for (const quality of [0.86, 0.7, 0.5, 0.3]) {
      const blob = await encode(canvas, type, quality);
      // A browser that cannot write WebP returns a PNG instead.
      if (blob?.type !== type) break;
      if (blob.size <= MAX_BYTES) return dataUrl(blob);
    }
  }
  throw new Error("This picture stays too large. Try another one.");
}
