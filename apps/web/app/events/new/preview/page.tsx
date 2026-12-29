import { notFound } from "next/navigation";
import { SmartBuildPreviewClient } from "@/components/event-studio/SmartBuildPreviewClient";

export const dynamic = "force-dynamic";
export const metadata = { title:"Предварительный подбор", robots:{index:false,follow:false} };

export default function PreviewPage() {
  // A local/test-only opt-in in both web and API. No query flag or static build bypass.
  if (!["local","test"].includes(process.env.BOOKER_RUNTIME_ENV ?? "") ||
      process.env.BOOKER_EVENT_BUILD_PREVIEW_ENABLED !== "1" ||
      process.env.NEXT_PUBLIC_BOOKER_EVENT_BUILD_PREVIEW_ENABLED !== "1") notFound();
  return <SmartBuildPreviewClient />;
}
