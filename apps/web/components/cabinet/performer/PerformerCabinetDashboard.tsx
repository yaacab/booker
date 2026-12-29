"use client";

import "../dashboard-details.css";

import { useState } from "react";
import { isWriteRole } from "@/lib/api";
import { cabinetWidgetHeadingId } from "@/lib/cabinetA11y";
import { CabinetPageShell } from "../CabinetPageShell";
import { SupplyCabinetSection } from "../SupplyCabinetSection";
import { ArtistOpportunities } from "../PlanningPriorities";
import { usePerformerCabinetData } from "./usePerformerCabinetData";
import { AwaitingResponseWidget } from "./widgets/AwaitingResponseWidget";
import { CalendarConflictsWidget } from "./widgets/CalendarConflictsWidget";
import { CalendarOverviewWidget } from "./widgets/CalendarOverviewWidget";
import { ExpiringOffersWidget } from "./widgets/ExpiringOffersWidget";
import { HoldsWidget } from "./widgets/HoldsWidget";
import { NewRequestsWidget } from "./widgets/NewRequestsWidget";
import { OpenSlotsWidget } from "./widgets/OpenSlotsWidget";
import { DashboardWidget } from "../DashboardWidget";
import { PortfolioRiderWidget } from "./widgets/PortfolioRiderWidget";
import { ProfileCompletenessWidget } from "./widgets/ProfileCompletenessWidget";
import { PublicationWidget } from "./widgets/PublicationWidget";
import { RequestsInboxWidget } from "./widgets/RequestsInboxWidget";
import { ServicesWidget } from "./widgets/ServicesWidget";
import { UpcomingPerformancesWidget } from "./widgets/UpcomingPerformancesWidget";
import { ReputationWidget } from "../widgets/ReputationWidget";

export type PerformerCabinetSection = "home" | "calendar" | "requests" | "services";

const SECTION_COPY = {
  home: ["Кабинет артиста", "Новые возможности. Больше событий. Твоя аудитория."],
  calendar: ["Календарь артиста", "Управляйте доступностью, чтобы получать больше подходящих заявок."],
  requests: ["Заявки артисту", "Новые запросы от клиентов. Отвечайте, создавайте предложения, получайте события."],
  services: ["Услуги артиста", "Создавайте услуги. Покажите, что входит в выступление, — и упростите бронирование."],
} as const;

