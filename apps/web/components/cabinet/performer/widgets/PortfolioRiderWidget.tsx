"use client";

import Link from "next/link";
import { Fragment, useState } from "react";
import { categoryLabel } from "@/lib/copy";
import { money } from "@/lib/format";
import { TariffPackageDisclosurePanel } from "../../tariff/TariffPackageDisclosurePanel";
import { TariffPackageDraftPanel } from "../../tariff/TariffPackageDraftPanel";
import { DashboardWidget } from "../../DashboardWidget";
import { usePerformerProfile } from "../usePerformerProfile";

type PortfolioRiderWidgetProps = {
  orgId: string;
  role: string;
};

function safePortfolioHref(value: string): string | null {
  // Match the gallery's HTTPS / same-origin path restriction and reject URL
  // spellings which browsers could normalize into an external origin.
  if (!value || /[\x00-\x20\x7f\\]/.test(value)) return null;
  if (value.startsWith("/") && !value.startsWith("//")) return value;
  if (!value.startsWith("https://")) return null;
  try {
    const parsed = new URL(value);
    return parsed.hostname && !parsed.username && !parsed.password ? value : null;
  } catch { return null; }
}

export function PortfolioRiderWidget({ orgId, role }: PortfolioRiderWidgetProps) {
  const {
    profile,
    artistId,
    retryProfile,
    artistTargets,
    selectArtist,
    loading,
    error,
    canManage,
    publicHref,
    tariffBusy,
    addTariff,
    updateTariff,
    deleteTariff,
    packageSnapshot,
    updateTariffPackage,
    refreshTariffPackage,
    disclosureView,
    openTariffDisclosure,
    refreshTariffDisclosure,
    changeTariffDisclosure,
    updateRider,
    requestVerification,
  } = usePerformerProfile(orgId, role);
  const [editing, setEditing] = useState<string | null>(null);
  const [editingRider, setEditingRider] = useState(false);

  const mediaUrl = typeof profile?.media_url === "string" ? profile.media_url.trim() : "";
  const mediaHref = safePortfolioHref(mediaUrl);
  const mediaHelp = role === "owner" || role === "admin"
    ? "Настройте медиа в разделе публикации."
    : "Подтвердить медиа может владелец или администратор организации.";
  const rider = profile?.rider || {};
  const completedProfileBookings = profile?.facts?.completed_profile_booking_count;
  const hasRider = Boolean(rider.format || rider.lineup || rider.tech);

  return (
    <DashboardWidget
      title="Витрина и райдер"
      hint="Публичная страница и технические требования"
      accent="performer"
      isEmpty={!loading && !profile && !error}
      empty="Создайте профиль в каталоге — откройте свободные слоты выше или в календаре."
    >
      {artistTargets.length > 1 ? (
        <label className="cabinet-inline-form" data-testid="performer-artist-selector">
          Профиль
          <select
            value={artistId}
            disabled={tariffBusy}
            onChange={(e) => {
              setEditing(null);
              setEditingRider(false);
              selectArtist(e.target.value);
            }}
          >
            {artistTargets.map((item) => (
              <option key={item.resource_id} value={item.resource_id}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {loading ? <p className="timeline" role="status">Загружаем витрину…</p> : null}
      {error && !profile ? (
        <div>
          <p role="alert" style={{ color: "var(--danger)" }}>{error}</p>
          <button type="button" className="secondary" disabled={loading || tariffBusy} onClick={retryProfile}>Повторить загрузку витрины</button>
        </div>
      ) : null}

      {profile ? (
        <>
          <ul className="timeline" data-testid="performer-portfolio-summary">
            <li>
              <strong>{profile.name}</strong> · {categoryLabel(profile.category)} · {profile.city}
            </li>
            {canManage && typeof completedProfileBookings === "number" && Number.isSafeInteger(completedProfileBookings) && completedProfileBookings >= 0 ? (
              <li data-testid="performer-completed-profile-bookings">Завершённые сделки этого профиля в Букере: <strong>{completedProfileBookings}</strong></li>
            ) : null}
            {profile.verified ? (
              <li>● Верификация пройдена</li>
            ) : profile.verification_request_queued ? (
              <li>○ Запрос на проверку отправлен — ждём решение администратора</li>
            ) : profile.verified_status === "rejected" ? (
              <li>○ Проверка отклонена — можно отправить повторный запрос</li>
            ) : (
              <li>○ Верификация ещё не запрошена</li>
            )}
            {canManage && profile.can_request_verification ? (
              <li>
                <button
                  type="button"
                  className="secondary"
                  data-testid="performer-request-verification"
                  disabled={tariffBusy}
                  onClick={() => void requestVerification()}
                >
                  Запросить проверку профиля
                </button>
              </li>
            ) : null}
            {mediaHref ? (
              <li>
                ●{" "}
                <a href={mediaHref} target="_blank" rel="noopener noreferrer">
                  Портфолио / медиа
                </a>
              </li>
            ) : (
              <li>○ {mediaUrl ? "Ссылка на портфолио некорректна." : "Портфолио — ссылка не добавлена."} {mediaHelp}</li>
            )}
          </ul>

          <div className="card" style={{ marginTop: 12 }}>
            <p className="cabinet-eyebrow">Райдер</p>
            {editingRider && canManage ? (
              <form
                className="cabinet-inline-form"
                data-testid="performer-rider-form"
                onSubmit={async (e) => {
                  e.preventDefault();
                  const data = new FormData(e.currentTarget);
                  if (
                    await updateRider({
                      format: String(data.get("format") || ""),
                      lineup: String(data.get("lineup") || ""),
                      tech: String(data.get("tech") || ""),
                      travel: String(data.get("travel") || ""),
                    })
                  ) {
                    setEditingRider(false);
                  }
                }}
              >
                <label>
                  Формат
                  <input name="format" defaultValue={rider.format || ""} placeholder="dj / live / duo" />
                </label>
                <label>
                  Состав
                  <input name="lineup" defaultValue={rider.lineup || ""} />
                </label>
                <label>
                  Техника
                  <input name="tech" defaultValue={rider.tech || ""} />
                </label>
                <label>
                  Выезд
                  <input name="travel" defaultValue={rider.travel || ""} placeholder="yes / no" />
                </label>
                <button type="submit" disabled={tariffBusy}>
                  Сохранить райдер
                </button>
                <button type="button" className="secondary" onClick={() => setEditingRider(false)}>
                  Отмена
                </button>
              </form>
            ) : hasRider ? (
              <ul className="timeline">
                {rider.format ? <li>Формат: {rider.format}</li> : null}
                {rider.lineup ? <li>Состав: {rider.lineup}</li> : null}
                {rider.tech ? <li>Техника: {rider.tech}</li> : null}
                {rider.travel ? <li>Выезд: {rider.travel}</li> : null}
                {canManage ? (
                  <li>
                    <button type="button" className="linkish" onClick={() => setEditingRider(true)}>
                      Изменить райдер
                    </button>
                  </li>
                ) : null}
              </ul>
            ) : (
              <p className="timeline">
                Райдер пуст.{" "}
                {canManage ? (
                  <button type="button" className="linkish" onClick={() => setEditingRider(true)}>
                    Заполнить
                  </button>
                ) : (
                  "Уточняется в Deal Room после заявки."
                )}
              </p>
            )}
          </div>

          {profile.tariffs.length > 0 ? (
            <ul className="dashboard-list" style={{ marginTop: 12 }}>
              {profile.tariffs.map((t) => (
                <li key={t.id}>
                  {editing === t.id ? (
                    <form className="cabinet-inline-form tariff-edit" onSubmit={async (e) => { e.preventDefault(); const d = new FormData(e.currentTarget); if (await updateTariff(t.id, { title: String(d.get("title") || ""), honorarium_rub: Number(d.get("honorarium") || 0) })) setEditing(null); }}>
                      <label>Название<input name="title" defaultValue={t.title} required /></label>
                      <label>Гонорар, ₽<input name="honorarium" type="number" min={1} defaultValue={t.honorarium_rub} required /></label>
                      <button type="submit" disabled={tariffBusy}>Сохранить</button>
                      <button type="button" className="secondary" onClick={() => setEditing(null)}>Отмена</button>
                    </form>
                  ) : (
                    <span>
                      {t.title} · {money(t.honorarium_rub)}
                      {canManage ? <> <button type="button" className="linkish" onClick={() => setEditing(t.id)}>Изменить</button> <button type="button" className="linkish" disabled={tariffBusy} onClick={() => { if (window.confirm(`Удалить тариф «${t.title}»?`)) void deleteTariff(t.id); }}>Удалить</button></> : null}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          ) : null}

          {canManage && profile.tariffs.length > 0 ? (
            <section style={{ marginTop: 12, minWidth: 0 }} aria-label="Дополнительные сведения тарифов">
              <p className="cabinet-eyebrow">Дополнительные сведения тарифов</p>
              <p className="timeline">Необязательный частный черновик для каждого тарифа. Заполнение не включает показ заказчикам.</p>
              {profile.tariffs.map(t => {
                const snapshot = packageSnapshot(t.id);
                const disclosure = disclosureView(t.id);
                return snapshot ? (
                  <Fragment key={snapshot.tariffKey}>
                  <details className="workspace-disclosure" style={{ minWidth: 0 }} data-testid={`performer-tariff-package-${t.id}`}>
                    <summary style={{ overflowWrap: "anywhere" }}>Черновик пакета: {t.title} <span aria-hidden="true">＋</span></summary>
                    <div style={{ minWidth: 0, margin: "8px 4px" }}>
                      <TariffPackageDraftPanel snapshot={snapshot}
                        onSave={(value, basis) => updateTariffPackage(t.id, value, basis)}
                        onClear={basis => updateTariffPackage(t.id, null, basis)}
                        onRefresh={scope => refreshTariffPackage(t.id, scope)} />
                    </div>
                  </details>
                  {disclosure ? (
                    <details className="workspace-disclosure" style={{ minWidth: 0 }} data-testid={`performer-tariff-disclosure-${t.id}`}
                      onToggle={e => { if (e.currentTarget.open) void openTariffDisclosure(disclosure.scope); }}>
                      <summary style={{ overflowWrap: "anywhere" }}>Согласие на будущий показ: {t.title} <span aria-hidden="true">＋</span></summary>
                      <div style={{ minWidth: 0, margin: "8px 4px" }}>
                        {disclosure.loading ? <p role="status" className="timeline">Загружаем частный предпросмотр…</p> :
                          <TariffPackageDisclosurePanel key={disclosure.key} scope={disclosure.scope} snapshot={disclosure.snapshot} memberRole={role}
                            onChange={changeTariffDisclosure} onRefresh={refreshTariffDisclosure} />}
                      </div>
                    </details>
                  ) : null}
                  </Fragment>
                ) : null;
              })}
            </section>
          ) : null}

          {publicHref && profile.id === artistId && profile.publication_eligible === true ? (
            <div className="cabinet-hero-actions" style={{ marginTop: 12 }}>
              <Link className="btn secondary" href={publicHref} data-testid="performer-public-link">
                Открыть публичную витрину
              </Link>
              <Link className="btn secondary" href={`${publicHref}#rider`}>
                Райдер на сайте
              </Link>
              <Link className="btn" href={`${publicHref}/share`} data-testid="performer-share-link">
                Поделиться / QR
              </Link>
            </div>
          ) : (
            <p className="timeline" style={{ marginTop: 12 }}>
              {profile.publication_eligible === false
                ? "Публичная карточка пока недоступна заказчикам."
                : "Не удалось подтвердить доступность публичной карточки."}
            </p>
          )}

          {canManage ? (
            <form
              className="cabinet-inline-form"
              style={{ marginTop: 12 }}
              onSubmit={(e) => void addTariff(e)}
              data-testid="performer-tariff-form"
            >
              <strong>Добавить тариф</strong>
              <label>
                Название
                <input name="title" placeholder="DJ-сет 2 часа" required />
              </label>
              <label>
                Гонорар, ₽
                <input name="honorarium" type="number" min={1} required />
              </label>
              {error ? <p style={{ color: "var(--danger)" }}>{error}</p> : null}
              <button type="submit" disabled={tariffBusy}>
                {tariffBusy ? "Сохраняем…" : "Добавить тариф"}
              </button>
            </form>
          ) : null}
        </>
      ) : null}
    </DashboardWidget>
  );
}
