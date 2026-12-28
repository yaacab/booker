import { MessagesHubClient } from "@/components/MessagesHubClient";

export const metadata = {
  title: "Сообщения",
  robots: { index: false, follow: false },
};

export default async function CustomerMessagesPage({ searchParams }: { searchParams: Promise<{ request?: string | string[] }> }) {
  const { request } = await searchParams;
  return <MessagesHubClient role="customer" requestId={request} />;
}
