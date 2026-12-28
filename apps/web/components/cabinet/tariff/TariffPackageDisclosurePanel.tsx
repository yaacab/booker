"use client";

import React, {useEffect,useRef,useState} from "react";
import {money} from "@/lib/format";
import type {TariffPackageItem} from "@/lib/tariffPackage";
import {tariffCoreUnits} from "@/lib/tariffPackageCoreDraft";
import {
  consentRequest,disclosureSnapshotSignature,readTariffDisclosure,sameDisclosureScope,
  type TariffDisclosureRead,type TariffDisclosureRequest,type TariffDisclosureScope,type TariffDisclosureSnapshot,
} from "@/lib/tariffDisclosure";

export type TariffDisclosureReceipt =
  | {kind:"failed" | "conflict"}
  | {kind:"acknowledged";enabled:boolean;refreshed?:TariffDisclosureSnapshot};
type Props={
  scope:TariffDisclosureScope;
  /** Only owner/admin preview and controls; server is still authoritative. */
  memberRole:string;
  snapshot?:TariffDisclosureSnapshot|null;
  /** Callback must report acknowledgment even if the following GET fails. */
  onChange:(request:TariffDisclosureRequest,basis:TariffDisclosureScope & {snapshotSignature:string})=>Promise<TariffDisclosureReceipt>;
  /** Exact-scope GET only. This must never repeat a PUT. */
  onRefresh:(scope:TariffDisclosureScope)=>Promise<TariffDisclosureSnapshot|null>;
};
const categoryLabels:Record<TariffPackageItem["category"],string>={
  sound:"Звук",light:"Свет",equipment:"Оборудование",setup:"Монтаж",travel:"Выезд",catering:"Питание",
  hospitality:"Бытовые условия",cleaning:"Уборка",security:"Охрана",other:"Другое",
};
const fulfilmentLabels:Record<TariffPackageItem["fulfilment"],string>={
  included:"Включено",customer_provides:"Предоставляет заказчик",paid_extra:"За доплату",on_request:"По запросу",
};
const wrap:React.CSSProperties={overflowWrap:"anywhere",whiteSpace:"pre-wrap",minWidth:0};

function Facts({rows}:{rows:readonly (readonly [string,string|number|null|undefined])[]}) {
  return <dl className="tariff-disclosure-facts">
    {rows.filter(([,value])=>value!=null).map(([label,value])=><div key={label} style={wrap}>
      <dt className="timeline">{label}</dt><dd style={{margin:0,fontWeight:600}}>{value}</dd>
    </div>)}
  </dl>;
}

function ItemSection({label,items}:{label:string;items:TariffPackageItem[]|null|undefined}) {
  return <section className="tariff-disclosure-section" style={{minWidth:0}}>
    <h4>{label}</h4>
    {items?.length ? <ul style={{listStyle:"none",padding:0,margin:0,display:"grid",gap:8}}>
      {items.map((item,index)=><li key={index} className="card tariff-disclosure-item" style={{minWidth:0,...wrap}}>
        <strong>{item.label}</strong>
        <Facts rows={[
          ["Категория",categoryLabels[item.category]],["Условие",fulfilmentLabels[item.fulfilment]],
          ["Количество",item.quantity],["Основание",item.basis],
          ["Доплата, ₽",item.extra_amount_rub==null?undefined:money(item.extra_amount_rub)],
          ["Примечание",item.note],
        ]}/>
      </li>)}
    </ul> : <p className="timeline">Не указано.</p>}
  </section>;
}

