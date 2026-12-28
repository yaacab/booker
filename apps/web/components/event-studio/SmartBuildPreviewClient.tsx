"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { apiBase, getActiveOrg, getToken } from "@/lib/api";
import { CATEGORY, PILOT_CITIES, categoryLabel } from "@/lib/copy";
import { makePreviewInput, readPreviewResponse, readPublicBuildItem, canPreview,
  type BuildItem, type PreviewForm, type PreviewInput, type PreviewResponse, type Variant } from "@/lib/eventBuildPreview";
import { money } from "@/lib/format";
import { loginHref } from "@/lib/next";
import styles from "./smart-build-preview.module.css";

type Scope = {token:string|null;org:string|null};
type DisplayItem = {item:BuildItem;name:string;hallName:string|null};
type DisplayVariant = Variant & {display:DisplayItem[]};
type Result = {scope:Scope;status:PreviewResponse["status"];variants:DisplayVariant[];stale:boolean};
const PREVIEW_PATH="/events/new/preview";
const freshForm=():PreviewForm=>({city:"Москва",startDate:"",startTime:"",endDate:"",endTime:"",guests:"",budget:"",
  roles:[{slot:"role-1",category:"",required:true}],requiresAssembly:false,requiresEquipment:true});
const labels={economy:"Экономный",optimal:"Оптимальный",premium:"Премиальный"};
const same=(scope:Scope)=>scope.token===getToken()&&scope.org===getActiveOrg();

class ReadFailure extends Error { constructor(readonly status:number){super(String(status));} }
async function json(path:string,signal:AbortSignal,scope?:Scope,input?:PreviewInput):Promise<unknown>{
 const headers:Record<string,string>={};
 if(scope?.token)headers.Authorization=`Bearer ${scope.token}`;
 // /me must not echo the requested workspace via X-Booker-Org.
 if(input&&scope?.org){headers["X-Booker-Org"]=scope.org;headers["Content-Type"]="application/json";}
 const response=await fetch(apiBase()+path,{method:input?"POST":"GET",headers,body:input?JSON.stringify(input):undefined,
   cache:"no-store",credentials:"omit",signal});
 if(!response.ok)throw new ReadFailure(response.status);
 return response.json();
}
function errorCopy(e:unknown):string{
 if(e instanceof ReadFailure){
   if(e.status===401)return "Сессия истекла. Войдите снова.";
   if(e.status===403||e.status===409)return "Рабочее пространство не подтверждено. Проверьте активную организацию заказчика.";
   if(e.status===404)return "Предварительный подбор сейчас недоступен.";
   if(e.status===422)return "Проверьте параметры мероприятия.";
   if(e.status===429)return "Слишком много попыток. Попробуйте позже.";
 }
 return "Не удалось загрузить варианты. Повторите подбор.";
}

