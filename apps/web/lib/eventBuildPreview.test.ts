import test from "node:test";
import assert from "node:assert/strict";
import { makePreviewInput, readPreviewResponse, readPublicBuildItem, canPreview } from "./eventBuildPreview";

const form = {city:"Москва",startDate:"2027-01-03",startTime:"17:00",endDate:"2027-01-04",endTime:"01:00",guests:"80",budget:"200000",roles:[{slot:"role-1",category:"dj",required:true}],requiresAssembly:false,requiresEquipment:true};
const now=Date.parse("2026-12-28T00:00:00Z");
const input=()=>makePreviewInput(form,now)!;
const item={slot:"role-1",resource_type:"artist",resource_id:"a",hall_id:null,from_rub:100};
const variant={tier:"economy",compatibility:"unknown",known_floor_rub:100,unknown_cost_count:0,items:[item]};
const response={status:"incomplete",note:"Предварительный подбор.",variants:[variant]};

test("explicit MSK interval, role and numbers only; no inferred end",()=>{
 assert.equal(input().starts_at,"2027-01-03T17:00:00+03:00");
 assert.equal(input().ends_at,"2027-01-04T01:00:00+03:00");
 for(const bad of [{endDate:""},{endTime:""},{endDate:"2027-01-03"},{endDate:"2027-01-05"},{endDate:"2028-01-05"},{budget:"0"},{guests:"2.5"},{startDate:"2027-02-31"},{roles:[{...form.roles[0],required:false}]},{roles:[{...form.roles[0],category:"unsupported"}]}])
   assert.equal(makePreviewInput({...form,...bad},now),null);
});

test("strict variant checks, missing/extra role, exact pin hall, no fake total or tiers",()=>{
 assert.deepEqual(readPreviewResponse(response,input()),response);
 for(const bad of [
   {...variant,tier:"fake"},{...variant,compatibility:"conflict"},{...variant,known_floor_rub:0},
   {...variant,known_floor_rub:101},{...variant,unknown_cost_count:1},{...variant,items:[{...item,slot:"wrong"}]},
   {...variant,items:[{...item,hall_id:"not-an-artist-hall"}]},
   {...variant,items:[{...item,from_rub:200001}],known_floor_rub:200001},
   {...variant,items:[{...item,resource_id:"/bad"}]}, {...variant,items:[item,item]},
 ]) assert.equal(readPreviewResponse({...response,variants:[bad]},input()),null);
 assert.equal(readPreviewResponse({...response,variants:[variant,variant]},input()),null);
 assert.equal(readPreviewResponse({...response,status:"insufficient_data"},input()),null);
 assert.equal(readPreviewResponse({...response,status:"preview",variants:[]},input()),null);
 assert.deepEqual(readPreviewResponse({...response,status:"insufficient_data",variants:[]},input())?.variants,[]);
 const withOptional=makePreviewInput({...form,roles:[form.roles[0],{slot:"optional-role",category:"photo",required:false}]},now)!;
 const improved={...variant,tier:"optimal",compatibility:"match",items:[{...item,resource_id:"better"}]};
 const premium={...improved,tier:"premium",known_floor_rub:200,items:[improved.items[0],{...item,slot:"optional-role",resource_id:"photo"}]};
 assert.equal(readPreviewResponse({...response,variants:[variant,improved,premium]},withOptional)?.variants.length,3);
 assert.equal(readPreviewResponse({...response,variants:[variant,premium,improved]},withOptional),null);
 const pinned=makePreviewInput({...form,roles:[{...form.roles[0],pin:{resource_id:"different"}}]},now)!;
 assert.equal(readPreviewResponse(response,pinned),null);
});
test("public names resolved exactly and changed artist floor or hall fail closed",()=>{
 const profile={id:"a",name:"DJ Nova",city:"Москва",category:"dj",tariffs:[{honorarium_rub:100}]};
 assert.deepEqual(readPublicBuildItem(item as any,input(),profile),{name:"DJ Nova",hallName:null});
 assert.equal(readPublicBuildItem(item as any,input(),{...profile,tariffs:[{honorarium_rub:120}]}),null);
 assert.deepEqual(readPublicBuildItem(item as any,input(),{...profile,tariffs:[{honorarium_rub:20},{honorarium_rub:100}]}),{name:"DJ Nova",hallName:null});
 assert.deepEqual(readPublicBuildItem({...item,from_rub:null} as any,input(),profile),{name:"DJ Nova",hallName:null});
 assert.equal(readPublicBuildItem(item as any,input(),{...profile,id:"foreign"}),null);
 const venueInput=makePreviewInput({...form,roles:[{slot:"v",category:"venue",required:true}]},now)!;
 const venue={slot:"v",resource_type:"venue",resource_id:"v1",hall_id:"h1",from_rub:null} as const;
 const venueProfile={id:"v1",city:"Москва",name:"Площадка",halls:[{id:"h1",name:"Один"},{id:"h2",name:"Один"}]};
 assert.deepEqual(readPublicBuildItem(venue,venueInput,venueProfile),{name:"Площадка",hallName:"Один"});
 assert.equal(readPublicBuildItem(venue,venueInput,{...venueProfile,halls:[{id:"h2",name:"Один"}]}),null);
});
test("customer role and active scope must agree, no viewer or unscoped fallback",()=>{
 const me={active_organization_id:"org1",organizations:[{id:"org1",kind:"customer",role:"owner"}]};
 assert.equal(canPreview(me,"org1"),true);
 assert.equal(canPreview(me,"org2"),false);
 assert.equal(canPreview({...me,organizations:[{id:"org1",kind:"customer",role:"viewer"}]},"org1"),false);
 assert.equal(canPreview({...me,organizations:[{id:"org1",kind:"artist",role:"owner"}]},"org1"),false);
});
