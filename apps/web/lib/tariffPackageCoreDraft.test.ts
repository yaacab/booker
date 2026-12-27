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

import { createTariffCoreDraft, buildTariffCorePackage } from "./tariffPackageCoreDraft";

test("core draft starts empty and unchanged absence is not a package write", () => {
  const state = readTariffPackage(null,"artist");
  const draft = createTariffCoreDraft(state,"artist");
  assert.deepEqual(draft,{tariffUnit:"",durationMinutes:"",performers:"",sets:"",setupMinutes:"",hallId:"",guestLimit:"",rentalMinutes:"",accessMinutes:""});
  assert.deepEqual(buildTariffCorePackage(state,"artist",draft!),{kind:"unchanged"});
  assert.deepEqual(buildTariffCorePackage(state,"artist",{...draft!, sets:"2"}),{kind:"ready",value:{version:1,artist:{sets:2}}});
});

test("core draft only changes explicit fields and preserves existing list and rider content", () => {
  const state = readTariffPackage(artist,"artist");
  const draft = createTariffCoreDraft(state,"artist")!;
  assert.deepEqual(buildTariffCorePackage(state,"artist",draft),{kind:"unchanged"});
  const updated = buildTariffCorePackage(state,"artist",{...draft,durationMinutes:"180",setupMinutes:""});
  assert.deepEqual(updated,{kind:"ready",value:{...artist,duration_minutes:180,artist:{performers:2,sets:1}}});
  assert.deepEqual(artist.artist,{performers:2,sets:1,setup_minutes:40});
  for (const value of ["0","-2","1.5","1e3","2147483648","NaN"," "])
    assert.equal(buildTariffCorePackage(state,"artist",{...draft,sets:value}).kind,"error");
  assert.equal(buildTariffCorePackage(state,"artist",{...draft,tariffUnit:"month"}).kind,"error");
  assert.equal(buildTariffCorePackage(state,"artist",{...draft,hallId:"hall-a"}).kind,"error");
});

test("unknown malformed and unresolved hall reads cannot form a write, no hall is inferred", () => {
  const empty = createTariffCoreDraft(readTariffPackage(null,"venue"),"venue")!;
  for(const value of [undefined,{version:2}]) {
    const state=readTariffPackage(value,"venue");
    assert.equal(createTariffCoreDraft(state,"venue",new Set(["hall-a"])),null);
    assert.equal(buildTariffCorePackage(state,"venue",empty,new Set(["hall-a"])).kind,"error");
  }
  const known=readTariffPackage(venue,"venue");
  for (const halls of [undefined,new Set(["hall-b"])]) {
    assert.equal(createTariffCoreDraft(known,"venue",halls),null);
    assert.equal(buildTariffCorePackage(known,"venue",empty,halls).kind,"error");
  }
  const absent=readTariffPackage(null,"venue");
  assert.equal(createTariffCoreDraft(absent,"venue",new Set(["hall-a"]))!.hallId,"");
  assert.equal(buildTariffCorePackage(absent,"venue",{...empty,hallId:"hall-a"}).kind,"error");
  assert.equal(buildTariffCorePackage(absent,"venue",{...empty,hallId:"foreign"},new Set(["hall-a"])).kind,"error");
  assert.deepEqual(buildTariffCorePackage(absent,"venue",{...empty,hallId:"hall-a"},new Set(["hall-a"])),{kind:"ready",value:{version:1,venue:{hall_id:"hall-a"}}});
  const draft=createTariffCoreDraft(known,"venue",new Set(["hall-a"]))!;
  assert.deepEqual(buildTariffCorePackage(known,"venue",{...draft,hallId:""},new Set(["hall-a"])),{kind:"ready",value:{...venue,venue:{guest_limit:80,rental_minutes:300,access_minutes:60}}});
});