export function SmartBuildPreviewClient(){
 const [scope,setScope]=useState<Scope|null>(null);
 const scopeRef=useRef<Scope|null>(null), requestRef=useRef<AbortController|null>(null), version=useRef(0);
 const [form,setForm]=useState(freshForm), nextSlot=useRef(2);
 const [pinLabels,setPinLabels]=useState<Record<string,string>>({});
 const [access,setAccess]=useState<"loading"|"allowed"|"denied"|"failed">("loading");
 const [retry,setRetry]=useState(0),[busy,setBusy]=useState(false),[error,setError]=useState(""),[result,setResult]=useState<Result|null>(null);
 const invalidate=useCallback(()=>{
   version.current++;requestRef.current?.abort();requestRef.current=null;
   setBusy(false);setResult(null);setError("");
 },[]);
 const sync=useCallback(()=>{
   const next={token:getToken(),org:getActiveOrg()};
   if(scopeRef.current&&scopeRef.current.token===next.token&&scopeRef.current.org===next.org)return;
   scopeRef.current=next;
   invalidate();setAccess("loading");setScope(next);setForm(freshForm());setPinLabels({});nextSlot.current=2;
 },[invalidate]);
 const recheck=useCallback(()=>{
   if(!scopeRef.current||!same(scopeRef.current)){sync();return;}
   if(scopeRef.current.token&&scopeRef.current.org){invalidate();setAccess("loading");setRetry(n=>n+1);}
 },[sync,invalidate]);
 useEffect(()=>{
   sync();
   const visible=()=>{if(document.visibilityState==="visible")recheck();};
   window.addEventListener("storage",sync);window.addEventListener("focus",recheck);
   document.addEventListener("visibilitychange",visible);
   return()=>{window.removeEventListener("storage",sync);window.removeEventListener("focus",recheck);
     document.removeEventListener("visibilitychange",visible);requestRef.current?.abort();};
 },[sync,recheck]);
 useEffect(()=>{
   if(!scope?.token||!scope.org)return;
   if(!same(scope)){sync();return;}
   const c=new AbortController();
   const valid=()=>!c.signal.aborted&&scopeRef.current===scope&&same(scope);
   setAccess("loading");
   void json("/me",c.signal,scope).then(me=>{if(valid())setAccess(canPreview(me,scope.org)?"allowed":"denied");else if(!c.signal.aborted)sync();})
    .catch(()=>{if(valid())setAccess("failed");else if(!c.signal.aborted)sync();});
   return()=>c.abort();
 },[scope,retry,sync]);
 function change<K extends keyof PreviewForm>(key:K,value:PreviewForm[K]){
  invalidate();
  const contextual=["city","startDate","startTime","endDate","endTime","guests","requiresAssembly","requiresEquipment"].includes(key);
  if(contextual)setPinLabels({});
  setForm(prev=>({...prev,[key]:value,...(contextual?{roles:prev.roles.map(({pin:_pin,...role})=>role)}:{})}));
 }
 function roleChange(slot:string,category:string){
  invalidate();setPinLabels(prev=>{const next={...prev};delete next[slot];return next;});
  setForm(prev=>({...prev,roles:prev.roles.map(r=>r.slot===slot?{slot,category,required:r.required}:r)}));
 }
 function pinItem(display:DisplayItem){
  invalidate();const {item}=display;
  setForm(prev=>({...prev,roles:prev.roles.map(r=>r.slot===item.slot?{...r,pin:{resource_id:item.resource_id,...(item.hall_id?{hall_id:item.hall_id}:{})}}:r)}));
  setPinLabels(prev=>({...prev,[item.slot]:display.name+(display.hallName?` · ${display.hallName}`:"")}));
 }
 function clearPin(slot:string){
  invalidate();
  setForm(prev=>({...prev,roles:prev.roles.map(r=>r.slot===slot?{slot,category:r.category,required:r.required}:r)}));
  setPinLabels(prev=>{const next={...prev};delete next[slot];return next;});
 }
 async function calculate(){
   if(!scope?.token||!scope.org||access!=="allowed"||!same(scope)){sync();return;}
   const input=makePreviewInput(form);
   if(!input){setError("Укажите дату и время начала и окончания, бюджет, гостей и обязательную роль.");return;}
   invalidate();const c=new AbortController(),serial=++version.current;
   requestRef.current=c;setBusy(true);
   const still=()=>!c.signal.aborted&&scopeRef.current===scope&&same(scope)&&version.current===serial;
   try{
     const raw=await json("/event-build/preview",c.signal,scope,input);
     if(!still())return;
     const reviewed=readPreviewResponse(raw,input);
     if(!reviewed)throw new Error("Invalid preview response");
     // Only current anonymous public profiles. Never forward workspace credentials or
     // display a stale name or a known price that disappeared from the public profile.
     // The endpoint alone binds the tariff to duration; public tariffs omit hours.
     const profiles=new Map<string,unknown>(), variants:DisplayVariant[]=[];
     let stale=false;
     for(const v of reviewed.variants){
       const display:DisplayItem[]=[];
       for(const item of v.items){
         const path=`/${item.resource_type==="artist"?"artists":"venues"}/${encodeURIComponent(item.resource_id)}`;
         if(!profiles.has(path)){
           try{profiles.set(path,await json(path,c.signal));}
           catch{if(!still())return;profiles.set(path,null);}
         }
         if(!still())return;
         const publicFact=readPublicBuildItem(item,input,profiles.get(path));
         if(!publicFact){stale=true;break;}
         display.push({item,...publicFact});
       }
       if(display.length===v.items.length)variants.push({...v,display});
     }
     if(still())setResult({scope,status:reviewed.status,variants,stale});
   }catch(e){if(still())setError(errorCopy(e));}
   finally{if(still()){setBusy(false);requestRef.current=null;}else if(!c.signal.aborted&&scopeRef.current===scope&&!same(scope))sync();}
 }
 const shown=result&&scope===result.scope&&same(result.scope)?result:null;
 const permitted=scope&&same(scope)&&access==="allowed";
 return <main className={styles.page}>
  <Link href="/events/new" className={styles.back}>← Вернуться к конструктору</Link>
  <p className="kicker">Event Studio · дополнительный подбор</p>
  <h1>Предварительный подбор</h1>
  <p className={styles.notice}>Подберите возможные варианты состава. Это не бронь и не оффер. Итоговую цену и возможность бронирования подтвердят участники.</p>
  {!scope||!same(scope)?<p role="status">Проверяем рабочее пространство…</p>
    :!scope.token?<p><Link className="btn" href={loginHref(PREVIEW_PATH)}>Войти для подбора</Link></p>
    :!scope.org||access==="denied"?<p role="status">Выберите рабочее пространство заказчика с правами владельца, администратора или менеджера. <Link href="/profile">Проверить профиль</Link></p>
    :access==="loading"?<p role="status">Проверяем доступ…</p>
    :access==="failed"?<p role="alert">Не удалось проверить доступ. <button className="btn secondary" onClick={()=>setRetry(n=>n+1)}>Повторить проверку</button></p>:null}
  {permitted?<form className={styles.form} onSubmit={e=>{e.preventDefault();void calculate();}}>
   <section className={styles.card}>
    <h2>Параметры мероприятия</h2>
    <div className={styles.grid}>
      <label>Город<select value={form.city} onChange={e=>change("city",e.target.value)}>{PILOT_CITIES.map(c=><option key={c}>{c}</option>)}</select></label>
      <label>Количество гостей<input type="number" min="1" max="2147483647" step="1" required value={form.guests} onChange={e=>change("guests",e.target.value)}/></label>
      <label>Дата начала<input type="date" required value={form.startDate} onChange={e=>change("startDate",e.target.value)}/></label>
      <label>Время начала (МСК)<input type="time" required value={form.startTime} onChange={e=>change("startTime",e.target.value)}/></label>
      <label>Дата окончания<input type="date" required value={form.endDate} onChange={e=>change("endDate",e.target.value)}/></label>
      <label>Время окончания (МСК)<input type="time" required value={form.endTime} onChange={e=>change("endTime",e.target.value)}/></label>
      <label>Бюджет, ₽<input type="number" min="1" max="2147483647" step="1" required value={form.budget} onChange={e=>change("budget",e.target.value)}/></label>
    </div>
    <p className={styles.hint}>Укажите время окончания самостоятельно, включая дату, если мероприятие заканчивается после полуночи. Подбор доступен для периода до 24 часов в пределах ближайших 366 дней. Бюджет — ваш лимит, а не цена.</p>
   </section>
   <section className={styles.card}>
    <h2>Состав мероприятия</h2><p className={styles.hint}>Хотя бы одна обязательная роль. До трёх артистов и одной площадки; дополнительные роли не гарантируют премиум-вариант.</p>
    {form.roles.map((r,i)=><div className={styles.role} key={r.slot}>
       <label>Роль {i+1}<select required value={r.category} onChange={e=>roleChange(r.slot,e.target.value)}><option value="">Выберите роль</option>
       {Object.entries(CATEGORY).map(([code,text])=><option key={code} value={code}>{text}</option>)}</select></label>
       <label className={styles.check}><input type="checkbox" checked={r.required} onChange={e=>change("roles",form.roles.map(a=>a.slot===r.slot?{...a,required:e.target.checked}:a))}/>Обязательная роль</label>
       {r.pin?<div className={styles.pin}>Закреплено: {pinLabels[r.slot]} <button type="button" className="btn secondary" onClick={()=>clearPin(r.slot)}>Снять</button></div>:null}
       {form.roles.length>1?<button type="button" className="btn secondary" onClick={()=>{clearPin(r.slot);change("roles",form.roles.filter(a=>a.slot!==r.slot));}}>Убрать роль {i+1}</button>:null}
    </div>)}
    <button className="btn secondary" type="button" disabled={form.roles.length>=4} onClick={()=>change("roles",[...form.roles,{slot:`role-${nextSlot.current++}`,category:"",required:false}])}>Добавить роль</button>
    <label className={styles.check}><input type="checkbox" checked={form.requiresAssembly} onChange={e=>change("requiresAssembly",e.target.checked)}/>Проверить монтаж и демонтаж</label>
    <label className={styles.check}><input type="checkbox" checked={form.requiresEquipment} onChange={e=>change("requiresEquipment",e.target.checked)}/>Проверить оборудование</label>
    {form.requiresEquipment?<p className={styles.hint}>Без подтверждённого состава оборудования его совместимость остаётся неизвестной.</p>:null}
   </section>
   <button className="btn" type="submit" disabled={busy}>{busy?"Подбираем…":"Подобрать варианты"}</button>
   {busy?<p role="status">Проверяем каталог…</p>:null}
   {error?<p role="alert" className={styles.notice}>{error}</p>:null}
  </form>:null}
  {permitted&&shown?<section aria-label="Варианты подбора" className={styles.results}>
   <h2>Варианты подбора</h2>
   {shown.status==="incomplete"?<p role="status">Подбор неполный: проверена часть каталога. Это не окончательный выбор.</p>:null}
   {shown.stale?<p role="status">Часть вариантов изменилась или недоступна. Повторите подбор.</p>:null}
   {!shown.variants.length?<p role="status">Недостаточно данных для варианта по этим параметрам. Измените условия или повторите подбор.</p>:null}
   <div className={styles.cards}>{shown.variants.map(v=><article key={v.tier} className={styles.card}>
     <h3>{labels[v.tier]}</h3>
     <p className={styles.total}>{v.known_floor_rub===null?"Цена по запросу":`Известные тарифы: от ${money(v.known_floor_rub)}`}</p>
     <p>Позиции без цены: {v.unknown_cost_count}. Остальные расходы уточняются.</p>
     <p>{v.compatibility==="match"?"По проверенным условиям найдено соответствие. Бронирование не подтверждено.":"Совместимость не подтверждена: требуется уточнение."}</p>
     <ul className={styles.items}>{v.display.map(d=><li key={d.item.slot}>
       <span>{categoryLabel(form.roles.find(r=>r.slot===d.item.slot)?.category)} · <strong>{d.name}</strong>{d.hallName?` · ${d.hallName}`:""}</span>
       <span>{d.item.from_rub===null?"Цена по запросу":`Тариф на момент подбора: от ${money(d.item.from_rub)}`}</span>
       <button type="button" className="btn secondary" onClick={()=>pinItem(d)}>Закрепить для следующего подбора</button>
     </li>)}</ul>
   </article>)}</div>
   <p className={styles.notice}>Варианты не применены к конструктору; заявок и бронирований не создано.</p>
  </section>:null}
 </main>;
}
