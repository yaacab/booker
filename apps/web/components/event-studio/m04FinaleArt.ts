const ROOT = "/event-studio/interiors/";
const FORMATS = ["private", "wedding", "corporate", "birthday", "concert", "other"] as const;
const FALLBACK = ROOT + "finale-fallback.svg";

// Decode while the existing gap-closing sequence runs. A stalled or absent
// static file must never hold the confirmed submission screen indefinitely.
export async function resolveFinaleArt(format: string | null): Promise<string> {
  const match = FORMATS.find((candidate) => candidate === format) ?? "other";
  const src = ROOT + `finale-${match}.webp`;
  const image = new Image();
  image.src = src;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      image.decode().then(() => src, () => FALLBACK),
      new Promise<string>((resolve) => { timeout = setTimeout(() => resolve(FALLBACK), 900); }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}
