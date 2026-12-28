import { MessagesHubClient } from "@/components/MessagesHubClient";

export const metadata = {
  title: "Сообщения исполнителя",
  robots: { index: false, follow: false },
};

export default async function PerformerMessagesPage({ searchParams }: { searchParams: Promise<{ request?: string | string[] }> }) {
  const { request } = await searchParams;
  return <MessagesHubClient role="performer" requestId={request} />;
}
