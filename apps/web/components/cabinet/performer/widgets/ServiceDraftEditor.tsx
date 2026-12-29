"use client";

import { useId, useState, type FormEvent } from "react";
import type { PerformerService } from "../types";
import type { ServiceDraftPatch, ServiceDraftResult } from "../usePerformerServices";

export function ServiceDraftEditor({ row, onSubmit, onClose, busy }: {
  row: PerformerService;
  onSubmit: (initial: PerformerService, patch: ServiceDraftPatch, checkOnly?: boolean) => Promise<ServiceDraftResult>;
  onClose: () => void;
  busy: boolean;
}) {
  const [initial] = useState(row);
  const [title, setTitle] = useState(row.title);
  const [description, setDescription] = useState(row.description);
  const [price, setPrice] = useState(row.honorarium_rub == null ? "" : String(row.honorarium_rub));
  const [outcome, setOutcome] = useState<ServiceDraftResult | null>(null);
  const hint = useId();
  const amount = price.trim() === "" ? null : Number(price);
  const validPrice = amount === null || (Number.isSafeInteger(amount) && amount >= 1 && amount <= 2_147_483_647);
  const validTitle = title.trim().length >= 1 && title.trim().length <= 255;
  const patch: ServiceDraftPatch = {};
  if (title.trim() !== initial.title) patch.title = title.trim();
  if (description.trim() !== initial.description) patch.description = description.trim();
  if (amount !== initial.honorarium_rub) patch.honorarium_rub = amount;
  const checking = outcome?.state === "check";
  const conflict = outcome?.state === "conflict";
  const frozen = busy || checking || conflict;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || conflict || !validTitle || !validPrice || Object.keys(patch).length === 0) return;
    const result = await onSubmit(initial, patch, checking);
    if (result.state === "saved") onClose();
    else setOutcome(result);
  }

  return <form className="cabinet-inline-form service-draft-editor" aria-label="Редактирование черновика услуги" onSubmit={submit}>
    <label>Название<input autoFocus required maxLength={255} value={title} onChange={event => setTitle(event.target.value)} disabled={frozen} aria-invalid={!validTitle || undefined} /></label>
    <label>Описание<textarea rows={2} value={description} onChange={event => setDescription(event.target.value)} disabled={frozen} /></label>
    <label>Гонорар, ₽ <span className="timeline">(необязательно)</span><input type="number" inputMode="numeric" min={1} max={2147483647} step={1} value={price} onChange={event => setPrice(event.target.value)} disabled={frozen} aria-invalid={!validPrice || undefined} aria-describedby={hint} /></label>
    <p className="timeline" id={hint}>{!validPrice ? "Введите целую положительную сумму или оставьте поле пустым." : "Услуга останется скрытой. Изменения услуги не меняют тариф каталога."}</p>
    {outcome?.message ? <p role="alert">{outcome.message}</p> : null}
    <button type="submit" disabled={busy || conflict || !validTitle || !validPrice || Object.keys(patch).length === 0}>{busy ? "Проверяем…" : checking ? "Повторить проверку" : "Сохранить изменения"}</button>
    <button type="button" className="secondary" disabled={busy} onClick={onClose}>Отмена</button>
  </form>;
}
