import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {readTariffPackage} from "@/lib/tariffPackage";
import {blankTariffPackageItemDraft, tariffPackageItemDraft} from "./TariffPackageItemsEditor";
import {createTariffListsDraft,buildTariffListsPackage,TariffPackageListsPanel} from "./TariffPackageListsPanel";

const row={category:"sound",label:"Микшер",fulfilment:"included"} as const;
const extra={category:"light",label:"Свет",fulfilment:"paid_extra",basis:"за комплект",extra_amount_rub:5000} as const;
const saved=readTariffPackage({version:1,tariff_unit:"set",duration_minutes:90,artist:{performers:2},
  items:[row],technical_rider_summary:null,hospitality_rider_summary:[extra]},"artist");

test("unknown, invalid and stale/unknown hall do not become editable absence",()=>{
  assert.equal(createTariffListsDraft({kind:"unknown"},"artist"),null);
  assert.equal(createTariffListsDraft({kind:"invalid"},"artist"),null);
  assert.equal(createTariffListsDraft({kind:"saved",value:{version:1,venue:{hall_id:"h"}}},"artist"),null);
  const venue=readTariffPackage({version:1,venue:{hall_id:"h"},items:[row]},"venue");
  assert.equal(createTariffListsDraft(venue,"venue"),null);
  assert.equal(createTariffListsDraft(venue,"venue",new Set(["other"])),null);
  assert.ok(createTariffListsDraft(venue,"venue",new Set(["h"])));
});

test("known absent, saved empty and untouched canonical values create no write",()=>{
  for(const state of [{kind:"absent"} as const,readTariffPackage({version:1},"artist"),saved]){
    const draft=createTariffListsDraft(state,"artist")!;
    assert.deepEqual(buildTariffListsPackage(state,"artist",draft),{kind:"unchanged"});
  }
  const draft=createTariffListsDraft(saved,"artist")!;
  draft.items[0].label=" Микшер ";
  assert.deepEqual(buildTariffListsPackage(saved,"artist",draft),{kind:"unchanged"});
});

test("one explicit list change preserves core, other lists and missing/null semantics",()=>{
  const draft=createTariffListsDraft(saved,"artist")!;
  draft.items=[tariffPackageItemDraft(extra)];
  const result=buildTariffListsPackage(saved,"artist",draft);
  assert.deepEqual(result,{kind:"ready",value:{version:1,tariff_unit:"set",duration_minutes:90,artist:{performers:2},
    items:[extra],technical_rider_summary:null,hospitality_rider_summary:[extra]}});
  draft.items=[];
  assert.deepEqual(buildTariffListsPackage(saved,"artist",draft),
    {kind:"ready",value:{version:1,tariff_unit:"set",duration_minutes:90,artist:{performers:2},
      items:[],technical_rider_summary:null,hospitality_rider_summary:[extra]}});
  assert.deepEqual(buildTariffListsPackage({kind:"absent"},"artist",{
    items:[],technical_rider_summary:[tariffPackageItemDraft(extra)],hospitality_rider_summary:[],
  }),{kind:"ready",value:{version:1,technical_rider_summary:[extra]}});
});

test("invalid draft and combined package byte limit block save without discarding text",()=>{
  const draft=createTariffListsDraft(saved,"artist")!;
  draft.items.push(blankTariffPackageItemDraft());
  assert.equal(buildTariffListsPackage(saved,"artist",draft).kind,"error");
  assert.equal(draft.items.length,2);
  const rows=Array.from({length:10},(_,i)=>tariffPackageItemDraft({...row,label:String(i),note:"я".repeat(500)}));
  assert.equal(buildTariffListsPackage(saved,"artist",{items:rows,technical_rider_summary:rows,hospitality_rider_summary:[]}).kind,"error");
  assert.equal(rows[0].note.length,500);
});

test("private draft panel read-only state has truthful copy and only verified values allow editing",()=>{
  const base={tariffKey:"venue-a",role:"artist" as const,onSave:async()=>false};
  const missing=renderToStaticMarkup(<TariffPackageListsPanel {...base} state={{kind:"unknown"}}/>);
  assert.match(missing,/черновик/i);
  assert.match(missing,/Показ заказчикам настраивается отдельно/);
  assert.match(missing,/role="alert"/);
  assert.doesNotMatch(missing,/Изменить состав и райдер/);
  const ready=renderToStaticMarkup(<TariffPackageListsPanel {...base} state={saved}/>);
  assert.match(ready,/Изменить состав и райдер/);
  assert.doesNotMatch(ready,/role="alert"/);
});
