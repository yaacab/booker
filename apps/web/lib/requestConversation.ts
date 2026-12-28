export type ConversationRole = "customer" | "performer" | "venue";

export function requestConversationHref(role: ConversationRole, requestId: string): string {
  return `/cabinet/${role}/messages?request=${encodeURIComponent(requestId)}`;
}

// Persisted entity IDs are at most 36 characters. Never build a request route
// from a URL delimiter, arbitrary segment, or value absent from the scoped inbox.
export function isConversationEntityId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,36}$/.test(value);
}
