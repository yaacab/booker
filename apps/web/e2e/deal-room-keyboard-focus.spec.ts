import {expect,test,type Page} from "@playwright/test";
const eventId="control-room-hierarchy-fixture",booking="10101010-1010-4010-8010-101010101010";
const expires=new Date(Date.now()+3600000).toISOString();
const longBody="Технический текст\n"+"документ".repeat(250);
const room={booking_id:booking,offer_id:"offer",event_id:eventId,role:"customer",workspace_kind:"customer",event_title:"Демо · Вечер музыки",status:"AwaitingContract",next_step:"Технически подтвердить черновик условий",
 participants:[{role:"customer",name:"Демо Заказчик",duty:"оплата и условия"},{role:"supplier",name:"Демо Исполнитель",duty:"дата и услуга"}],hold:{status:"active",expires_at:expires},quote:{quote_id:"quote-current",honorarium_rub:80000,commission_rub:12000,total_rub:92000,customer_ack:true,supplier_ack:true},active_offer_version_id:"v2",accepted_offer_version_id:"v2",renegotiation_pending:false,
 offer_versions:[{id:"v1",quote_id:"quote-previous",honorarium_rub:50000,total_rub:57500,customer_ack:true,supplier_ack:true,is_active:false,is_accepted:false},{id:"v2",quote_id:"quote-current",honorarium_rub:80000,total_rub:92000,customer_ack:true,supplier_ack:true,is_active:true,is_accepted:true}],
 contract:{id:"contract",customer_signed:false,supplier_signed:false,body:longBody},payment:null,messages:[{id:"system",kind:"system",body:"Дата удерживается"},{id:"party",kind:"chat",body:"Уточним условия"},{id:"operator",kind:"operator",body:"Оператор на связи"}]};
