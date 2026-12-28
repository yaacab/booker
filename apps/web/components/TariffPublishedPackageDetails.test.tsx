import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {TariffPublishedPackageDetails} from "./TariffPublishedPackageDetails";

const base={tariffKey:"a-tariff",tariffTitle:"Сет",role:"artist" as const};
const row={category:"sound",label:"Микшер",fulfilment:"included"} as const;
const packageValue={
  version:1,tariff_unit:"event",duration_minutes:90,artist:{performers:2,sets:1,setup_minutes:40},
  items:[row,{category:"travel",label:"Выезд",fulfilment:"paid_extra",extra_amount_rub:5000,basis:"за комплект"},
    {category:"light",label:"Свет",fulfilment:"paid_extra"},
    {category:"other",label:"<script>supplier text</script>",fulfilment:"on_request"}],
  technical_rider_summary:[{category:"equipment",label:"Розетка",fulfilment:"customer_provides",quantity:2}],
  hospitality_rider_summary:[{category:"hospitality",label:"Гримёрная",fulfilment:"on_request",note:"Согласовать"}],
};
const html=(published_package:unknown)=>renderToStaticMarkup(<TariffPublishedPackageDetails {...base} published_package={published_package}/>);

test("missing, malformed, wrong-role or empty public package never renders raw contents",()=>{
  for(const value of [undefined,null,{version:1},{version:2,items:[row]},{version:1,items:[]},
    {version:1,items:[{...row,note:"private sentinel",extra_amount_rub:100}]},
    {version:1,venue:{hall_id:"foreign-hall"},items:[row]}]){
    const rendered=html(value);
    assert.match(rendered,/Состав не указан/);
    assert.doesNotMatch(rendered,/Микшер|private sentinel|foreign-hall|<details/);
  }
});

test("valid exact artist tariff renders optional collapsed sections and explicit conditions only",()=>{
  const rendered=html(packageValue);
  assert.match(rendered,/<details(?![^>]* open)/);
  assert.match(rendered,/<summary[^>]*>Состав тарифа «Сет»/);
  for(const label of ["Единица цены","За мероприятие","Длительность","90 мин","Исполнители","Сеты","Монтаж",
    "Состав пакета","Включено","Микшер","За доплату","Выезд","за комплект","Сумма доплаты уточняется",
    "Технический райдер","Предоставляет заказчик","Розетка","Бытовой райдер","По запросу","Гримёрная","Согласовать"])
    assert.ok(rendered.includes(label),label);
  assert.match(rendered,/5[\s\u00a0\u202f]000\s?₽/);
  assert.match(rendered,/&lt;script&gt;supplier text&lt;\/script&gt;/);
  assert.doesNotMatch(rendered,/<script>|href=|Итого|подтверждённая бронь|>0 ₽/);
});

test("optional unit and duration stay independent; empty lists make no exclusion statement",()=>{
  const unit=html({version:1,tariff_unit:"hour",items:[]});
  assert.match(unit,/За час/);assert.doesNotMatch(unit,/Длительность|120 мин|Не включено|0 ₽/);
  assert.match(unit,/Состав не указан/);
  const duration=html({version:1,duration_minutes:30});
  assert.match(duration,/30 мин/);assert.doesNotMatch(duration,/Единица цены|За час/);
});

test("venue hall only resolved from one confirmed same-profile hall, stale package hides all",()=>{
  const venue={version:1,tariff_unit:"day",venue:{hall_id:"hall-id",guest_limit:80,rental_minutes:300,access_minutes:60},items:[row]};
  const props={tariffKey:"v-tariff",role:"venue" as const,published_package:venue};
  const ok=renderToStaticMarkup(<TariffPublishedPackageDetails {...props} confirmedHalls={[{id:"hall-id",name:"Большой зал"}]}/>);
  for(const text of ["Большой зал","Ограничение гостей по пакету","80","300 мин","60 мин","фактическая вместимость"])
    assert.ok(ok.includes(text),text);
  assert.doesNotMatch(ok,/hall-id|До 80 гостей|проверено/);
  for(const halls of [undefined,[],[{id:"different",name:"Чужой зал"}],[{id:"hall-id",name:""}],
    [{id:"hall-id",name:"Большой зал"},{id:"hall-id",name:"Чужой зал"}]]){
    const invalid=renderToStaticMarkup(<TariffPublishedPackageDetails {...props} confirmedHalls={halls}/>);
    assert.match(invalid,/Состав не указан/);
    assert.doesNotMatch(invalid,/Большой зал|Чужой зал|Микшер|80|hall-id/);
  }
});
