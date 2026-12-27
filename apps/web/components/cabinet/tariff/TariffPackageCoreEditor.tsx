"use client";

import { useRef, useState, type FormEvent, type CSSProperties } from "react";
import type { TariffEditorCoordination } from "@/lib/tariffDraftCoordinator";
import { tariffPackageCompleteness, type TariffPackageRead, type TariffPackageRole, type TariffPackageV1 } from "@/lib/tariffPackage";
import { buildTariffCorePackage, createTariffCoreDraft, tariffCoreUnits, type TariffCoreDraft } from "@/lib/tariffPackageCoreDraft";

const groupStyle: CSSProperties = { minWidth: 0, margin: 0, padding: 0, border: 0, display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 12 };
const controlStyle: CSSProperties = { minWidth: 0, maxWidth: "100%", width: "100%" };

type Hall = { id: string; name: string; capacity?: number };
type Props = {
  /** Stable caller-supplied organization/profile/tariff identity. */
  tariffKey: string;
  role: TariffPackageRole;
  state: TariffPackageRead;
  /** Undefined means not successfully read. An empty array is a confirmed empty list. */
  confirmedHalls?: readonly Hall[];
  /** True only if the caller has confirmed the save; the saved state is supplied via props. */
  onSave: (value: TariffPackageV1) => Promise<boolean>;
  onClear: () => Promise<boolean>;
  coordination?: TariffEditorCoordination;
};

export function TariffPackageCoreEditor(props: Props) {
  // Cancel stale local drafts when the caller changes the exact tariff.
  return <CoreEditor key={JSON.stringify([props.role, props.tariffKey])} {...props} />;
}

