import { notFound } from "next/navigation";

// The historical shortcut is retired in every runtime, even when old flags survive.
export const dynamic = "force-dynamic";
export const metadata = { robots: { index: false, follow: false } };
export default function Page() { notFound(); }
