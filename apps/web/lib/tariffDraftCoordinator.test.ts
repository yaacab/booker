import test from "node:test";
import assert from "node:assert/strict";
import { createTariffDraftCoordinator, confirmedTariffSnapshot, sameTariffSnapshot } from "./tariffDraftCoordinator";
import { readTariffPackage } from "./tariffPackage";

test("one edit session and one synchronous mutation across siblings",()=>{
  const lock=createTariffDraftCoordinator();
  assert.equal(lock.open("core"),true);
  assert.equal(lock.open("lists"),false);
  assert.equal(lock.beginWrite("lists"),false);
  assert.equal(lock.beginWrite("core"),true);
  assert.equal(lock.beginWrite("core"),false);
  assert.equal(lock.close("core"),false);
  lock.writeFailed();
  assert.equal(lock.snapshot().editor,"core");
  assert.equal(lock.beginWrite("core"),true);
  lock.acknowledged();
  assert.equal(lock.snapshot().phase,"refresh-required");
  assert.equal(lock.close("core"),true);
  assert.equal(lock.open("lists"),false);
  assert.equal(lock.beginRefresh(),true);
  assert.equal(lock.beginRefresh(),false);
  assert.equal(lock.open("core"),false);
  lock.refreshFinished(false);
  assert.equal(lock.snapshot().phase,"refresh-required");
  assert.equal(lock.beginRefresh(),true);
  lock.refreshFinished(true);
  assert.equal(lock.open("lists"),true);
  assert.equal(lock.close("core"),false);
  assert.equal(lock.close("lists"),true);
  assert.equal(lock.open("core"),true);
});

test("acknowledged write may accept fresh snapshot before child closes, but not open sibling early",()=>{
  const lock=createTariffDraftCoordinator();
  assert.equal(lock.open("lists"),true);
  assert.equal(lock.beginWrite("lists"),true);
  lock.acknowledged();
  lock.refreshFinished(true);
  assert.equal(lock.open("core"),false);
  assert.equal(lock.close("lists"),true);
  assert.equal(lock.open("core"),true);
});

test("refresh requires current exact tariff, recognized state and confirmed linked hall",()=>{
  const scope={tariffKey:"org/venue/tariff-a",role:"venue" as const};
  const current={...scope,state:readTariffPackage({version:1,venue:{hall_id:"hall-a"}},"venue"),confirmedHalls:[{id:"hall-a",name:"Зал"}]};
  assert.equal(confirmedTariffSnapshot(current,scope),true);
  assert.equal(confirmedTariffSnapshot({...current,tariffKey:"other"},scope),false);
  assert.equal(confirmedTariffSnapshot({...current,role:"artist"},scope),false);
  assert.equal(confirmedTariffSnapshot({...current,state:{kind:"unknown"}},scope),false);
  assert.equal(confirmedTariffSnapshot({...current,state:{kind:"invalid"}},scope),false);
  assert.equal(confirmedTariffSnapshot({...current,confirmedHalls:undefined},scope),false);
  assert.equal(confirmedTariffSnapshot({...current,confirmedHalls:[]},scope),false);
  assert.equal(confirmedTariffSnapshot({...current,state:{kind:"absent"},confirmedHalls:undefined},scope),true);
  assert.equal(sameTariffSnapshot(current,{...current}),true);
  assert.equal(sameTariffSnapshot(current,{...current,state:{kind:"absent"}}),false);
  assert.equal(sameTariffSnapshot(current,{...current,confirmedHalls:[]}),false);
});