function CoreEditor({ role, state, confirmedHalls, onSave, onClear, coordination }: Props) {
  const [editing, setEditing] = useState<{ source: string; draft: TariffCoreDraft } | null>(null);
  const [confirmClear, setConfirmClear] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState("");
  const source = JSON.stringify(state);
  const hallIds = confirmedHalls === undefined ? undefined : new Set(confirmedHalls.map(hall => hall.id));
  const initial = createTariffCoreDraft(state, role, hallIds);
  const savedValue = state.kind === "saved" ? state.value : state.kind === "absent" ? null : undefined;
  const complete = tariffPackageCompleteness(savedValue, role, hallIds);
  const stale = editing !== null && editing.source !== source || confirmClear !== null && confirmClear !== source;

  const locked = coordination?.locked === true;
  function begin() { return !locked && (!coordination || coordination.start()); }
  function finish() {
    setEditing(null);
    setConfirmClear(null);
    setError("");
    coordination?.finish();
  }

  function update(key: keyof TariffCoreDraft, value: string) {
    if (locked || busyRef.current) return;
    setEditing(current => current ? { ...current, draft: { ...current.draft, [key]: value } } : current);
    setError("");
  }

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (locked || busyRef.current || !editing || stale || !initial) return;
    const result = buildTariffCorePackage(state, role, editing.draft, hallIds);
    if (result.kind === "unchanged") { finish(); return; }
    if (result.kind === "error") { setError(result.message); return; }
    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      if (await onSave(result.value)) finish();
      else setError("Не удалось сохранить параметры пакета. Повторите сохранение.");
    } catch {
      setError("Не удалось сохранить параметры пакета. Повторите сохранение.");
    } finally { busyRef.current = false; setBusy(false); }
  }

  async function clearPackage() {
    if (locked || busyRef.current || stale || !initial || state.kind !== "saved" || confirmClear == null) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      if (await onClear()) finish();
      else setError("Не удалось очистить пакет. Повторите действие.");
    } catch {
      setError("Не удалось очистить пакет. Повторите действие.");
    } finally { busyRef.current = false; setBusy(false); }
  }

  function numberInput(label: string, key: keyof TariffCoreDraft) {
    return <label style={{ minWidth: 0 }}>{label}<input style={controlStyle} type="text" inputMode="numeric" value={editing?.draft[key] ?? ""} onChange={e => update(key, e.target.value)} placeholder="Не указано" /></label>;
  }

  const draftHall = editing?.draft.hallId;
  return <div className="card">
    <p className="cabinet-eyebrow">Основные параметры пакета</p>
    {complete ? <p className="timeline">Указано {complete.completed} из {complete.total} дополнительных полей и разделов пакета.</p> : null}
    <p className="timeline">Параметры необязательны и не влияют на доступность публикации. Показ заказчикам настраивается отдельно. Состав услуг и райдер в этом редакторе не меняются.</p>
    {!initial ? (
      <p role="alert" className="timeline">
        {state.kind === "unknown" ? "Сведения о пакете не загружены. Сначала обновите данные." :
          state.kind === "invalid" ? "Не удалось прочитать сохранённый пакет. Сначала обновите данные." :
          "Сохранённые параметры или связанный зал не подтверждены. Сначала обновите данные."}
      </p>
    ) : null}
    {stale ? <p role="alert">Сохранённые сведения изменились. Отмените редактирование и откройте актуальные данные.</p> : null}
    {editing ? (
      <form className="cabinet-inline-form" style={{ minWidth: 0, gridTemplateColumns: "minmax(0, 1fr)" }} onSubmit={submit}>
        <fieldset disabled={locked || busy || stale || !initial} style={groupStyle}>
          <legend>Цена и длительность</legend>
          <label style={{ minWidth: 0 }}>Единица цены<select style={controlStyle} value={editing.draft.tariffUnit} onChange={e => update("tariffUnit", e.target.value)}>
            <option value="">Не указана</option>
            {tariffCoreUnits.map(([value,label]) => <option key={value} value={value}>{label}</option>)}
          </select></label>
          {numberInput("Длительность, мин", "durationMinutes")}
        </fieldset>
        {role === "artist" ? <fieldset disabled={locked || busy || stale || !initial} style={groupStyle}>
          <legend>Выступление</legend>
          {numberInput("Количество исполнителей", "performers")}
          {numberInput("Количество сетов", "sets")}
          {numberInput("Монтаж и настройка, мин", "setupMinutes")}
        </fieldset> : <fieldset disabled={locked || busy || stale || !initial} style={groupStyle}>
          <legend>Зал и аренда</legend>
          <label style={{ minWidth: 0 }}>Зал<select style={controlStyle} value={draftHall ?? ""} disabled={!confirmedHalls} onChange={e => update("hallId", e.target.value)}>
            <option value="">Не указан</option>
            {draftHall && !hallIds?.has(draftHall) ? <option value={draftHall} disabled>Ранее выбранный зал недоступен</option> : null}
            {confirmedHalls?.map((hall, index) => <option key={hall.id} value={hall.id}>
              {hall.name}{confirmedHalls.filter(other => other.name === hall.name).length > 1 ? ` (зал ${index + 1})` : ""}{typeof hall.capacity === "number" && hall.capacity > 0 ? ` · до ${hall.capacity} гостей` : ""}
            </option>)}
          </select></label>
          {!confirmedHalls ? <small>Список залов не загружен.</small> : null}
          {numberInput("Ограничение гостей", "guestLimit")}
          {numberInput("Время аренды, мин", "rentalMinutes")}
          {numberInput("Время доступа, мин", "accessMinutes")}
        </fieldset>}
        {error ? <p role="alert">{error}</p> : null}
        <button type="submit" disabled={locked || busy || stale || !initial}>{busy ? "Сохраняем…" : "Сохранить параметры"}</button>
        <button type="button" className="secondary" disabled={busy} onClick={finish}>Отмена</button>
      </form>
    ) : confirmClear != null ? (
      <div className="cabinet-inline-form">
        <p>Очистить все дополнительные сведения этого пакета, включая состав услуг и райдер? Цена и название тарифа сохранятся.</p>
        {error ? <p role="alert">{error}</p> : null}
        <button type="button" disabled={locked || busy || stale || !initial} onClick={() => void clearPackage()}>{busy ? "Очищаем…" : "Подтвердить очистку"}</button>
        <button type="button" className="secondary" disabled={busy} onClick={finish}>Отмена</button>
      </div>
    ) : initial ? (
      <div className="cabinet-hero-actions">
        <button type="button" className="secondary" disabled={locked} onClick={() => { if (begin()) { setEditing({ source, draft: initial }); setError(""); } }}>Изменить параметры пакета</button>
        {state.kind === "saved" ? <button type="button" className="secondary" disabled={locked} onClick={() => { if (begin()) { setConfirmClear(source); setError(""); } }}>Очистить пакет</button> : null}
      </div>
    ) : null}
  </div>;
}
