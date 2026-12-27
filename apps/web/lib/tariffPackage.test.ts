import test from "node:test";
import assert from "node:assert/strict";
import {readTariffPackage, tariffPackageCompleteness} from "./tariffPackage";

const row = {category:"sound", label:"Микшер", fulfilment:"included"} as const;
const artist = {version:1, tariff_unit:"set", duration_minutes:120,
  artist:{performers:2,sets:1,setup_minutes:40},
  items:[row], technical_rider_summary:[row], hospitality_rider_summary:[row]};
const venue = {version:1, tariff_unit:"day", duration_minutes:300,
  venue:{hall_id:"hall-a",guest_limit:80,rental_minutes:300,access_minutes:60},
  items:[row], technical_rider_summary:[row], hospitality_rider_summary:[row]};

test("missing, explicitly absent, saved empty and invalid are distinct",()=>{
  assert.deepEqual(readTariffPackage(undefined,"artist"),{kind:"unknown"});
  assert.deepEqual(readTariffPackage(null,"artist"),{kind:"absent"});
  assert.deepEqual(readTariffPackage({version:1},"artist"),{kind:"saved",value:{version:1}});
  for(const value of [{},false,[],{version:2},{version:"1"},{version:true}])
    assert.deepEqual(readTariffPackage(value,"artist"),{kind:"invalid"});
});

test("valid canonical artist and venue package values are preserved",()=>{
  assert.deepEqual(readTariffPackage(artist,"artist"),{kind:"saved",value:artist});
  assert.deepEqual(readTariffPackage(venue,"venue"),{kind:"saved",value:venue});
});

test("malformed values fail closed rather than become absence or a partial result",()=>{
  const item = (extra:unknown) => ({version:1,items:[extra]});
  for(const value of [
    {...artist,private_note:"not public"}, {...artist,venue:{}},
    {...artist,tariff_unit:"month"}, {...artist,duration_minutes:"120"},
    {...artist,duration_minutes:0}, {...artist,duration_minutes:2**31},
    {...artist,artist:{performers:true}}, {...artist,artist:{sets:1.5}},
    {...artist,artist:{extra:1}}, {version:1,venue:{hall_id:"hall-a"}},
    item({...row,label:"  "}), item({...row,label:"x".repeat(121)}),
    item({...row,quantity:false}), item({...row,extra_amount_rub:200}),
    item({...row,fulfilment:"paid_extra",extra_amount_rub:200}),
    item({...row,note:"x".repeat(501)}), item({...row,private_url:"x"}),
    {version:1,items:[row,{...row,label:"МИКШЕР"}]},
    {version:1,items:Array.from({length:31},(_,i)=>({...row,label:String(i)}))},
    {version:1,items:Array.from({length:30},(_,i)=>({...row,label:String(i),note:"я".repeat(500)}))},
  ]) assert.deepEqual(readTariffPackage(value,"artist"),{kind:"invalid"},JSON.stringify(value).slice(0,150));
  assert.deepEqual(readTariffPackage({version:1,venue:{hall_id:"x".repeat(37)}},"venue"),{kind:"invalid"});
  assert.deepEqual(readTariffPackage(artist,"venue"),{kind:"invalid"});
});

test("artist completeness counts only explicit saved fields and nonempty sections",()=>{
  assert.deepEqual(tariffPackageCompleteness(undefined,"artist"),null);
  assert.deepEqual(tariffPackageCompleteness({version:8},"artist"),null);
  assert.deepEqual(tariffPackageCompleteness(null,"artist"),{completed:0,total:8});
  assert.deepEqual(tariffPackageCompleteness({version:1},"artist"),{completed:0,total:8});
  assert.deepEqual(tariffPackageCompleteness({version:1,items:[],artist:{},duration_minutes:null},"artist"),{completed:0,total:8});
  assert.deepEqual(tariffPackageCompleteness({...artist,items:[]},"artist"),{completed:7,total:8});
  assert.deepEqual(tariffPackageCompleteness(artist,"artist"),{completed:8,total:8});
  assert.deepEqual(tariffPackageCompleteness({version:1,hours:2},"artist"),null);
});

test("venue hall contribution requires a current same-venue verified ID",()=>{
  assert.deepEqual(tariffPackageCompleteness(venue,"venue",new Set(["hall-a"])),{completed:9,total:9});
  assert.deepEqual(tariffPackageCompleteness(venue,"venue",new Set(["hall-b"])),{completed:8,total:9});
  assert.deepEqual(tariffPackageCompleteness(venue,"venue"),{completed:8,total:9});
  assert.deepEqual(tariffPackageCompleteness({...venue,venue:{guest_limit:80}},"venue",new Set(["hall-a"])),{completed:6,total:9});
});
