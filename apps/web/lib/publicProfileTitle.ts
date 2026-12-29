export function artistProfileTitle(name?: string | null): string {
  return name ? `${name} · Букер` : "Артист · Букер";
}

export function venueProfileTitle(name?: string | null): string {
  return name ? `${name} — площадка · Букер` : "Площадка · Букер";
}