function PrivatePreview({state,snapshot}:{state:Extract<TariffDisclosureRead,{kind:"ready"}>;snapshot:TariffDisclosureSnapshot}) {
  const pkg=state.preview.public_package;
  const halls=snapshot.confirmedHalls;
  const hallIndex=state.hall ? halls?.findIndex(h=>h.id===state.hall?.id) : undefined;
  const hallLabel=state.hall ? state.hall.name+(halls!.filter(h=>h.name===state.hall!.name).length>1 ? ` (зал ${(hallIndex??0)+1})` : "") : undefined;
  return <section className="card tariff-disclosure-preview" aria-label="Точный частный предпросмотр пакета" style={{minWidth:0,...wrap}}>
    <h3 style={{margin:"0 0 8px"}}>{state.preview.title}</h3>
    <Facts rows={[
      ["Цена тарифа",money(state.preview.honorarium_rub)],
      ["Единица цены",tariffCoreUnits.find(([unit])=>unit===pkg.tariff_unit)?.[1]],
      ["Длительность, мин",pkg.duration_minutes],
      ...(snapshot.scope.role==="artist" ? [
        ["Количество исполнителей",pkg.artist?.performers],["Количество сетов",pkg.artist?.sets],["Монтаж и настройка, мин",pkg.artist?.setup_minutes],
      ] as const : [
        ["Зал",hallLabel],["Ограничение гостей",pkg.venue?.guest_limit],["Время аренды, мин",pkg.venue?.rental_minutes],["Время доступа, мин",pkg.venue?.access_minutes],
      ] as const),
    ]}/>
    <p className="timeline">Цена предварительная. Неуказанные параметры не добавляются автоматически.</p>
    <ItemSection label="Состав пакета" items={pkg.items}/>
    <ItemSection label="Технический райдер" items={pkg.technical_rider_summary}/>
    <ItemSection label="Бытовой райдер" items={pkg.hospitality_rider_summary}/>
  </section>;
}

export function TariffPackageDisclosurePanel(props:Props) {
  if (props.memberRole!=="owner" && props.memberRole!=="admin") return null;
  return <DisclosurePanel key={JSON.stringify([props.scope.tariffKey,props.scope.role,props.scope.profileId,props.scope.tariffId,props.memberRole])} {...props}/>;
}

type Phase="ready"|"writing"|"needs-read"|"reading";
type Notice="enable-ack"|"disable-ack"|"conflict"|"failed"|"read";
const noticeText:Record<Notice,string>={
  "enable-ack":"Согласие сохранено, но актуальные сведения ещё не обновились. Повторите загрузку предпросмотра.",
  "disable-ack":"Согласие отозвано, но актуальные сведения ещё не обновились. Повторите загрузку предпросмотра.",
  conflict:"Предпросмотр изменился или недоступен. Обновите его и проверьте снова.",
  failed:"Не удалось подтвердить изменение согласия. Сначала обновите предпросмотр.",
  read:"Не удалось обновить предпросмотр. Повторите загрузку.",
};

