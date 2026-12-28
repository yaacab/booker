export type AvailabilityState = "available" | "tentative" | "hold" | "busy" | "on_request";

export type EventStudioDraft = {
  assemblyV5?: import("./v5Adapter").VisualDraft;
  title: string;
  kind: string;
  city: string;
  district?: string;
  address?: string;
  metro?: string;
  date: string;
  startsAt: string;
  endsAt: string;
  guests: number;
  venueId?: string;
  talentIds: string[];
  requirements: string[];
  version: number;
};

export type TalentItem = {
  mediaUrl?: string;
  id: string;
  name: string;
  categoryCode: string;
  roleLabel: string;
  honorariumFrom: number | null;
  verified: boolean;
  availability: AvailabilityState;
  availabilityLabel: string;
  confirmedAt: string | null;
  initials: string;
  tone: string;
};

export type VenueItem = {
  mediaUrl?: string;
  id: string;
  name: string;
  city: string;
  district?: string;
  address?: string;
  metro?: string;
  honorariumFrom: number | null;
  availabilityLabel?: string;
  halls?: { id: string; name: string; capacity: number | null }[];
};

export type BudgetHint = {
  currency: "RUB";
  /** Sum of available public starting tariffs, never an event quote. */
  knownSubtotalRub: number | null;
  pricedCount: number;
  unknownCount: number;
};

export type SaveStatus = "saving" | "saved" | "error" | "offline" | "conflict";

export const STUDIO_STAGES = ["Основа", "Место", "Команда", "Детали", "Проверка"] as const;
export type StudioStage = (typeof STUDIO_STAGES)[number];

export const EMPTY_DRAFT: EventStudioDraft = {
  title: "",
  kind: "Свадьба",
  city: "Москва",
  date: "",
  startsAt: "17:00",
  endsAt: "23:30",
  guests: 80,
  talentIds: [],
  requirements: ["Звук и свет", "Кейтеринг"],
  version: 1,
};
