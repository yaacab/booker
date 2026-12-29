"use client";

import React from "react";
import {readTariffPackage, type TariffPackageItem} from "@/lib/tariffPackage";

const fieldStyle: React.CSSProperties={minWidth:0,gridTemplateColumns:"minmax(0, 1fr)"};
const controlStyle: React.CSSProperties={minWidth:0,width:"100%",maxWidth:"100%"};

const categories: readonly [TariffPackageItem["category"],string][] = [
  ["sound","Звук"],["light","Свет"],["equipment","Оборудование"],["setup","Монтаж"],
  ["travel","Выезд"],["catering","Питание"],["hospitality","Бытовые условия"],
  ["cleaning","Уборка"],["security","Охрана"],["other","Другое"],
];
const fulfilments: readonly [TariffPackageItem["fulfilment"],string][] = [
  ["included","Включено"],["customer_provides","Предоставляет заказчик"],
  ["paid_extra","За доплату"],["on_request","По запросу"],
];

export type TariffPackageItemDraft = Record<keyof TariffPackageItem,string>;
export type TariffPackageItemsValidation =
  | {kind:"valid";value:TariffPackageItem[]}
  | {kind:"invalid";errors:string[]};

export function blankTariffPackageItemDraft():TariffPackageItemDraft {
  return {category:"",label:"",fulfilment:"",quantity:"",basis:"",note:"",extra_amount_rub:""};
}
export function tariffPackageItemDraft(item:TariffPackageItem):TariffPackageItemDraft {
  return {
    category:item.category,label:item.label,fulfilment:item.fulfilment,
    quantity:item.quantity == null ? "" : String(item.quantity),
    basis:item.basis ?? "",note:item.note ?? "",
    extra_amount_rub:item.extra_amount_rub == null ? "" : String(item.extra_amount_rub),
  };
}
function optionalInt(value:string):number|undefined|null {
  if (value === "") return undefined;
  if (!/^\d+$/u.test(value)) return null;
  const n=Number(value);
  return Number.isInteger(n) && n>0 && n<=2_147_483_647 ? n : null;
}

export function validateTariffPackageItems(items:readonly TariffPackageItemDraft[]):TariffPackageItemsValidation {
  const errors:string[]=[];
  const value:TariffPackageItem[]=[];
  const seen=new Set<string>();
  if (items.length>30) errors.push("Допустимо не более 30 позиций.");
  items.forEach((item,index)=>{
    const start=errors.length;
    const error=(message:string)=>errors.push(`Позиция ${index+1}: ${message}`);
    const category=categories.find(([code])=>code===item.category)?.[0];
    const fulfilment=fulfilments.find(([code])=>code===item.fulfilment)?.[0];
    const label=item.label.trim(), basis=item.basis.trim(), note=item.note.trim();
    const quantity=optionalInt(item.quantity), extra=optionalInt(item.extra_amount_rub);
    if (!category) error("выберите категорию.");
    if (!fulfilment) error("выберите условие предоставления.");
    if (!label || Array.from(label).length>120) error("укажите название (1–120 символов).");
    if (Array.from(basis).length>64) error("основание доплаты: до 64 символов.");
    if (Array.from(note).length>500) error("примечание: до 500 символов.");
    if (quantity===null) error("количество должно быть положительным целым числом до 2 147 483 647.");
    if (extra===null) error("доплата должна быть положительным целым числом до 2 147 483 647.");
    if (item.extra_amount_rub!=="" && (fulfilment!=="paid_extra" || !basis))
      error("для суммы доплаты выберите «За доплату» и укажите основание либо очистите сумму.");
    const key=JSON.stringify([category,label.replace(/\s+/gu," ").toUpperCase().toLowerCase()]);
    if (category && label && seen.has(key)) error("такая позиция уже есть в списке.");
    seen.add(key);
    if (errors.length===start && category && fulfilment) value.push({
      category,label,fulfilment,
      ...(quantity!=null ? {quantity} : {}),
      ...(basis ? {basis}: {}),...(note ? {note}: {}),
      ...(extra!=null ? {extra_amount_rub:extra}: {}),
    });
  });
  if (errors.length) return {kind:"invalid",errors};
  // Match the shared read contract for this section; the parent checks the
  // complete package size across all three sections before saving.
  if (readTariffPackage({version:1,items:value},"artist").kind!=="saved") {
    return {kind:"invalid",errors:["Список превышает допустимый размер или содержит некорректные данные."]};
  }
  return {kind:"valid",value};
}