export function PerformerCabinetDashboard({ section = "home" }: { section?: PerformerCabinetSection }) {
  const {
    ready, error, email, orgName, orgId, role, artistId, requests, bookings,
    newRequests, awaitingResponse, negotiations, expiringOffers, activeHolds, upcomingPerformances,
    calendarConflicts, profileReadiness, summaryArtistName, profileCompleteness, offerBusy, offerError, sendOffer, reload,
    dealDetailsPartial, dealDetailsLoading, retryMissingDealRooms,
  } = usePerformerCabinetData();
  const [calendarRevision, setCalendarRevision] = useState(0);
  const completenessScore = profileCompleteness?.score;
  const [title, subtitle] = SECTION_COPY[section];
  const showDraftBanner =
    section === "home" &&
    Boolean(profileCompleteness) &&
    profileCompleteness?.publication_enabled === false;
  const canShowPublicProfile = Boolean(artistId && profileReadiness === "matched" && profileCompleteness?.eligible === true && profileCompleteness?.publication_enabled === true);
  const actions = section === "calendar"
    ? [{ href: "#calendar-manage", label: "Открыть свободные даты", primary: true }]
    : section === "requests"
      ? [{ href: "/cabinet/performer/calendar", label: "Открыть календарь" }]
      : section === "services"
        ? isWriteRole(role) ? [{ href: "#performer-service-form", label: "Добавить услугу", primary: true }] : []
        : [{ href: "/cabinet/performer/requests", label: "Открыть заявки", primary: true }, { href: "/cabinet/performer/calendar", label: "Календарь" }, ...(canShowPublicProfile ? [{ href: `/artists/${artistId}`, label: "Смотреть профиль" }] : isWriteRole(role) ? [{ href: "/cabinet/performer/services", label: "Настроить профиль" }] : [])];

  const partialDealsAlert = dealDetailsPartial ? <div className="cabinet-alert">
    <p role="alert">Не удалось загрузить данные некоторых сделок. Проверьте сделки или повторите загрузку.</p>
    <button type="button" className="secondary" disabled={dealDetailsLoading} onClick={() => void retryMissingDealRooms()}>
      {dealDetailsLoading ? "Загружаем сделки…" : "Повторить загрузку сделок"}
    </button>
  </div> : null;

  return <CabinetPageShell
    mode="performer" kindKey="artist" section={section} title={title} subtitle={subtitle}
    ready={ready} error={error} email={email} orgName={orgName} empty={false} emptyState={null}
    actions={actions}
    metrics={section === "home" ? [
      { label: "Новые заявки", value: newRequests.length, hint: "требуют ответа", tone: newRequests.length ? "wait" : "default" },
      { label: "Предстоящие выступления", value: upcomingPerformances.length, hint: "подтверждённые и активные", tone: "ok" },
      { label: "Ждут заказчика",
        value: dealDetailsPartial ? (awaitingResponse.length ? `≥${awaitingResponse.length}` : "—") : awaitingResponse.length,
        hint: dealDetailsPartial ? "часть сделок не загружена" : "предложения отправлены" },
      { label: "Профиль", value: completenessScore != null ? `${completenessScore}%` : "—",
        hint: `${profileReadiness === "unknown" ? "данные не подтверждены" : "готовность к бронированию"}${summaryArtistName ? ` · ${summaryArtistName}` : ""}` },
    ] : undefined}
    lead={section === "calendar" && orgId ? <>
      <CalendarOverviewWidget key={calendarRevision} orgId={orgId} artistId={artistId} bookings={bookings} role={role} />
      <details className="workspace-disclosure" id="calendar-manage">
        <summary>Открыть свободные даты <span aria-hidden="true">＋</span></summary>
        <OpenSlotsWidget orgId={orgId} role={role} orgName={orgName} supplyKind="artist" onChanged={() => { setCalendarRevision(value => value + 1); void reload(); }} />
      </details>
    </> : section === "requests" ? <>
      {partialDealsAlert}
      <RequestsInboxWidget cabinet="performer" offerError={offerError} requests={requests} role={role} offerBusy={offerBusy} onSendOffer={(item, amount) => void sendOffer(item, amount)} />
    </>
      : section === "services" && orgId ? <ServicesWidget orgId={orgId} role={role} />
      : section === "home" ? <>
        {partialDealsAlert}
        <div className="workspace-overview-grid">
          {offerError && <p role="alert">{offerError.message}</p>}
          <NewRequestsWidget requests={newRequests} role={role} offerBusy={offerBusy} onSendOffer={item => void sendOffer(item)} />
          {activeHolds.length ? <HoldsWidget holds={activeHolds} /> : negotiations.length ? <AwaitingResponseWidget deals={negotiations} /> : (!dealDetailsPartial || upcomingPerformances.length > 0) ? <UpcomingPerformancesWidget bookings={upcomingPerformances} /> : null}
        </div>
      </> : null}
    footer={orgId ? <details className="workspace-disclosure workspace-settings" id="supply-settings">
      <summary>Настройки профиля, календаря и услуг <span aria-hidden="true">＋</span></summary>
      <SupplyCabinetSection orgId={orgId} role={role} />
    </details> : null}
  >
    {section === "home" ? <>
      {summaryArtistName ? <p className="timeline">Профиль в сводке: {summaryArtistName}</p> : null}
      {showDraftBanner ? (
        <div className="cabinet-draft-banner" role="status" data-testid="performer-draft-banner">
          <strong>Черновик</strong>
          <p>{summaryArtistName ? `Профиль «${summaryArtistName}»` : "Профиль"} ещё не в публичном каталоге. Откройте настройки публикации, когда витрина и слот готовы.</p>
          <a
            className="btn secondary"
            href="#publication-controls"
            onClick={(e) => {
              e.preventDefault();
              const target = document.getElementById("publication-controls");
              if (target instanceof HTMLDetailsElement) target.open = true;
              const heading = document.getElementById(cabinetWidgetHeadingId("Публикация в каталоге"));
              if (heading && target?.contains(heading)) {
                heading.tabIndex = -1;
                heading.focus({ preventScroll: true });
                // The preceding portfolio can be several screens tall on mobile.
                // Center it immediately: a smooth scroll can compete with the
                // browser's next Tab focus scroll and leave the input obscured.
                heading.scrollIntoView({ behavior: "instant", block: "center" });
              } else target?.scrollIntoView({ behavior: "instant", block: "start" });
            }}
          >
            К публикации
          </a>
        </div>
      ) : null}
      <ArtistOpportunities artistId={artistId}/>
      <section className="cabinet-zone-grid workspace-secondary-grid" aria-label="Заявки и профиль">
        {activeHolds.length>0||negotiations.length>0?<UpcomingPerformancesWidget bookings={upcomingPerformances} />:null}
        {orgId ? <CalendarOverviewWidget orgId={orgId} artistId={artistId} bookings={bookings} compact role={role} /> : null}
        {orgId ? <ReputationWidget orgId={orgId} accent="performer" /> : null}
        {profileCompleteness ? <ProfileCompletenessWidget completeness={profileCompleteness} /> :
          <DashboardWidget title="Профиль">
            {profileReadiness === "loading" ? <p className="timeline" role="status">Проверяем готовность профиля…</p> : <>
              <p className="timeline" role="alert">Не удалось подтвердить готовность профиля.</p>
              <button type="button" className="secondary" onClick={() => void reload()}>Повторить загрузку профиля</button>
            </>}
          </DashboardWidget>}
      </section>
      {orgId ? <details className="workspace-disclosure" id="publication-controls">
        <summary>Витрина, услуги и свободные даты <span aria-hidden="true">＋</span></summary>
        <div className="cabinet-zone-grid">
          <PortfolioRiderWidget orgId={orgId} role={role} />
          <PublicationWidget orgId={orgId} role={role} onChanged={() => void reload()} />
          <ServicesWidget orgId={orgId} role={role} compact />
          <OpenSlotsWidget orgId={orgId} role={role} orgName={orgName} supplyKind="artist" />
        </div>
      </details> : null}
    </> : null}
    {section === "services" && orgId ? <PortfolioRiderWidget orgId={orgId} role={role} /> : null}
    {section === "calendar" && calendarConflicts.length > 0 ? <CalendarConflictsWidget conflicts={calendarConflicts} /> : null}
    {(section === "home" && negotiations.length>0 && activeHolds.length>0 || section === "requests" && (negotiations.length > 0 || expiringOffers.length > 0 || activeHolds.length > 0)) ? <section className="cabinet-zone-grid workspace-secondary-grid" aria-label="Предложения и удержания">
      {negotiations.length > 0 && (section!=="home"||activeHolds.length>0) ? <AwaitingResponseWidget deals={negotiations} /> : null}
      {expiringOffers.length > 0 && section!=="home" ? <ExpiringOffersWidget deals={expiringOffers} /> : null}
      {activeHolds.length > 0 && section!=="home" ? <HoldsWidget holds={activeHolds} /> : null}
    </section> : null}
    {section === "home" && calendarConflicts.length > 0 ? <CalendarConflictsWidget conflicts={calendarConflicts} /> : null}
  </CabinetPageShell>;
}
