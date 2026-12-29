import { MessagesHubClient } from "@/components/MessagesHubClient";

export const metadata = {
  title: "Сообщения площадки",
  robots: { index: false, follow: false },
};

export default async function VenueMessagesPage({ searchParams }: { searchParams: Promise<{ request?: string | string[] }> }) {
  const { request } = await searchParams;
  return <MessagesHubClient role="venue" requestId={request} />;
}
