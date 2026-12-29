"use client";

import { FormEvent } from "react";
import { DashboardWidget } from "../../DashboardWidget";
import { usePerformerProfile } from "../usePerformerProfile";

const REASON_LABELS: Record<string, string> = {
  publication_enabled: "Публичная карточка выключена",
  verified: "Нужна верификация администратором",
  tariff: "Добавьте тариф с ценой",
  media: "Подтвердите медиа и права",
  representative: "Нужен представитель owner/admin",
  calendar_30d: "Подтвердите календарь минимум на 30 дней",
  calendar_entries: "Добавьте актуальные записи в календарь",
};

type Props = { orgId: string; role: string; onChanged?: () => void };

export function PublicationWidget({ orgId, role, onChanged }: Props) {
  const {
    profile,
    artistTargets,
    selectArtist,
    loading,
    error,
    canManage,
    tariffBusy,
    savePublicationEvidence,
    setPublicationEnabled,
  } = usePerformerProfile(orgId, role);

  const canEditEvidence = role === "owner" || role === "admin";

  async function onEvidence(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!canEditEvidence) return;
    const data = new FormData(e.currentTarget);
    const mediaUrl = String(data.get("media_url") || "").trim();
    const sourceUrl = String(data.get("media_source_url") || "").trim();
    const rights = String(data.get("media_rights_status") || "");
    if (!mediaUrl || !sourceUrl || (rights !== "owned" && rights !== "licensed" && rights !== "official_permission")) return;
    const ok = await savePublicationEvidence({
      media_url: mediaUrl,
      media_source_url: sourceUrl,
      media_rights_status: rights,
      calendar_days: Number(data.get("calendar_days") || 90),
    });
    if (ok) onChanged?.();
  }

  const reasonCodes = Array.isArray(profile?.publication_reason_codes) ? profile.publication_reason_codes : [];
  const reasons = reasonCodes.filter(code => typeof code === "string").map(
    (code) => REASON_LABELS[code] || code,
  );
  // The server's public eligibility includes its enabled flag. A ready draft
  // can therefore only have publication_enabled as its remaining reason.
  const version = profile?.publication_state_version;
  const knownVersion = typeof version === "number" && Number.isSafeInteger(version) && version >= 0;
  const readyOff = profile?.publication_enabled === false &&
    profile.publication_eligible === false &&
    reasonCodes.length === 1 && reasonCodes[0] === "publication_enabled" &&
    knownVersion;
  const canToggle = (role === "owner" || role === "admin") && knownVersion &&
    (profile?.publication_enabled === true || readyOff);

  return (
    <DashboardWidget
      title="Публикация в каталоге"
      hint="Доказательства и включение публичной карточки"
      accent="performer"
      isEmpty={!loading && !profile}
      empty="Сначала создайте профиль артиста."
    >
      {loading ? <p className="timeline">Проверяем готовность…</p> : null}
      {profile ? (
        <>
          {artistTargets.length > 1 ? (
            <label className="cabinet-inline-form">
              Профиль
              <select value={profile.id} onChange={(e) => selectArtist(e.target.value)}>
                {artistTargets.map((item) => (
                  <option key={item.resource_id} value={item.resource_id}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <ul className="timeline" data-testid="performer-publication-status">
            <li>
              {profile.publication_enabled ? "● Публичная карточка включена" : "○ Публичная карточка выключена"}
            </li>
            <li>
              {readyOff
                ? "● Все условия выполнены. Осталось включить публичную карточку."
                : profile.publication_eligible
                  ? "● Серверный gate пройден"
                  : "○ Есть незакрытые условия публикации"}
            </li>
          </ul>
          {!readyOff && !profile.publication_eligible && reasons.length ? (
            <ul className="timeline">
              {reasons.map((label) => (
                <li key={label}>○ {label}</li>
              ))}
            </ul>
          ) : null}

          {canEditEvidence ? (
              <form
                key={profile.id}
                className="cabinet-inline-form"
                style={{ marginTop: 12 }}
                onSubmit={(e) => void onEvidence(e)}
                data-testid="performer-publication-evidence-form"
              >
                <strong>Доказательства публикации</strong>
                <p className="timeline">Для обновления подтвердите источник и права заново. Предыдущие сведения сохраняются до нового подтверждения.</p>
                <label>
                  Медиа URL
                  <input
                    name="media_url"
                    defaultValue={profile.media_url || ""}
                    onFocus={(event) => {
                      const input = event.currentTarget;
                      const rect = input.getBoundingClientRect();
                      const hit = document.elementFromPoint((rect.left + rect.right) / 2, (rect.top + rect.bottom) / 2);
                      // Native focus scrolling can stop when only the centre is visible.
                      // Keep the entire first evidence field usable after the heading jump.
                      if (rect.top < 0 || rect.bottom > window.innerHeight || hit !== input) {
                        input.scrollIntoView({ behavior: "instant", block: "center" });
                      }
                    }}
                    required
                    placeholder="https://… или /design/…"
                  />
                </label>
                <label>
                  Источник медиа
                  <input
                    name="media_source_url"
                    defaultValue=""
                    placeholder="https://… или /design/…"
                    required
                  />
                </label>
                <label>
                  Права
                  <select name="media_rights_status" defaultValue="" required>
                    <option value="" disabled>Выберите права</option>
                    <option value="owned">Собственные</option>
                    <option value="licensed">Лицензия</option>
                    <option value="official_permission">Официальное разрешение</option>
                  </select>
                </label>
                <label>
                  Календарь, дней вперёд
                  <input name="calendar_days" type="number" min={30} defaultValue={90} required />
                </label>
                {profile.publication_enabled === true && profile.publication_eligible === true ? (
                  <p className="timeline">Карточка уже опубликована. Сохранение может изменить публичную карточку.</p>
                ) : null}
                <button type="submit" className="publication-action publication-secondary" disabled={tariffBusy}>
                  {tariffBusy ? "Сохраняем…" : "Сохранить доказательства"}
                </button>
              </form>
          ) : (
            <p className="timeline">Подтвердить медиа может владелец или администратор организации.</p>
          )}

          {canManage ? (
              <div className="cabinet-hero-actions" style={{ marginTop: 12 }}>
                <button
                  type="button"
                  className={`btn publication-action ${profile.publication_enabled ? "publication-secondary" : "publication-primary"}`}
                  disabled={tariffBusy || !canToggle}
                  data-testid="performer-publication-toggle"
                  onClick={() =>
                    void setPublicationEnabled(!profile.publication_enabled).then((ok) => {
                      if (ok) onChanged?.();
                    })
                  }
                >
                  {profile.publication_enabled ? "Снять с публикации" : "Опубликовать в каталоге"}
                </button>
              </div>
          ) : null}
          {error ? <p style={{ color: "var(--danger)" }}>{error}</p> : null}
        </>
      ) : null}
    </DashboardWidget>
  );
}
