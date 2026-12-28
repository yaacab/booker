import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {TariffPackageDisclosurePanel} from "./TariffPackageDisclosurePanel";
import type {TariffDisclosureSnapshot} from "@/lib/tariffDisclosure";

const scope={tariffKey:"org/profile/secret-tariff-id",role:"artist" as const,profileId:"profile",tariffId:"secret-tariff-id"};
const digest="a".repeat(64),revision="00000000-0000-4000-8000-000000000001";
const value={enabled:false,preview:{id:scope.tariffId,title:"Демо-тариф",honorarium_rub:30000,public_package:{
  version:1,tariff_unit:"set",duration_minutes:120,artist:{performers:2,sets:3,setup_minutes:40},
  items:[{category:"sound",label:"Микшер",fulfilment:"included",quantity:2,note:"Две позиции"}],
  technical_rider_summary:[{category:"light",label:"Свет",fulfilment:"paid_extra",basis:"за комплект",extra_amount_rub:5000}],
  hospitality_rider_summary:[{category:"hospitality",label:"Гримёрная",fulfilment:"customer_provides"}],
}},preview_digest:digest,revision:null};
const snapshot:TariffDisclosureSnapshot={scope,value};
const props={scope,memberRole:"owner",snapshot,onChange:async()=>({kind:"failed" as const}),onRefresh:async()=>null};

test("owner preview renders exact known structured facts, not raw identifiers or legacy data",()=>{
  const html=renderToStaticMarkup(<TariffPackageDisclosurePanel {...props}/>);
  for(const text of ["Демо-тариф","30 000 ₽","Единица цены","Сет","Длительность, мин","Количество исполнителей","Количество сетов","Монтаж и настройка, мин","Микшер","Две позиции","Включено","Технический райдер","За доплату","за комплект","5 000 ₽","Бытовой райдер","Гримёрная","Предоставляет заказчик","На сайте этих данных пока нет","Черновик — не согласие","согласие можно отозвать в любой момент","Проверил(а) эту версию","будущий показ именно этих сведений заказчикам","Личных и закрытых данных нет","Подтвердить согласие"])assert.ok(html.includes(text),text);
  assert.doesNotMatch(html, /secret-tariff-id|preview_digest|public_package|expected_revision|hours|aaaaaaaaaaaa/);
  assert.match(html, /<input type="checkbox"[^>]*\/>/);
  assert.doesNotMatch(html, /checked=""/);
  assert.match(html, /<button[^>]*class="tariff-disclosure-confirm-button"[^>]*disabled="">(?:<span>)?Подтвердить согласие/);
  assert.doesNotMatch(html, /aria-hidden="true">✓/);
});
test("only owner/admin preview; foreign and malformed snapshot cannot enable or expose facts",()=>{
  for(const memberRole of ["manager","viewer",""])assert.equal(renderToStaticMarkup(<TariffPackageDisclosurePanel {...props} memberRole={memberRole}/>),"");
  assert.match(renderToStaticMarkup(<TariffPackageDisclosurePanel {...props} memberRole="admin"/>),/Демо-тариф/);
  for(const bad of [{scope:{...scope,profileId:"foreign"},value}, {scope,value:{...value,revision:"invalid"}}, {scope,value:undefined}]){
    const html=renderToStaticMarkup(<TariffPackageDisclosurePanel {...props} snapshot={bad}/>);
    assert.match(html,/role="alert"/);
    assert.doesNotMatch(html,/Демо-тариф|Подтвердить согласие|Отозвать согласие/);
  }
});
test("saved consent is not public visibility and enables separate opt-out only",()=>{
  const html=renderToStaticMarkup(<TariffPackageDisclosurePanel {...props} snapshot={{scope,value:{...value,enabled:true,revision}}}/>);
  assert.match(html,/Согласие на будущий показ сохранено/);
  assert.match(html,/Отозвать согласие/);
  assert.doesNotMatch(html,/Подтвердить согласие на будущий показ|checked=""/);
  assert.doesNotMatch(html,/00000000-0000-4000-8000-000000000001/);
});
