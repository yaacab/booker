import { expect,test } from "@playwright/test";
import fs from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { API_BASE } from "./helpers";

// Existing isolated synthetic accounts only. No account data is returned by
// this proof, and no demo gateway or authentication bypass is used.
const fixtures=[
 {key:"customer",email:"customer@booker.test",kind:"customer",route:"/cabinet/customer"},
 {key:"performer",email:"artist@booker.test",kind:"artist",route:"/cabinet/performer"},
 {key:"venue",email:"venue@booker.test",kind:"venue",route:"/cabinet/venue"},
] as const;
// Read the existing local fixture secret at runtime; do not duplicate it in
// this test or pass it via command line/environment/URL.
const fixturePassword=fs.readFileSync(path.resolve(__dirname,"../../api/booker_api/seed.py"),"utf8")
  .match(/^DEMO_PASSWORD = "([^"]+)"$/m)?.[1];

test("normal local login once per role, separate private saved contexts and reuse",async({browser,baseURL})=>{
 test.setTimeout(120000);
 if(!fixturePassword)throw new Error("Missing existing synthetic seed password");
 expect(process.env.BOOKER_RUNTIME_ENV).toBe("test");
 expect(new URL(API_BASE).hostname).toBe("127.0.0.1");
 expect(new URL(baseURL!).hostname).toBe("127.0.0.1");
 const directory=process.env.BOOKER_ROLE_SESSION_PROOF_DIR!;
 const stateDir=path.join(directory,"states");
 fs.mkdirSync(stateDir,{mode:0o700});
 expect(fs.statSync(stateDir).mode&0o777).toBe(0o700);
 const contexts: Awaited<ReturnType<typeof browser.newContext>>[]=[];
 const fingerprints=new Set<string>();
 const seen=new Set<string>();
 let ordinaryLogins=0,unexpectedWrites=0,legacyCalls=0;

 async function isolatedContext(storageState?:string){
   const context=await browser.newContext({baseURL,storageState,viewport:{width:390,height:844},serviceWorkers:"block",
     proxy:{server:"http://127.0.0.1:9",bypass:"127.0.0.1"}});
   contexts.push(context);
   await context.route(url=>url.protocol==="http:"||url.protocol==="https:",async route=>{
     const u=new URL(route.request().url()),method=route.request().method();
     if(u.origin===new URL(baseURL!).origin){
       if(u.pathname.startsWith("/development-api/")||u.pathname==="/dev/session"){legacyCalls++;return route.abort();}
       return route.continue();
     }
     if(u.origin!==new URL(API_BASE).origin)return route.abort();
     if(method==="POST"&&u.pathname==="/auth/login"){ordinaryLogins++;return route.continue();}
     if(method==="POST"&&u.pathname==="/analytics/events")return route.fulfill({status:204,headers:{"access-control-allow-origin":new URL(baseURL!).origin}});
     if(!["GET","OPTIONS"].includes(method)){unexpectedWrites++;return route.abort();}
     return route.continue();
   });
   return context;
 }
 try{
   for(const fixture of fixtures){
     const context=await isolatedContext();
     const page=await context.newPage();
     await page.goto("/login");
     await page.getByLabel("Email",{exact:true}).fill(fixture.email);
     await page.getByLabel("Пароль",{exact:true}).fill(fixturePassword);
     await page.getByRole("button",{name:"Войти",exact:true}).click();
     await expect(page).toHaveURL(new RegExp(fixture.route+"$"));
     await expect(page.getByRole("button",{name:"Выйти",exact:true})).toBeVisible();
     const identity=await page.evaluate(async({api,kind})=>{
       const token=localStorage.getItem("booker.token"),org=localStorage.getItem("booker.org");
       if(!token||!org||sessionStorage.getItem("booker.demo.token"))return false;
       const res=await fetch(api+"/me",{headers:{Authorization:`Bearer ${token}`},cache:"no-store"});
       if(!res.ok)return false;
       const me=await res.json();
       return Array.isArray(me.organizations)&&me.organizations.some((o:{id:string;kind:string;role:string})=>o.id===org&&o.kind===kind&&o.role==="owner");
     },{api:API_BASE,kind:fixture.kind});
     expect(identity).toBe(true);
     // State remains within mode0700 scratch, file 0600; no console, artifact or
     // assertion contains token/password/state values.
     const state=await context.storageState();
     const local=state.origins.find(o=>o.origin===new URL(baseURL!).origin)?.localStorage;
     const token=local?.find(x=>x.name==="booker.token")?.value;
     expect(Boolean(token)).toBe(true);
     if(!token)throw new Error("Missing session");
     fingerprints.add(createHash("sha256").update(token).digest("hex"));
     const file=path.join(stateDir,fixture.key+".json");
     fs.writeFileSync(file,JSON.stringify(state),{flag:"wx",mode:0o600});
     expect(fs.statSync(file).mode&0o777).toBe(0o600);
     await context.close();
     const prior=ordinaryLogins;
     const resumed=await isolatedContext(file);
     // Stale storage from the retired gateway cannot select API, org or admin.
     await resumed.addInitScript(()=>{
       sessionStorage.setItem("booker.demo.token","stale-demo-marker");
       sessionStorage.setItem("booker.demo.org","stale-org-marker");
       sessionStorage.setItem("booker.demo.admin","1");
     });
     const page2=await resumed.newPage();
     const appMe=page2.waitForRequest(r=>r.url()===API_BASE+"/me");
     await page2.goto(fixture.route);
     const actualAppHeaders=await (await appMe).allHeaders();
     const usesOrdinary=await page2.evaluate(({authorization,org})=>authorization===`Bearer ${localStorage.getItem("booker.token")}`&&org===localStorage.getItem("booker.org"),{authorization:actualAppHeaders.authorization,org:actualAppHeaders["x-booker-org"]});
     expect(usesOrdinary).toBe(true);
     await expect(page2.locator('a[href="/admin"]')).toHaveCount(0);
     await expect(page2.locator('.demo-session-banner')).toHaveCount(0);
     await expect(page2).toHaveURL(new RegExp(fixture.route+"$"));
     await expect(page2.getByRole("button",{name:"Выйти",exact:true})).toBeVisible();
     // Same server-backed account after restart, not merely a visible cached button.
     const restored=await page2.evaluate(async({api,kind})=>{
       const token=localStorage.getItem("booker.token"),org=localStorage.getItem("booker.org");
       if(!token||!org)return false;
       const res=await fetch(api+"/me",{headers:{Authorization:`Bearer ${token}`},cache:"no-store"});
       if(!res.ok)return false;
       const data=await res.json();
       return Array.isArray(data.organizations)&&data.organizations.some((o:{id:string;kind:string})=>o.id===org&&o.kind===kind);
     },{api:API_BASE,kind:fixture.kind});
     expect(restored).toBe(true);
     expect(ordinaryLogins).toBe(prior);
     seen.add(fixture.kind);
     await resumed.close();
     fs.unlinkSync(file);
   }
   expect(seen.size).toBe(3);
   expect(fingerprints.size).toBe(3);
   expect(ordinaryLogins).toBe(3);
   expect(unexpectedWrites).toBe(0);
   expect(legacyCalls).toBe(0);
 }finally{
   for(const context of contexts)await context.close().catch(()=>{});
   fs.rmSync(stateDir,{recursive:true,force:true});
 }
});


