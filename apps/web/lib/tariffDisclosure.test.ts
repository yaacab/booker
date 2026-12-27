import test from "node:test";
import assert from "node:assert/strict";
import {readTariffDisclosure, consentRequest, disclosureSnapshotSignature, sameDisclosureScope} from "./tariffDisclosure";

const scope={tariffKey:"org/artist/profile/tariff",role:"artist" as const,profileId:"profile",tariffId:"tariff"};
const digest="a".repeat(64), revision="00000000-0000-4000-8000-000000000001";
const ready={enabled:false,preview:{id:"tariff",title:"Сет",honorarium_rub:30000,public_package:{version:1,artist:{sets:2}}},preview_digest:digest,revision:null};
test("exact valid initial private preview supports explicit null legacy revision",()=>{
  const state=readTariffDisclosure(ready,scope);
  assert.equal(state.kind,"ready");
  assert.deepEqual(consentRequest(state,true),{enabled:true,expected_preview_digest:digest,expected_revision:null});
  assert.equal(consentRequest(state,false),null);
  const enabled=readTariffDisclosure({...ready,enabled:true,revision},scope);
  assert.equal(enabled.kind,"ready");
  assert.deepEqual(consentRequest(enabled,false),{enabled:false});
  assert.equal(consentRequest(enabled,true),null);
});
test("missing, malformed, foreign and unusable previews fail closed",()=>{
  for(const value of [
    undefined,{},null,{...ready,extra:"private"}, {...ready,enabled:"false"},
    {...ready,revision:undefined},{...ready,revision:"not-uuid"},{...ready,revision:"00000000-0000-1000-8000-000000000001"},
    {...ready,preview_digest:"A".repeat(64)},{...ready,preview_digest:null},
    {...ready,enabled:true,revision:null},
    {...ready,preview:{...ready.preview,id:"foreign"}},
    {...ready,preview:{...ready.preview,hours:2}},
    {...ready,preview:{...ready.preview,honorarium_rub:0}},
    {...ready,preview:{...ready.preview,public_package:{version:2}}},
    {...ready,preview:{...ready.preview,public_package:{version:1}}},
    {...ready,preview:{...ready.preview,public_package:{version:1,artist:{}}}},
    {...ready,preview:{...ready.preview,public_package:{version:1,venue:{guest_limit:5}}}},
  ]){
    const actual=readTariffDisclosure(value,scope);
    assert.equal(consentRequest(actual,true),null,JSON.stringify(value));
    assert.equal(consentRequest(actual,false),null,JSON.stringify(value));
  }
  assert.deepEqual(readTariffDisclosure({enabled:false,preview:null,preview_digest:null,revision:null},scope),{kind:"unavailable"});
  assert.deepEqual(readTariffDisclosure({enabled:false,preview:null,preview_digest:null,revision},scope),{kind:"unavailable"});
  assert.equal(readTariffDisclosure({enabled:true,preview:null,preview_digest:null,revision},scope).kind,"invalid");
});
test("venue linked hall preview must correspond to confirmed same-scope hall",()=>{
  const venueScope={...scope,role:"venue" as const,tariffKey:"org/venue/profile/tariff"};
  const value={...ready,preview:{...ready.preview,public_package:{version:1,venue:{hall_id:"hall-a",guest_limit:80}}}};
  assert.equal(readTariffDisclosure(value,venueScope).kind,"invalid");
  assert.equal(readTariffDisclosure(value,venueScope,[{id:"hall-b",name:"Зал"}]).kind,"invalid");
  assert.equal(readTariffDisclosure(value,venueScope,[{id:"hall-a",name:"Зал"}]).kind,"ready");
  assert.equal(sameDisclosureScope(scope,venueScope),false);
  assert.equal(sameDisclosureScope(scope,{...scope,tariffId:"foreign"}),false);
  assert.notEqual(disclosureSnapshotSignature({scope,value:ready}),disclosureSnapshotSignature({scope,value:{...ready,revision}}));
});