type Props = {
  /** Unique per editor instance, stable while editing. */
  idPrefix:string;
  label:string;
  items:readonly TariffPackageItemDraft[];
  onChange:(items:TariffPackageItemDraft[],validation:TariffPackageItemsValidation)=>void;
  disabled?:boolean;
};

export function TariffPackageItemsEditor({idPrefix,label,items,onChange,disabled=false}:Props) {
  const validation=validateTariffPackageItems(items);
  function change(next:TariffPackageItemDraft[]) {
    if (!disabled) onChange(next,validateTariffPackageItems(next));
  }
  function update(index:number,key:keyof TariffPackageItemDraft,value:string) {
    change(items.map((item,i)=>i===index ? {...item,[key]:value} : item));
  }
  const errorsId=`${idPrefix}-errors`;
  return <fieldset disabled={disabled} style={{minWidth:0,border:0,padding:0,margin:0}}
    aria-describedby={validation.kind==="invalid" ? errorsId : undefined}>
    <legend>{label}</legend>
    {!items.length && <p className="timeline">Нет указанных позиций. Это не означает, что услуги отсутствуют.</p>}
    {items.map((item,index)=>{
      const id=(key:keyof TariffPackageItemDraft)=>`${idPrefix}-${index}-${key}`;
      const prefix=`Позиция ${index+1}:`;
      const rowInvalid=validation.kind==="invalid" && validation.errors.some(e=>e.startsWith(prefix));
      return <fieldset key={index} className="cabinet-inline-form" style={{minWidth:0,marginBlock:8,gridTemplateColumns:"minmax(0, 1fr)"}}
        aria-describedby={rowInvalid ? errorsId : undefined} aria-invalid={rowInvalid || undefined}>
        <legend>Позиция {index+1}</legend>
        <label style={fieldStyle} htmlFor={id("category")}>Категория
          <select style={controlStyle} id={id("category")} value={item.category} onChange={e=>update(index,"category",e.target.value)}>
            <option value="">Выберите категорию</option>
            {categories.map(([code,title])=><option key={code} value={code}>{title}</option>)}
          </select>
        </label>
        <label style={fieldStyle} htmlFor={id("label")}>Название
          <input style={controlStyle} id={id("label")} value={item.label} onChange={e=>update(index,"label",e.target.value)} />
        </label>
        <label style={fieldStyle} htmlFor={id("fulfilment")}>Условие предоставления
          <select style={controlStyle} id={id("fulfilment")} value={item.fulfilment} onChange={e=>update(index,"fulfilment",e.target.value)}>
            <option value="">Выберите условие</option>
            {fulfilments.map(([code,title])=><option key={code} value={code}>{title}</option>)}
          </select>
        </label>
        <label style={fieldStyle} htmlFor={id("quantity")}>Количество (необязательно)
          <input style={controlStyle} id={id("quantity")} inputMode="numeric" value={item.quantity} onChange={e=>update(index,"quantity",e.target.value)} />
        </label>
        <label style={fieldStyle} htmlFor={id("basis")}>Основание, например «за комплект» (необязательно)
          <input style={controlStyle} id={id("basis")} value={item.basis} onChange={e=>update(index,"basis",e.target.value)} />
        </label>
        {(item.fulfilment==="paid_extra" || item.extra_amount_rub!=="") && <label style={fieldStyle} htmlFor={id("extra_amount_rub")}>
          Сумма доплаты, ₽ (необязательно)
          <input style={controlStyle} id={id("extra_amount_rub")} inputMode="numeric" value={item.extra_amount_rub} onChange={e=>update(index,"extra_amount_rub",e.target.value)} />
        </label>}
        <label style={fieldStyle} htmlFor={id("note")}>Примечание (необязательно)
          <textarea style={controlStyle} id={id("note")} rows={2} value={item.note} onChange={e=>update(index,"note",e.target.value)} />
        </label>
        <button type="button" className="linkish" onClick={()=>change(items.filter((_,i)=>i!==index))}
          aria-label={`Удалить позицию ${index+1}`}>Удалить позицию</button>
      </fieldset>;
    })}
    {validation.kind==="invalid" && <ul id={errorsId} role="status" aria-live="polite">
      {validation.errors.map((error,index)=><li key={index}>{error}</li>)}
    </ul>}
    <button type="button" className="linkish" disabled={disabled || items.length>=30}
      onClick={()=>{if(items.length<30) change([...items,blankTariffPackageItemDraft()]);}}>Добавить позицию</button>
  </fieldset>;
}
