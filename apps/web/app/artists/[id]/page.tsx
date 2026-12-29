import type { Metadata } from "next";
import { ArtistProfileClient } from "@/components/ArtistProfileClient";
import { artistProfileTitle } from "@/lib/publicProfileTitle";

const API =
  process.env.BOOKER_INTERNAL_API_URL ||
  process.env.NEXT_PUBLIC_API_URL ||
  "http://127.0.0.1:8000";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  try {
    const res = await fetch(`${API}/artists/${id}`, { next: { revalidate: 300 } });
    if (!res.ok) return { title: { absolute: artistProfileTitle() }, robots: { index: false } };
    const data = (await res.json()) as { name?: string; city?: string; category?: string };
    const title = data.name || "Артист";
    const description = [data.name, data.city, data.category].filter(Boolean).join(" · ");
    return {
      title: { absolute: artistProfileTitle(data.name) },
      description,
      alternates: { canonical: `/artists/${id}` },
      openGraph: {
        title: data.name ? `${data.name} — артист · Букер` : "Артист · Букер",
        description,
        url: `/artists/${id}`,
      },
    };
  } catch {
    return { title: { absolute: artistProfileTitle() } };
  }
}

export default function ArtistPage() {
  return <ArtistProfileClient />;
}
