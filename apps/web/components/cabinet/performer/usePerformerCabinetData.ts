"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, getActiveOrg, getToken, setActiveOrg, trackClientEvent } from "@/lib/api";
import { cabinetPathForKind } from "@/lib/cabinetRoutes";
import type {
  CalendarConflict,
  PerformerBooking,
  PerformerDealRoom,
  PerformerRequest,
  ProfileCompleteness,
} from "./types";

const ACTIVE_DEAL_STATUSES = new Set(["Negotiation", "DateHeld", "AwaitingContract", "AwaitingPayment"]);
const UPCOMING_STATUSES = new Set(["Confirmed", "InProgress", "DateHeld", "AwaitingPayment", "AwaitingContract"]);
const CONFLICT_STATUSES = new Set(["Confirmed", "InProgress", "DateHeld"]);
const HOLD_SOON_MS = 48 * 3600_000;
const CONFLICT_WINDOW_MS = 4 * 3600_000;

export function usePerformerCabinetData() {
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [email, setEmail] = useState("");
  const [orgName, setOrgName] = useState("");
  const [orgId, setOrgId] = useState("");
  const [role, setRole] = useState("");
  const [requests, setRequests] = useState<PerformerRequest[]>([]);
  const [bookings, setBookings] = useState<PerformerBooking[]>([]);
  const [dealRooms, setDealRooms] = useState<PerformerDealRoom[]>([]);
  const [missingDealRoomIds, setMissingDealRoomIds] = useState<string[]>([]);
  const [dealDetailsLoading, setDealDetailsLoading] = useState(false);
  const dealDetailsGeneration = useRef(0);
  const [completeness, setCompleteness] = useState<ProfileCompleteness | null>(null);
  const [profileReadiness, setProfileReadiness] = useState<"loading" | "matched" | "absent" | "unknown">("loading");
  const [summaryArtistName, setSummaryArtistName] = useState("");
  const [offerError, setOfferError] = useState<{ requestId: string; message: string } | null>(null);
  const [offerBusy, setOfferBusy] = useState<string | null>(null);
  const [artistId, setArtistId] = useState("");

  const load = useCallback(async () => {
    if (!getToken()) {
      setError("Нужен вход");
      setReady(true);
      return;
    }
    const generation = ++dealDetailsGeneration.current;
    setDealDetailsLoading(true);
    setCompleteness(null);
    setProfileReadiness("loading");
    try {
      const me = await api<{
        email: string;
        organizations?: { id: string; name: string; kind: string; role?: string }[];
        active_organization_id?: string;
      }>("/me");
      setEmail(me.email);
      const activeOrgId = getActiveOrg() || me.active_organization_id || me.organizations?.[0]?.id;
      const org = me.organizations?.find((o) => o.id === activeOrgId) || me.organizations?.[0];
      if (!org) {
        setError("Нет организации");
        setReady(true);
        return;
      }
      if (org.kind !== "artist") {
        router.replace(cabinetPathForKind(org.kind));
        return;
      }
      setActiveOrg(org.id);
      setOrgId(org.id);
      setOrgName(org.name);
      setRole(org.role || "");
      const q = `?organization_id=${encodeURIComponent(org.id)}`;
      const [rq, bk, comp, targets] = await Promise.all([
        api<{ items: PerformerRequest[] }>(`/requests${q}`),
        api<{ items: PerformerBooking[] }>(`/bookings${q}`),
        api<ProfileCompleteness>(`/organizations/${encodeURIComponent(org.id)}/supply-completeness`).catch(() => null),
        api<{ items: { resource_type: string; resource_id: string; label: string }[] }>(
          `/organizations/${encodeURIComponent(org.id)}/calendar-targets`,
        ),
      ]);
      if (generation !== dealDetailsGeneration.current || getActiveOrg() !== org.id) return;
      setRequests(rq.items);
      setBookings(bk.items);
      const artists = targets.items.filter((t) => t.resource_type === "artist");
      const artist = artists[0];
      setArtistId(artist?.resource_id || "");
      setSummaryArtistName(artists.length > 1 ? artist?.label || "" : "");
      // Readiness belongs to one profile, not the whole organization. A stale
      // or differently scoped reply must not become the first target's score.
      const valid = comp?.applicable === true && typeof comp.score === "number"
        && Number.isFinite(comp.score) && comp.score >= 0 && comp.score <= 100
        && Array.isArray(comp.items);
      const matched = valid && artist && comp.resource_type === "artist"
        && comp.resource_id === artist.resource_id;
      const absent = valid && !artist && comp.resource_type === undefined
        && comp.resource_id === undefined && comp.eligible === false && comp.score < 100
        && comp.items.some(item => item.id === "catalog_profile" && item.done === false);
      setCompleteness(matched || absent ? comp : null);
      setProfileReadiness(matched ? "matched" : absent ? "absent" : "unknown");
      const activeBookings = bk.items.filter((b) => ACTIVE_DEAL_STATUSES.has(b.status));
      const rooms = await Promise.all(
        activeBookings.map((b) =>
          api<PerformerDealRoom>(`/deal-room/${b.id}`).catch(() => null),
        ),
      );
      if (generation === dealDetailsGeneration.current) {
        setDealRooms(rooms.filter((r): r is PerformerDealRoom => r != null));
        setMissingDealRoomIds(activeBookings.filter((_, index) => rooms[index] === null).map((b) => b.id));
      }
      trackClientEvent("cabinet.viewed", { kind: "performer" });
      setError("");
    } catch (err) {
      if (generation === dealDetailsGeneration.current) {
        setCompleteness(null);
        setProfileReadiness("unknown");
        setError(err instanceof Error ? err.message : "Ошибка");
      }
    } finally {
      if (generation === dealDetailsGeneration.current) setDealDetailsLoading(false);
      setReady(true);
    }
  }, [router]);

  useEffect(() => {
    void load();
  }, [load]);

  async function retryMissingDealRooms() {
    if (!missingDealRoomIds.length || dealDetailsLoading || getActiveOrg() !== orgId) return;
    const generation = dealDetailsGeneration.current;
    setDealDetailsLoading(true);
    try {
      const rooms = await Promise.all(missingDealRoomIds.map((id) =>
        api<PerformerDealRoom>(`/deal-room/${id}`).catch(() => null),
      ));
      if (generation !== dealDetailsGeneration.current || getActiveOrg() !== orgId) return;
      const recovered = rooms.filter((room): room is PerformerDealRoom => room != null);
      setDealRooms((current) => [...current.filter((room) => !recovered.some((next) => next.booking_id === room.booking_id)), ...recovered]);
      setMissingDealRoomIds(missingDealRoomIds.filter((_, index) => rooms[index] === null));
    } finally {
      if (generation === dealDetailsGeneration.current) setDealDetailsLoading(false);
    }
  }

  const now = Date.now();

  const newRequests = useMemo(
    () =>
      requests
        .filter((r) => !r.offer_id && !r.booking_id && !["Cancelled", "Declined", "Expired", "Completed"].includes(r.status))
        .sort((a, b) => (a.event_date || "").localeCompare(b.event_date || "")),
    [requests],
  );

  const awaitingResponse = useMemo(
    () =>
      dealRooms.filter(
        (d) => d.status === "Negotiation" && d.quote.supplier_ack && !d.quote.customer_ack,
      ),
    [dealRooms],
  );

  const expiringOffers = useMemo(
    () =>
      dealRooms
        .filter((d) => {
          if (d.hold?.status !== "active" || !d.hold.expires_at) return false;
          const diff = new Date(d.hold.expires_at).getTime() - now;
          return diff > 0 && diff <= HOLD_SOON_MS;
        })
        .sort(
          (a, b) =>
            new Date(a.hold!.expires_at).getTime() - new Date(b.hold!.expires_at).getTime(),
        ),
    [dealRooms, now],
  );

  const activeHolds = useMemo(
    () =>
      dealRooms
        .filter((d) => d.hold?.status === "active" && d.hold.expires_at)
        .sort(
          (a, b) =>
            new Date(a.hold!.expires_at).getTime() - new Date(b.hold!.expires_at).getTime(),
        ),
    [dealRooms],
  );

  const upcomingPerformances = useMemo(
    () =>
      bookings
        .filter(
          (b) =>
            b.event_date &&
            UPCOMING_STATUSES.has(b.status) &&
            new Date(b.event_date).getTime() >= now - 86_400_000,
        )
        .sort((a, b) => new Date(a.event_date!).getTime() - new Date(b.event_date!).getTime())
        .slice(0, 6),
    [bookings, now],
  );

  const calendarConflicts = useMemo(() => {
    const active = bookings.filter(
      (b) => b.event_date && CONFLICT_STATUSES.has(b.status),
    );
    const out: CalendarConflict[] = [];
    for (let i = 0; i < active.length; i++) {
      for (let j = i + 1; j < active.length; j++) {
        const aTime = new Date(active[i].event_date!).getTime();
        const bTime = new Date(active[j].event_date!).getTime();
        if (Math.abs(aTime - bTime) < CONFLICT_WINDOW_MS) {
          out.push({
            booking_id: active[i].id,
            event_title: active[i].event_title,
            event_date: active[i].event_date!,
            conflict_with: active[j].event_title,
            conflict_booking_id: active[j].id,
          });
        }
      }
    }
    return out;
  }, [bookings]);

  const profileIncomplete =
    completeness?.applicable && completeness.score < 100 ? completeness : null;

  const empty =
    ready &&
    !error &&
    missingDealRoomIds.length === 0 &&
    newRequests.length === 0 &&
    awaitingResponse.length === 0 &&
    expiringOffers.length === 0 &&
    activeHolds.length === 0 &&
    upcomingPerformances.length === 0 &&
    calendarConflicts.length === 0 &&
    (profileReadiness === "matched" || profileReadiness === "absent") &&
    !profileIncomplete;

  async function sendOffer(item: PerformerRequest, amount?: number) {
    setOfferError(null);
    if (!item.slot_id) {
      setOfferError({ requestId: item.id, message: "Нет свободного слота для оффера" });
      return;
    }
    const honorarium = amount ?? item.honorarium_rub;
    if (!honorarium || honorarium <= 0) {
      setOfferError({ requestId: item.id, message: "Укажите сумму предложения" });
      return;
    }
    setOfferBusy(item.id);
    try {
      const res = await api<{ booking_id: string }>(`/requests/${item.id}/offers`, {
        method: "POST",
        body: JSON.stringify({ honorarium_rub: honorarium, slot_id: item.slot_id }),
      });
      trackClientEvent("cabinet.offer_sent", { request_id: item.id });
      window.location.href = `/deals/${res.booking_id}`;
    } catch {
      setOfferError({ requestId: item.id, message: "Не удалось создать предложение. Попробуйте ещё раз." });
    } finally {
      setOfferBusy(null);
    }
  }

  return {
    ready,
    error,
    email,
    orgName,
    orgId,
    role,
    artistId,
    requests,
    bookings,
    newRequests,
    awaitingResponse,
    negotiations: dealRooms.filter(d=>d.status==="Negotiation"),
    expiringOffers,
    activeHolds,
    dealDetailsPartial: missingDealRoomIds.length > 0,
    dealDetailsLoading,
    retryMissingDealRooms,
    upcomingPerformances,
    calendarConflicts,
    profileIncomplete,
    profileReadiness,
    summaryArtistName,
    profileCompleteness: completeness?.applicable ? completeness : null,
    empty,
    offerBusy,
    offerError,
    sendOffer,
    reload: load,
  };
}
