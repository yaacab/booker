const ROOT = "/event-studio/interiors/";
const FORMATS = new Set(["private", "wedding", "corporate", "birthday", "concert", "other"]);
const RIDER_ART: Record<string, string> = {
  "Звук": "sound",
  "Свет": "light",
  "Сцена": "stage",
  "Гримёрка": "green-room",
  "Техника": "equipment",
  "Трансфер": "transfer",
};

type PieceArt = "format" | "date" | "guests" | "artist" | "venue" | "rider" | "budget";
type EmptyKind = "defer" | "skeleton" | "error" | "empty";

/** Decorative artwork only; all displayed values and supplier facts come from the caller. */
export function m04InteriorImage(piece: PieceArt, key: string, mediaUrl?: string | null, kind?: EmptyKind): string | undefined {
  if (kind) return undefined;
  if (piece === "format") return `${ROOT}format-${FORMATS.has(key) ? key : "other"}.webp`;
  if (piece === "date") return `${ROOT}date-city.webp`;
  if (piece === "guests") return `${ROOT}guests.webp`;
  if (piece === "budget") return `${ROOT}budget.webp`;
  if (piece === "rider") {
    const art = RIDER_ART[key];
    return art ? `${ROOT}rider-${art}.webp` : undefined;
  }
  if (piece === "artist") return mediaUrl?.trim() || `${ROOT}artist-placeholder.webp`;
  return mediaUrl?.trim() || `${ROOT}venue-placeholder.webp`;
}