test("public catalogue uses ordinary fixture; staff login still requires MFA",async({page,request})=>{
 if(!fixturePassword)throw new Error("Missing synthetic fixture password");
 const adminWithoutFactor=await request.post(API_BASE+"/auth/login",{data:{email:"admin@booker.test",password:fixturePassword}});
 expect(adminWithoutFactor.status()).toBe(401);
 const denial=await adminWithoutFactor.json();
 expect(denial.detail).toBe("Нужен код второго фактора");
 expect(Boolean(denial.token)).toBe(false);
 const catalogue=await request.get(API_BASE+"/catalog/search-page?kind=artist&limit=24");
 expect(catalogue.ok()).toBe(true);
 const {items}=await catalogue.json();
 expect(items.length).toBeGreaterThan(0);
 await page.addInitScript(()=>{
   sessionStorage.setItem("booker.demo.token","stale-demo-marker");
   sessionStorage.setItem("booker.demo.org","stale-org-marker");
   sessionStorage.setItem("booker.demo.admin","1");
 });
 await page.goto("/search?kind=artist");
 const main=page.locator("main.catalog-reference");
 await expect(main.locator(".catalog-result")).toHaveCount(items.length);
 await expect(main.locator(".catalog-query-summary")).toContainText("Москва");
 await expect(page.locator('a[href="/admin"]')).toHaveCount(0);
 await expect(page.locator('a[href="/dev/cabinets"]')).toHaveCount(0);
});