function DisclosurePanel({scope,snapshot,onChange,onRefresh}:Props) {
  const [phase,setPhase]=useState<Phase>("ready");
  const phaseRef=useRef<Phase>("ready");
  const [notice,setNotice]=useState<Notice>("read");
  const [checkedSignature,setCheckedSignature]=useState<string|null>(null);
  const [revokeSignature,setRevokeSignature]=useState<string|null>(null);
  const [refreshed,setRefreshed]=useState<{from:string;value:TariffDisclosureSnapshot}|null>(null);
  const mounted=useRef(true);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  const incoming=snapshot && sameDisclosureScope(scope,snapshot.scope) ? snapshot : {scope,value:undefined};
  const incomingSignature=disclosureSnapshotSignature(incoming);
  useEffect(()=>{if(refreshed && refreshed.from!==incomingSignature)setRefreshed(null);},[incomingSignature,refreshed]);
  const current=refreshed?.from===incomingSignature?refreshed.value:incoming;
  const signature=disclosureSnapshotSignature(current);
  useEffect(()=>{setCheckedSignature(null);setRevokeSignature(null);},[signature]);
  const latest=useRef({incoming,incomingSignature,current,signature});
  latest.current={incoming,incomingSignature,current,signature};
  const state=readTariffDisclosure(current.value,scope,current.confirmedHalls);
  const checked=checkedSignature===signature;
  const revoking=revokeSignature===signature;

  function transition(next:Phase) {
    phaseRef.current=next;
    if(mounted.current)setPhase(next);
  }
  function acceptRead(next:TariffDisclosureSnapshot|null|undefined,before:string) {
    if(!next || !sameDisclosureScope(scope,next.scope))return false;
    const read=readTariffDisclosure(next.value,scope,next.confirmedHalls);
    if(read.kind!=="ready" && read.kind!=="unavailable")return false;
    const nextSignature=disclosureSnapshotSignature(next);
    if(latest.current.incomingSignature!==before && latest.current.incomingSignature!==nextSignature)return false;
    latest.current={...latest.current,current:next,signature:nextSignature};
    setRefreshed({from:latest.current.incomingSignature,value:next});
    return true;
  }

  async function change(enabled:boolean) {
    if(!mounted.current || phaseRef.current!=="ready" || signature!==latest.current.signature ||
      (enabled ? !checked : !revoking))return;
    const request=consentRequest(readTariffDisclosure(latest.current.current.value,scope,latest.current.current.confirmedHalls),enabled);
    if(!request)return;
    const before=latest.current.incomingSignature;
    transition("writing");
    setCheckedSignature(null);setRevokeSignature(null);
    let receipt:TariffDisclosureReceipt;
    try{receipt=await onChange(request,{...scope,snapshotSignature:signature});}
    catch{receipt={kind:"failed"};}
    if(!mounted.current)return;
    if(receipt?.kind==="acknowledged" && receipt.enabled===enabled){
      let confirmed=false;
      try{confirmed=acceptRead(receipt.refreshed,before);}catch{/* acknowledgment still stands */}
      if(confirmed){transition("ready");return;}
      setNotice(enabled?"enable-ack":"disable-ack");
    }else setNotice(receipt?.kind==="conflict"?"conflict":"failed");
    transition("needs-read");
  }

  async function retry() {
    if(!mounted.current || (phaseRef.current!=="needs-read" && phaseRef.current!=="ready"))return;
    const before=latest.current.incomingSignature;
    const wasReady=phaseRef.current==="ready";
    transition("reading");setCheckedSignature(null);setRevokeSignature(null);
    let next:TariffDisclosureSnapshot|null=null;
    try{next=await onRefresh(scope);}catch{/* no mutation replay */}
    if(!mounted.current)return;
    let confirmed=false;
    try{confirmed=acceptRead(next,before);}catch{/* fail closed */}
    if(confirmed)transition("ready");
    else{if(wasReady)setNotice("read");transition("needs-read");}
  }

  return <section className="card tariff-disclosure" aria-label="Согласие на показ пакета" style={{minWidth:0,...wrap}}>
    <p className="cabinet-eyebrow">Согласие на показ пакета</p>
    <p className="timeline">Частный предпросмотр. Черновик — не согласие. На сайте этих данных пока нет; согласие можно отозвать в любой момент.</p>
    {phase==="needs-read" || phase==="reading" ? <>
      {phase==="reading"?<p role="status">Загружаем актуальный предпросмотр…</p>:<p role="alert">{noticeText[notice]}</p>}
      <button type="button" className="secondary" disabled={phase==="reading"} onClick={()=>void retry()}>
        {phase==="reading"?"Загружаем предпросмотр…":"Повторить загрузку предпросмотра"}
      </button>
    </> : phase==="writing" ? <p role="status">Сохраняем изменение согласия…</p> : state.kind==="ready" ? <>
      <p className="timeline">{state.enabled?"Согласие на будущий показ сохранено.":"Согласие на будущий показ не дано."}</p>
      <PrivatePreview state={state} snapshot={current}/>
      {state.enabled ? revoking ? <div className="cabinet-inline-form">
        <p>Отозвать согласие на будущий показ? Тариф и частный черновик сохранятся.</p>
        <button type="button" className="secondary" onClick={()=>void change(false)}>Подтвердить отзыв согласия</button>
        <button type="button" className="secondary" onClick={()=>setRevokeSignature(null)}>Отмена</button>
      </div> : <button type="button" className="secondary" onClick={()=>setRevokeSignature(signature)}>Отозвать согласие</button> :
      <div className="cabinet-inline-form tariff-disclosure-consent-form" style={{minWidth:0,gridTemplateColumns:"minmax(0,1fr)"}}>
        <label style={{display:"flex",gap:8,alignItems:"flex-start",minWidth:0}}>
          <input type="checkbox" style={{width:"auto",flex:"0 0 auto"}} checked={checked} onChange={e=>setCheckedSignature(e.target.checked?signature:null)}/>
          <span>Проверил(а) эту версию. Согласен(на) на будущий показ именно этих сведений заказчикам. Личных и закрытых данных нет.</span>
        </label>
        <button type="button" className="tariff-disclosure-confirm-button" disabled={!checked} onClick={()=>void change(true)}>{checked?<span aria-hidden="true">✓</span>:null}<span>Подтвердить согласие на будущий показ</span></button>
      </div>}
    </> : <>
      <p role="alert">{state.kind==="unavailable"?"Нет доступного предпросмотра. Заполните или обновите частный черновик.":"Не удалось подтвердить актуальный предпросмотр. Обновите сведения."}</p>
      <button type="button" className="secondary" onClick={()=>void retry()}>Повторить загрузку предпросмотра</button>
    </>}
  </section>;
}
