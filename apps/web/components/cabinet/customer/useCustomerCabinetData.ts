"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, getActiveOrg, getToken, setActiveOrg, trackClientEvent } from "@/lib/api";
import { cabinetPathForKind } from "@/lib/cabinetRoutes";
import type { CustomerBooking, CustomerDealRoom, CustomerEvent } from "./types";
import type { PlanningEvent } from "../PlanningPriorities";

const DEAL_ROOM_STATUSES = new Set(["Negotiation", "DateHeld", "AwaitingContract", "AwaitingPayment"]);
const HOLD_SOON_MS = 48 * 3600_000;

async function readDealRooms(ids: string[]) {
  const results = await Promise.allSettled(ids.map((id) => api<CustomerDealRoom>(`/deal-room/${id}`)));
  return {
    rooms: results.flatMap((result) => result.status === "fulfilled" ? [result.value] : []),
    failedIds: ids.filter((_, index) => results[index].status === "rejected"),
  };
}

export function useCustomerCabinetData() {
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [email, setEmail] = useState("");
  const [fullName, setFullName] = useState("");
  const [orgName, setOrgName] = useState("");
  const [events, setEvents] = useState<CustomerEvent[]>([]);
  const [dealRooms, setDealRooms] = useState<CustomerDealRoom[]>([]);
  const [failedDealRoomIds, setFailedDealRoomIds] = useState<string[]>([]);
  const [retryingDealRooms, setRetryingDealRooms] = useState(false);
  const dealRoomsPartial = failedDealRoomIds.length > 0;
  const loadGeneration = useRef(0);
  const loadedDealScope = useRef<{ generation: number; token: string; orgId: string } | null>(null);
  const [planningEvents,setPlanningEvents]=useState<PlanningEvent[]>([]);
  const [planningError,setPlanningError]=useState("");

  const load = useCallback(async () => {
    const generation = ++loadGeneration.current;
    loadedDealScope.current = null;
    setRetryingDealRooms(false);
    const token = getToken();
    let expectedOrgId = getActiveOrg();
    const isCurrent = () => generation === loadGeneration.current && getToken() === token && getActiveOrg() === expectedOrgId;
    if (!token) {
      setError("Нужен вход");
      setReady(true);
      return;
    }
    try {
      const me = await api<{
        email: string;
        full_name?: string;
        organizations?: { id: string; name: string; kind: string }[];
        active_organization_id?: string;
      }>("/me");
      // WorkspaceSwitcher may select the server default while no org is stored yet.
      if (generation !== loadGeneration.current || getToken() !== token ||
          (expectedOrgId !== null && getActiveOrg() !== expectedOrgId)) return;
      expectedOrgId = getActiveOrg();
      setEmail(me.email);
      setFullName((me.full_name || "").trim());
      const activeOrgId = getActiveOrg() || me.active_organization_id || me.organizations?.[0]?.id;
      const org = me.organizations?.find((o) => o.id === activeOrgId) || me.organizations?.[0];
      if (!org) {
        setError("Нет организации");
        setReady(true);
        return;
      }
      if (org.kind !== "customer") {
        router.replace(cabinetPathForKind(org.kind));
        return;
      }
      setActiveOrg(org.id);
      expectedOrgId = org.id;
      setOrgName(org.name);
      const q = `?organization_id=${encodeURIComponent(org.id)}`;
      const [ev, bk] = await Promise.all([
        api<{ items: CustomerEvent[] }>(`/events${q}`),
        api<{ items: CustomerBooking[] }>(`/bookings${q}`),
      ]);
      if (!isCurrent()) return;
      setEvents(ev.items);
      const upcoming=ev.items.filter(e=>!["Cancelled","Completed"].includes(e.status)&&new Date(e.event_date).getTime()>=Date.now()-86400000).sort((a,b)=>new Date(a.event_date).getTime()-new Date(b.event_date).getTime()).slice(0,8);
      const planning=await Promise.allSettled(upcoming.map(e=>api<PlanningEvent>(`/events/${e.id}`)));
      if (!isCurrent()) return;
      setPlanningEvents(planning.flatMap(r=>r.status==="fulfilled"?[r.value]:[]));
      setPlanningError(planning.some(r=>r.status==="rejected")?"Не удалось загрузить состав некоторых событий. Откройте событие, чтобы проверить заявки.":"");
      const activeBookings = bk.items.filter((b) => DEAL_ROOM_STATUSES.has(b.status));
      const { rooms, failedIds } = await readDealRooms(activeBookings.map((b) => b.id));
      if (!isCurrent()) return;
      loadedDealScope.current = { generation, token, orgId: org.id };
      setDealRooms(rooms);
      setFailedDealRoomIds(failedIds);
      trackClientEvent("cabinet.viewed", { kind: "customer" });
      setError("");
    } catch (err) {
      if (isCurrent()) setError(err instanceof Error ? err.message : "Ошибка");
    } finally {
      if (isCurrent()) setReady(true);
    }
  }, [router]);

  useEffect(() => {
    void load();
    return () => {
      ++loadGeneration.current;
      loadedDealScope.current = null;
    };
  }, [load]);

  async function retryDealRooms() {
    const scope = loadedDealScope.current;
    if (!scope || retryingDealRooms || !dealRoomsPartial) return;
    const isCurrent = () => loadedDealScope.current === scope &&
      scope.generation === loadGeneration.current && getToken() === scope.token && getActiveOrg() === scope.orgId;
    if (!isCurrent()) return;
    setRetryingDealRooms(true);
    try {
      const { rooms, failedIds } = await readDealRooms(failedDealRoomIds);
      if (!isCurrent()) return;
      setDealRooms((previous) => Array.from(
        new Map([...previous, ...rooms].map((room) => [room.booking_id, room])).values(),
      ));
      setFailedDealRoomIds(failedIds);
    } finally {
      if (scope.generation === loadGeneration.current) setRetryingDealRooms(false);
    }
  }

  const now = Date.now();

  const upcomingEvents = useMemo(
    () =>
      events
        .filter(
          (e) =>
            e.status !== "Draft" &&
            e.status !== "Cancelled" &&
            new Date(e.event_date).getTime() >= now - 86_400_000,
        )
        .sort((a, b) => new Date(a.event_date).getTime() - new Date(b.event_date).getTime())
        .slice(0, 6),
    [events, now],
  );

  const drafts = useMemo(
    () => events.filter((e) => e.status === "Draft").sort((a, b) => b.title.localeCompare(a.title, "ru")),
    [events],
  );

  const newOffers = useMemo(
    () =>
      dealRooms.filter(
        (d) => d.status === "Negotiation",
      ),
    [dealRooms],
  );

  const expiringHolds = useMemo(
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

  const hasEventWithCity = useMemo(
    () =>
      events.some(
        (e) =>
          e.status !== "Cancelled" &&
          Boolean(e.event_date) &&
          Boolean((e.city || "").trim()),
      ),
    [events],
  );

  const needsOnboarding =
    !fullName ||
    !email ||
    !hasEventWithCity ||
    newOffers.length === 0;

  // Keep board visible while onboarding remains — empty shell hid §5 checklist.
  const empty =
    ready &&
    !error &&
    !needsOnboarding &&
    upcomingEvents.length === 0 &&
    drafts.length === 0 &&
    newOffers.length === 0 &&
    expiringHolds.length === 0;

  const showStartCard =
    ready &&
    !error &&
    upcomingEvents.length === 0 &&
    drafts.length === 0 &&
    newOffers.length === 0 &&
    expiringHolds.length === 0;

  return {
    ready,
    error,
    email,
    fullName,
    orgName,
    planningEvents,
    planningError,
    dealRoomsPartial,
    retryingDealRooms,
    retryDealRooms,
    upcomingEvents,
    drafts,
    newOffers,
    expiringHolds,
    hasEventWithCity,
    showStartCard,
    empty,
    reload: load,
  };
}