async function focused(page:Page){
 return page.evaluate(()=>{
  const el=document.activeElement as HTMLElement|null;if(!el||el===document.body)return null;
  if(!el.closest(".deal-reference-page"))return null;
  const r=el.getBoundingClientRect(),s=getComputedStyle(el);
  let l=Math.max(0,r.left),rr=Math.min(innerWidth,r.right),t=Math.max(0,r.top),b=Math.min(innerHeight,r.bottom);
  for(let p=el.parentElement;p;p=p.parentElement){
   const ps=getComputedStyle(p),q=p.getBoundingClientRect();
   if(/^(auto|scroll|hidden|clip)$/.test(ps.overflowX)){l=Math.max(l,q.left);rr=Math.min(rr,q.right);}
   if(/^(auto|scroll|hidden|clip)$/.test(ps.overflowY)){t=Math.max(t,q.top);b=Math.min(b,q.bottom);}
  }
  const w=Math.max(0,rr-l),h=Math.max(0,b-t);
  let hits=0,total=0;const blockers=new Set<string>();
  if(w>0&&h>0)for(let x=0;x<5;x++)for(let y=0;y<5;y++){
   const hit=document.elementFromPoint(l+(x+.5)*w/5,t+(y+.5)*h/5);total++;
   if(hit&&(hit===el||el.contains(hit)))hits++;
   else if(hit)blockers.add(hit.closest(".bottom-nav,.sticky-cta,header.top")?.className?.toString()||hit.tagName+"."+hit.className?.toString());
  }
  const nav=document.querySelector(".bottom-nav"),sticky=document.querySelector(".sticky-cta");
  const top=(e:Element|null)=>e&&getComputedStyle(e).display!=="none"?e.getBoundingClientRect().top:null;
  return {tag:el.tagName,text:(el.innerText||el.getAttribute("aria-label")||el.getAttribute("placeholder")||el.tagName).trim().slice(0,80),href:el.getAttribute("href"),role:el.getAttribute("role"),rect:{x:r.x,y:r.y,w:r.width,h:r.height,bottom:r.bottom},clip:{w,h},hits,total,blockers:[...blockers],focusVisible:el.matches(":focus-visible"),outline:s.outlineStyle,outlineWidth:s.outlineWidth,navTop:top(nav),stickyTop:top(sticky)};
 });
}
async function layout(page:Page){
 return page.evaluate(()=>{
  const nav=document.querySelector(".bottom-nav"),sticky=document.querySelector(".sticky-cta"),header=document.querySelector("header.top")!,s=getComputedStyle(header);
  const g=(e:Element|null)=>e&&getComputedStyle(e).display!=="none"?{top:e.getBoundingClientRect().top,bottom:e.getBoundingClientRect().bottom,height:e.getBoundingClientRect().height}:null;
  return {viewport:innerWidth,height:innerHeight,body:document.body.scrollWidth,document:document.documentElement.scrollWidth,header:{position:s.position,color:s.backgroundColor,blur:s.backdropFilter,bottom:header.getBoundingClientRect().bottom},nav:g(nav),sticky:g(sticky)};
 });
}
for(const [width,height] of [[320,568],[390,844],[430,932],[720,406],[720,450],[768,844],[1440,900]] as const){
 const label=width===720?`720x${height} CSS viewport (not browser zoom)`:`${width}x${height}`;
 test(`Deal Room sequential keyboard focus ${label}`,async({browser,baseURL},info)=>{
  test.setTimeout(90000);
  const context=await browser.newContext({baseURL,viewport:{width,height},reducedMotion:"reduce",serviceWorkers:"block",proxy:{server:"http://127.0.0.1:9",bypass:"127.0.0.1"}});
  let writes=0,telemetry=0;const errors:string[]=[];
  try{
   await context.addInitScript(()=>{localStorage.setItem("booker.token","synthetic-customer");localStorage.setItem("booker.org","org-fixture");});
   await context.route(u=>u.protocol==="http:"||u.protocol==="https:",async r=>{
    const u=new URL(r.request().url());if(u.origin===new URL(baseURL!).origin&&!u.pathname.startsWith("/api/"))return r.continue();if(!["127.0.0.1","localhost"].includes(u.hostname))return r.abort();
    const headers={"access-control-allow-origin":new URL(baseURL!).origin,"access-control-allow-headers":"content-type,authorization,x-booker-org","access-control-allow-methods":"GET,OPTIONS,POST"};
    const reply=(json:unknown,status=200)=>r.fulfill({status,headers,json});
    if(r.request().method()==="OPTIONS")return r.fulfill({status:204,headers});
    if(r.request().method()!=="GET"){
      if(u.pathname==="/analytics/events"){telemetry++;return r.fulfill({status:204,headers});}
      writes++;return r.abort();
    }
    const path=u.pathname.replace(/^\/api\//,"/");
    if(path==="/me")return reply({email:"fixture@booker.test",organizations:[{id:"org-fixture",kind:"customer",role:"owner",name:"Fixture"}],active_organization_id:"org-fixture"});
    if(path===`/deal-room/${booking}`)return reply(room);
    return reply({items:[]});
   });
   const page=await context.newPage();page.on("pageerror",e=>errors.push(e.message));
   const visited = new Set<string>();
   async function auditTabs(name:string,limit=45,backward=false){
    const rows=[];
    for(let i=0;i<limit;i++){
     await page.keyboard.press(backward?"Shift+Tab":"Tab");
     let f=await focused(page);
     if(!f){if(rows.length)break;continue;}
     if(f.tag==="OL"){
       // At compact height the focused stage list can already be inside the
       // viewport but partially behind sticky actions. Wait for focus scroll.
       await expect.poll(async()=>{
         const current=await focused(page);
         if(current)f=current;
         return !!current&&current.tag==="OL"&&current.hits>0&&!current.blockers.some(x=>x.includes("sticky-cta")||x.includes("bottom-nav")||x==="top");
       },{timeout:1500}).toBe(true);
       if(width===720&&height===406){
         expect(f.total).toBe(25);
         expect(f.hits).toBe(25);
         expect(f.stickyTop).not.toBeNull();
         expect(f.rect.bottom).toBeLessThanOrEqual(f.stickyTop!+1);
       }
     }
     rows.push({i,...f});
     visited.add(f.text);
     if(f.blockers.some(x=>x.includes("sticky-cta")||x.includes("bottom-nav")||x==="top")){
       await page.screenshot({path:info.outputPath(`${name}-focus-${i}.png`)});
     }
     // All focus samples must avoid the navigation and sticky-action overlays; unrelated development UI is not part of this check.
     expect.soft(f.blockers.filter(x=>x.includes("sticky-cta")||x.includes("bottom-nav")||x==="top"),`${label} ${name}: ${f.text} at y=${f.rect.y} hits=${f.hits}/${f.total}`).toEqual([]);
     expect.soft(f.hits,`${name}: ${f.text} hit samples`).toBeGreaterThan(0);
     expect.soft(f.focusVisible,`${name}: ${f.text} keyboard focus`).toBe(true);
    }
    console.log(JSON.stringify({label,route:name,stage:"tab",rows}));
    expect(rows.length).toBeGreaterThan(0);
   }
   await page.goto(`/deals/${booking}`);
   await expect(page.getByRole("heading",{name:room.event_title})).toBeVisible();
   const tabs=page.getByRole("tablist",{name:"Разделы сделки"});
   await page.screenshot({path:info.outputPath("deal-summary.png")});
   console.log(JSON.stringify({label,route:"deal-summary",stage:"layout",...await layout(page)}));
   await auditTabs("deal-summary");
   await auditTabs("deal-summary-reverse",45,true);
   // Switch only UI tabs with documented arrow keys. Never activate a transaction action.
   for(const [previous,next] of [["Сводка","Чат"],["Чат","Условия"],["Условия","Документы"]]){
    await tabs.getByRole("tab",{name:previous,exact:true}).focus();
    await page.keyboard.press("ArrowRight");
    await expect(tabs.getByRole("tab",{name:next,exact:true})).toBeFocused();
    await expect(tabs.getByRole("tab",{name:next,exact:true})).toHaveAttribute("aria-selected","true");
    const selectedFocus=await focused(page);expect.soft(selectedFocus?.blockers.filter(x=>x.includes("sticky-cta")||x.includes("bottom-nav")||x==="top")).toEqual([]);expect.soft(selectedFocus?.hits??0).toBeGreaterThan(0);
    const panel=page.getByRole("tabpanel",{name:next});
    await expect(panel).toBeVisible();
    if(next==="Документы"){
      const pre=panel.locator("pre");await expect(pre).toHaveText(longBody,{useInnerText:true});
      const dims=await pre.evaluate(e=>({client:e.clientWidth,scroll:e.scrollWidth,document:document.documentElement.scrollWidth,viewport:innerWidth}));
      console.log(JSON.stringify({label,route:"deal-documents",stage:"pre",dims}));
      expect(dims.client).toBeLessThan(dims.viewport);expect(dims.document).toBe(dims.viewport);
    }
    console.log(JSON.stringify({label,route:"deal-"+next,stage:"layout",...await layout(page)}));
    await page.screenshot({path:info.outputPath(`deal-${next}.png`)});
    await auditTabs("deal-"+next,30);
    if(next==="Чат")await auditTabs("deal-chat-reverse",30,true);
   }
   expect([...visited].some(x=>x.includes("К событию"))).toBe(true);
   expect([...visited].some(x=>x.includes("Связаться с оператором"))).toBe(true);
   expect([...visited].some(x=>x.includes("Подписать договор"))).toBe(true);
   const dims=await layout(page);expect(dims.document).toBe(width);expect(dims.body).toBe(width);
   console.log(JSON.stringify({label,writes,telemetry,errors}));
   expect(writes).toBe(0);expect(errors).toEqual([]);
  }finally{await context.close();}
 });
}
