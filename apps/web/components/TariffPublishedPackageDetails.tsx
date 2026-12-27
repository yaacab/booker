import React, {type CSSProperties} from "react";
import {readTariffPackage,type TariffPackageItem,type TariffPackageRole} from "@/lib/tariffPackage";
import {money} from "@/lib/format";

const units={hour:"За час",set:"За сет",event:"За мероприятие",day:"За день"};
const categories:Record<TariffPackageItem["category"],string>={
  sound:"Звук",light:"Свет",equipment:"Оборудование",setup:"Монтаж",travel:"Выезд",catering:"Питание",
  hospitality:"Бытовые условия",cleaning:"Уборка",security:"Охрана",other:"Другое",
};
const groups:readonly [TariffPackageItem["fulfilment"],string][]=[
  ["included","Включено"],["customer_provides","Предоставляет заказчик"],
  ["paid_extra","За доплату"],["on_request","По запросу"],
];
const rootStyle:CSSProperties={
  boxSizing:"border-box",width:"100%",maxWidth:"100%",minWidth:0,whiteSpace:"normal",
  overflowWrap:"anywhere",color:"var(--workspace-ink, #1c1915)",background:"var(--workspace-paper, #fbf8f3)",
  border:"1px solid var(--workspace-line, #d8cbb9)",borderRadius:12,padding:"10px 12px",fontSize:14,lineHeight:1.5,
};
const titleStyle:CSSProperties={fontSize:14,lineHeight:1.5,margin:"10px 0 4px",whiteSpace:"normal",overflowWrap:"anywhere"};
const rowStyle:CSSProperties={margin:"3px 0",minWidth:0,whiteSpace:"normal",overflowWrap:"anywhere"};

function PackageRows({title,rows}:{title:string;rows:TariffPackageItem[]}) {
  if (!rows.length) return null;
  return <section style={{minWidth:0,marginTop:12}}>
    <h4 style={titleStyle}>{title}</h4>
    {groups.map(([kind,label])=>{
      const items=rows.filter(item=>item.fulfilment===kind);
      if (!items.length) return null;
      return <div key={kind} style={{minWidth:0,marginTop:8}}>
        <h5 style={titleStyle}>{label}</h5>
        <ul style={{listStyle:"disc",paddingInlineStart:20,margin:0,minWidth:0}}>
          {items.map((item,index)=><li key={index} style={rowStyle}>
            <b style={{whiteSpace:"normal",fontWeight:600}}>{item.label}</b>
            <div>{categories[item.category]}{item.quantity != null ? ` · Количество: ${item.quantity}` : ""}</div>
            {kind==="paid_extra" ? <div>{item.extra_amount_rub != null && item.basis
              ? `${money(item.extra_amount_rub)} · ${item.basis}`
              : "Сумма доплаты уточняется"}</div> : null}
            {item.basis && !(kind==="paid_extra" && item.extra_amount_rub != null) ? <div>Основание: {item.basis}</div> : null}
            {item.note ? <div>Примечание: {item.note}</div> : null}
          </li>)}
        </ul>
      </div>;
    })}
  </section>;
}

type Props={
  /** Exact current tariff identity; changing it resets the native disclosure. */
  tariffKey:string;
  tariffTitle?:string;
  role:TariffPackageRole;
  /** Only the explicit public projection. Never pass the private public_package draft or raw rider. */
  published_package:unknown;
  /** Current confirmed hall IDs/names from this exact venue's read, not another profile. */
  confirmedHalls?:readonly {id:string;name:string}[];
};

/** Optional per-tariff display; does not read, publish, quote, or modify data. */
export function TariffPublishedPackageDetails({tariffKey,tariffTitle,role,published_package,confirmedHalls}:Props) {
  const missing=<p style={{margin:"6px 0",fontSize:13,overflowWrap:"anywhere"}}>Состав не указан</p>;
  const state=readTariffPackage(published_package,role);
  if (state.kind!=="saved") return missing;
  const pkg=state.value;
  const hallId=pkg.venue?.hall_id;
  let hallName:string|undefined;
  if (hallId != null) {
    const matches=confirmedHalls?.filter(hall=>hall.id===hallId);
    if (!matches || matches.length!==1 || typeof matches[0].name!=="string" || !matches[0].name.trim()) return missing;
    hallName=matches[0].name;
  }
  const core:[string,string|undefined][]=[
    ["Единица цены",pkg.tariff_unit ? units[pkg.tariff_unit] : undefined],
    ["Длительность",pkg.duration_minutes != null ? `${pkg.duration_minutes} мин` : undefined],
    ...(role==="artist" ? [
      ["Исполнители",pkg.artist?.performers != null ? String(pkg.artist.performers) : undefined],
      ["Сеты",pkg.artist?.sets != null ? String(pkg.artist.sets) : undefined],
      ["Монтаж и настройка",pkg.artist?.setup_minutes != null ? `${pkg.artist.setup_minutes} мин` : undefined],
    ] as [string,string|undefined][] : [
      ["Зал",hallName],
      ["Ограничение гостей по пакету",pkg.venue?.guest_limit != null ? String(pkg.venue.guest_limit) : undefined],
      ["Время аренды",pkg.venue?.rental_minutes != null ? `${pkg.venue.rental_minutes} мин` : undefined],
      ["Время доступа",pkg.venue?.access_minutes != null ? `${pkg.venue.access_minutes} мин` : undefined],
    ] as [string,string|undefined][]),
  ];
  const explicitCore=core.filter(([,value])=>value!==undefined);
  const items=pkg.items ?? [],technical=pkg.technical_rider_summary ?? [],hospitality=pkg.hospitality_rider_summary ?? [];
  if (!explicitCore.length && !items.length && !technical.length && !hospitality.length) return missing;

  return <details key={tariffKey} style={rootStyle}>
    <summary style={{cursor:"pointer",minHeight:44,paddingBlock:8,boxSizing:"border-box",whiteSpace:"normal",overflowWrap:"anywhere",fontWeight:600}}>
      Состав тарифа{tariffTitle ? ` «${tariffTitle}»` : ""}
    </summary>
    {explicitCore.length ? <dl style={{margin:"8px 0",minWidth:0}}>
      {explicitCore.map(([label,value])=><div key={label} style={{...rowStyle,display:"flex",flexWrap:"wrap",gap:4}}>
        <dt>{label}:</dt><dd style={{margin:0,whiteSpace:"normal",overflowWrap:"anywhere",minWidth:0,fontWeight:600}}>{value}</dd>
      </div>)}
    </dl> : null}
    {items.length ? <PackageRows title="Состав пакета" rows={items}/> : missing}
    <PackageRows title="Технический райдер" rows={technical}/>
    <PackageRows title="Бытовой райдер" rows={hospitality}/>
    <p style={{fontSize:13,margin:"12px 0 0",lineHeight:1.5,whiteSpace:"normal"}}>
      Условия указаны исполнителем или площадкой. Окончательный состав, стоимость и доступность уточняются в предложении.{role==="venue" ? " Для площадки фактическая вместимость и рассадка уточняются отдельно." : ""}
    </p>
  </details>;
}
