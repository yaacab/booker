"use client";

import React, {useId,useRef,useState,type FormEvent} from "react";
import type {TariffEditorCoordination} from "@/lib/tariffDraftCoordinator";
import {readTariffPackage,type TariffPackageRead,type TariffPackageRole,type TariffPackageV1} from "@/lib/tariffPackage";
import {createTariffCoreDraft} from "@/lib/tariffPackageCoreDraft";
import {TariffPackageItemsEditor,tariffPackageItemDraft,validateTariffPackageItems,type TariffPackageItemDraft} from "./TariffPackageItemsEditor";

const sections=[
  ["items","Состав пакета"],
  ["technical_rider_summary","Технический райдер"],
  ["hospitality_rider_summary","Бытовой райдер"],
] as const;
type Section=typeof sections[number][0];
export type TariffListsDraft=Record<Section,TariffPackageItemDraft[]>;
type Result={kind:"unchanged"}|{kind:"error";message:string}|{kind:"ready";value:TariffPackageV1};

/** Reuse the same editable baseline and confirmed hall guard as the core editor. */
export function createTariffListsDraft(state:TariffPackageRead,role:TariffPackageRole,hallIds?:ReadonlySet<string>):TariffListsDraft|null {
  if (!createTariffCoreDraft(state,role,hallIds)) return null;
  const value=state.kind==="saved" ? state.value : undefined;
  return {
    items:(value?.items ?? []).map(tariffPackageItemDraft),
    technical_rider_summary:(value?.technical_rider_summary ?? []).map(tariffPackageItemDraft),
    hospitality_rider_summary:(value?.hospitality_rider_summary ?? []).map(tariffPackageItemDraft),
  };
}

/** Save only explicitly changed sections; unchanged null/omitted arrays and core values remain intact. */
export function buildTariffListsPackage(state:TariffPackageRead,role:TariffPackageRole,draft:TariffListsDraft,hallIds?:ReadonlySet<string>):Result {
  const before=createTariffListsDraft(state,role,hallIds);
  if (!before) return {kind:"error",message:"Сначала обновите сохранённые сведения и список залов."};
  const next:TariffPackageV1={...(state.kind==="saved" ? state.value : {version:1})};
  let changed=false;
  for (const [key,label] of sections) {
    const check=validateTariffPackageItems(draft[key]);
    if (check.kind==="invalid") return {kind:"error",message:`${label}: проверьте указанные позиции.`};
    if (JSON.stringify(check.value.map(tariffPackageItemDraft))===JSON.stringify(before[key])) continue;
    next[key]=check.value;
    changed=true;
  }
  if (!changed) return {kind:"unchanged"};
  return readTariffPackage(next,role).kind==="saved"
    ? {kind:"ready",value:next}
    : {kind:"error",message:"Проверьте общий объём и сведения пакета."};
}

type Props={
  /** Caller supplies exact organization/profile/tariff identity and serializes saves across sibling editors. */
  tariffKey:string;
  role:TariffPackageRole;
  state:TariffPackageRead;
  confirmedHalls?:readonly {id:string;name:string;capacity?:number}[];
  /** True only on acknowledgment of this exact save. Caller supplies refreshed state via props. */
  onSave:(value:TariffPackageV1)=>Promise<boolean>;
  coordination?:TariffEditorCoordination;
};

export function TariffPackageListsPanel(props:Props) {
  return <ListsPanel key={JSON.stringify([props.role,props.tariffKey])} {...props}/>;
}

function ListsPanel({role,state,confirmedHalls,onSave,coordination}:Props) {
  const id=useId();
  const [editing,setEditing]=useState<{source:string;draft:TariffListsDraft}|null>(null);
  const [busy,setBusy]=useState(false);
  const busyRef=useRef(false);
  const [error,setError]=useState("");
  const source=JSON.stringify(state);
  const hallIds=confirmedHalls===undefined ? undefined : new Set(confirmedHalls.map(hall=>hall.id));
  const initial=createTariffListsDraft(state,role,hallIds);
  const stale=editing!==null && editing.source!==source;
  const result=editing ? buildTariffListsPackage(state,role,editing.draft,hallIds) : null;

  const locked=coordination?.locked===true;
  function finish() {
    setEditing(null);
    setError("");
    coordination?.finish();
  }
  function change(section:Section,items:TariffPackageItemDraft[]) {
    if (locked || busyRef.current || stale || !initial) return;
    setEditing(current=>current ? {...current,draft:{...current.draft,[section]:items}} : current);
    setError("");
  }

  async function submit(e:FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (locked || busyRef.current || !editing || stale || !initial || result?.kind!=="ready") return;
    busyRef.current=true;
    setBusy(true);
    setError("");
    try {
      if (await onSave(result.value)) finish();
      else setError("Не удалось сохранить черновик. Повторите сохранение.");
    } catch {
      setError("Не удалось сохранить черновик. Повторите сохранение.");
    } finally {
      busyRef.current=false;
      setBusy(false);
    }
  }

  return <div className="card" style={{minWidth:0}}>
    <p className="cabinet-eyebrow">Состав пакета и райдер</p>
    <p className="timeline">Частный черновик. Показ заказчикам настраивается отдельно. Сохранение здесь не включает показ. Основные параметры пакета не меняются.</p>
    {!initial && <p role="alert" className="timeline">Не удалось подтвердить сохранённые сведения или связанный зал. Сначала обновите данные.</p>}
    {stale && <p role="alert">Сохранённые сведения изменились. Отмените редактирование и откройте актуальные данные.</p>}
    {editing ? <form className="cabinet-inline-form" style={{minWidth:0,gridTemplateColumns:"minmax(0, 1fr)"}} onSubmit={submit}>
      {sections.map(([key,label])=><TariffPackageItemsEditor key={key} idPrefix={`${id}-${key}`} label={label}
        items={editing.draft[key]} disabled={locked || busy || stale || !initial} onChange={items=>change(key,items)}/>)}
      {result?.kind==="error" && !stale && initial && <p role="status">{result.message}</p>}
      {result?.kind==="unchanged" && <p className="timeline">Нет изменений.</p>}
      {error && <p role="alert">{error}</p>}
      <button type="submit" disabled={locked || busy || stale || !initial || result?.kind!=="ready"}>{busy ? "Сохраняем…" : "Сохранить черновик"}</button>
      <button type="button" className="secondary" disabled={busy} onClick={finish}>Отмена</button>
    </form> : initial && <>
      <ul className="dashboard-list">
        {sections.map(([key,label])=><li key={key}>{label}: {initial[key].length ? `позиций указано: ${initial[key].length}` : "нет указанных позиций"}</li>)}
      </ul>
      <button type="button" className="secondary" disabled={locked} onClick={()=>{if(!locked && (!coordination || coordination.start())) {setEditing({source,draft:initial});setError("");}}}>Изменить состав и райдер</button>
    </>}
  </div>;
}
