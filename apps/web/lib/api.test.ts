import test from "node:test";
import assert from "node:assert/strict";
import { apiErrorMessage, clientEventFetchInit } from "./api";

test("clientEventFetchInit uses keepalive for navigation-safe analytics", () => {
  const init = clientEventFetchInit('{"name":"search.performed"}', {
    "Content-Type": "application/json",
  });
  assert.equal(init.method, "POST");
  assert.equal(init.keepalive, true);
});

test("API errors preserve actionable conflicts without exposing HTML or server exceptions", () => {
  assert.equal(apiErrorMessage(409, "Дата уже занята"), "Дата уже занята");
  assert.equal(apiErrorMessage(403, "Недостаточно прав"), "Недостаточно прав");
  assert.doesNotMatch(apiErrorMessage(404, "<!DOCTYPE html><h1>Proxy error</h1>"), /DOCTYPE|Proxy/);
  assert.doesNotMatch(apiErrorMessage(500, "Database exception: private@example.test"), /Database|private/);
  assert.doesNotMatch(apiErrorMessage(422, [{ msg: "Invalid", input: "private@example.test" }]), /private/);
  assert.ok(apiErrorMessage(200, undefined));
});

test("retired demo storage cannot override or modify ordinary auth", async () => {
 const {apiBase,getToken,getActiveOrg,setActiveOrg,setToken}=await import("./api");
 const memory=()=>{const m=new Map<string,string>();return {getItem:(k:string)=>m.get(k)||null,setItem:(k:string,v:string)=>m.set(k,v),removeItem:(k:string)=>m.delete(k)}};
 const local=memory(),session=memory();
 const original=Object.fromEntries(["window","localStorage","sessionStorage"].map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)]));
 try{Object.defineProperty(globalThis,"window",{configurable:true,value:{}});Object.defineProperty(globalThis,"localStorage",{configurable:true,value:local});Object.defineProperty(globalThis,"sessionStorage",{configurable:true,value:session});
 session.setItem("booker.demo.token","stale-demo");session.setItem("booker.demo.org","stale-org");session.setItem("booker.demo.admin","1");
 assert.equal(apiBase(),process.env.NEXT_PUBLIC_API_URL || "/api");assert.equal(getToken(),null);assert.equal(getActiveOrg(),null);
 setToken("ordinary");setActiveOrg("ordinary-org");
 assert.equal(getToken(),"ordinary");assert.equal(getActiveOrg(),"ordinary-org");
 assert.equal(local.getItem("booker.token"),"ordinary");assert.equal(local.getItem("booker.org"),"ordinary-org");
 assert.equal(session.getItem("booker.demo.token"),"stale-demo");assert.equal(session.getItem("booker.demo.org"),"stale-org");
 setToken(null);assert.equal(getToken(),null);assert.equal(getActiveOrg(),null);
 assert.equal(session.getItem("booker.demo.token"),"stale-demo");
 }finally{for(const key of Object.keys(original)){if(original[key])Object.defineProperty(globalThis,key,original[key]!);else Reflect.deleteProperty(globalThis,key)}}
});

// Import real tombstones and spy on fetch: stale flags in any runtime must
// not establish a session or forward any verb (and no secret is configured).
test("legacy route tombstones never forward under any runtime or old flags", async () => {
 const sessionRoute=await import("../app/dev/session/route");
 const proxy=await import("../app/development-api/[...path]/route");
 const originalFetch=globalThis.fetch;
 const keys=["BOOKER_RUNTIME_ENV","BOOKER_DEMO_GATEWAY","NEXT_PUBLIC_DEMO_CABINETS"] as const;
 const previous=keys.map(key=>process.env[key]);
 let calls=0;
 try {
  globalThis.fetch=async()=>{calls++;throw new Error("Unexpected forwarding");};
  for(const runtime of [undefined,"local","test","staging","production","unknown"]){
   if(runtime===undefined)delete process.env.BOOKER_RUNTIME_ENV;else process.env.BOOKER_RUNTIME_ENV=runtime;
   for(const flag of [undefined,"0","1"]){
    for(const key of keys.slice(1)){if(flag===undefined)delete process.env[key];else process.env[key]=flag;}
    for(const handle of [sessionRoute.POST,proxy.GET,proxy.POST,proxy.PUT,proxy.PATCH,proxy.DELETE]){
      const response=await handle();assert.equal(response.status,404);assert.equal(await response.text(),"");
    }
   }
  }
  assert.equal(calls,0);
 } finally {
  globalThis.fetch=originalFetch;
  keys.forEach((key,i)=>{if(previous[i]===undefined)delete process.env[key];else process.env[key]=previous[i];});
 }
});
