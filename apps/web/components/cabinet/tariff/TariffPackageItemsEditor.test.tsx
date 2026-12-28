import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {
  TariffPackageItemsEditor, blankTariffPackageItemDraft,
  tariffPackageItemDraft, validateTariffPackageItems,
} from "./TariffPackageItemsEditor";

const canonical = {category:"sound", label:"Микшер", fulfilment:"paid_extra", quantity:2,
  basis:"за комплект",note:"С кабелем",extra_amount_rub:5000} as const;
const valid = {category:"sound", label:"Микшер", fulfilment:"included"} as const;

test("a blank row is not a default inclusion or a silently omitted item",()=>{
  const draft=blankTariffPackageItemDraft();
  assert.deepEqual(draft,{category:"",label:"",fulfilment:"",quantity:"",basis:"",note:"",extra_amount_rub:""});
  assert.equal(validateTariffPackageItems([draft]).kind,"invalid");
  assert.deepEqual(validateTariffPackageItems([]),{kind:"valid",value:[]});
});

test("saved values survive an unchanged draft roundtrip; optional blank stays unspecified",()=>{
  assert.deepEqual(validateTariffPackageItems([tariffPackageItemDraft(canonical)]),{kind:"valid",value:[canonical]});
  assert.deepEqual(validateTariffPackageItems([tariffPackageItemDraft(valid)]),{kind:"valid",value:[valid]});
  assert.deepEqual(validateTariffPackageItems([tariffPackageItemDraft({...valid,fulfilment:"on_request"})]),{kind:"valid",value:[{...valid,fulfilment:"on_request"}]});
});

test("invalid raw numeric or text input never becomes an omitted field, duplicate or zero",()=>{
  const draft=tariffPackageItemDraft(valid);
  for(const change of [
    {quantity:"0"},{quantity:"-1"},{quantity:"1.2"},{quantity:"1e2"},{quantity:"NaN"},{quantity:"2147483648"},{quantity:" "},
    {category:"unsupported"},{fulfilment:""},{label:" "},{label:"x".repeat(121)},{basis:"x".repeat(65)},{note:"x".repeat(501)},
    {extra_amount_rub:"1"},{fulfilment:"paid_extra",extra_amount_rub:"1"},{fulfilment:"paid_extra",extra_amount_rub:"0",basis:"за день"},
  ]) {
    assert.equal(validateTariffPackageItems([{...draft,...change}]).kind,"invalid",JSON.stringify(change));
  }
  assert.equal(validateTariffPackageItems([draft,{...draft,label:" МИКШЕР "}]).kind,"invalid");
  assert.equal(validateTariffPackageItems(Array.from({length:31},(_,i)=>({...draft,label:String(i)}))).kind,"invalid");
});

test("editor is labelled uniquely, offers all fulfilment options and makes retained incompatible extra visible",()=>{
  const html=renderToStaticMarkup(<TariffPackageItemsEditor idPrefix="technical-1" label="Технический райдер"
    items={[{...tariffPackageItemDraft(canonical),fulfilment:"included"}]} onChange={()=>{}}/>);
  assert.match(html,/Технический райдер/);
  assert.match(html,/id="technical-1-0-extra_amount_rub"/);
  assert.match(html,/value="5000"/);
  assert.match(html,/aria-invalid="true"/);
  for(const code of ["included","customer_provides","paid_extra","on_request"]) assert.match(html,new RegExp('value="'+code+'"'));
  assert.match(html,/type="button"/);
  const empty=renderToStaticMarkup(<TariffPackageItemsEditor idPrefix="hospitality-2" label="Бытовой райдер" items={[]} onChange={()=>{}} disabled/>);
  assert.match(empty,/Нет указанных позиций/);
  assert.match(empty,/disabled=""/);
  assert.doesNotMatch(empty,/technical-1/);
});
