import {expect,test} from "@playwright/test";
import {API_BASE} from "./helpers";

test("sequential keyboard focus exposes missing-role search above the mobile bottom nav",async({page})=>{
  test.setTimeout(90_000);
  const date = new Date(Date.now() + 30 * 86400000).toISOString().slice(0,10);
  const eventId="focus-event-fixture";
  const event={id:eventId,title:"Синтетическое событие",status:"Draft",city:"Москва",event_date:`${date}T17:00:00+03:00`,guest_count:80,organization_id:"org-fixture",
    requirements:[{id:"rq-dj",category_code:"dj",role_label:"DJ",required:true,qty:1},{id:"rq-host",category_code:"host",role_label:"Ведущий",required:true,qty:1}],
    requests:[{id:"req1",status:"RequestSent",resource_name:"Синтетический DJ",resource_type:"artist",requirement_id:"rq-dj",booking_id:null,booking_status:null}],
    readiness:{state:"incomplete",required_total:2,ready_total:0,missing_total:2,positions:[{requirement_id:"rq-dj",required:1,ready:0,missing:1},{requirement_id:"rq-host",required:1,ready:0,missing:1}],payment_blockers:[]}};
  let failRead=true, writes=0;
  await page.route("https://**",route=>route.abort());
  await page.route(`${API_BASE}/**`, async route=>{
    const pathname=new URL(route.request().url()).pathname,method=route.request().method();
    const headers={"access-control-allow-origin":"*","access-control-allow-headers":"content-type,authorization,x-booker-org","access-control-allow-methods":"GET,POST,OPTIONS"};
    if(method==="OPTIONS")return route.fulfill({status:204,headers});
    const reply=(json:unknown,status=200)=>route.fulfill({status,headers,json});
    if(pathname.startsWith("/events")&&method!=="GET"){writes++;return reply({detail:"Unexpected mutation"},500);}
    if(pathname==="/me")return reply({email:"fixture@booker.test",organizations:[{id:"org-fixture",kind:"customer",role:"owner",name:"Fixture"}],active_organization_id:"org-fixture"});
    if(pathname===`/events/${eventId}`)return failRead?reply({detail:"Synthetic read failure"},503):reply(event);
    if(pathname===`/events/${eventId}/day-status`)return reply({bookings:[],summary:{confirmed:0,in_progress:0,completed:0,total:0}});
    return reply({items:[]});
  });
  await page.addInitScript(()=>{
    localStorage.setItem("booker.token","synthetic-customer");
    localStorage.setItem("booker.org","org-fixture");
  });
  // 720×450 is a CSS-width equivalent of 1440×900 at 200%, not real browser zoom.
  for(const viewport of [{width:720,height:450},{width:320,height:568},{width:390,height:844}]){
    await page.setViewportSize(viewport);
    await page.emulateMedia({reducedMotion:"reduce"});
    failRead=true;
    await page.goto(`/events/${eventId}`);
    const retry=page.getByRole("button",{name:"Повторить загрузку события"});
    await expect(retry).toBeVisible({timeout:15000});
    failRead=false;
    await retry.click();
    await expect(page.getByRole("heading",{name:event.title})).toBeVisible({timeout:15000});
    const link=page.locator(".event-team-section .event-role-card").filter({hasText:"Ведущий"}).getByRole("link",{name:"Найти на эту дату"});
    const destination = new URL(await link.getAttribute("href") || "", "http://127.0.0.1").searchParams;
    expect(destination.get("event")).toBe(eventId);
    expect(destination.get("requirement")).toBe("rq-host");
    expect(destination.get("category")).toBe("host");
    expect(destination.get("date")).toBe(date);
    for(let n=0;n<30 && !(await link.evaluate(e=>e===document.activeElement));n++)await page.keyboard.press("Tab");
    await expect(link).toBeFocused();
    const visible=await link.evaluate(e=>{
      const r=e.getBoundingClientRect(),nav=document.querySelector(".bottom-nav")!.getBoundingClientRect(),style=getComputedStyle(e);
      const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
      return {top:r.top,bottom:r.bottom,height:r.height,navTop:nav.top,scrollWidth:document.documentElement.scrollWidth,hit:hit===e||e.contains(hit),
        focusVisible:e.matches(":focus-visible"),outline:style.outline,obscuredBy:hit?.closest("nav")?.className||null};
    });
    console.log(JSON.stringify({viewport,...visible}));
    await page.screenshot({path:test.info().outputPath(`event-focus-${viewport.width}.png`)});
    expect(visible.scrollWidth).toBe(viewport.width);
    expect(visible.focusVisible).toBeTruthy();
    expect(visible.outline).not.toContain("none");
    expect(visible.hit).toBeTruthy();
    expect(visible.bottom+2).toBeLessThanOrEqual(visible.navTop);
  }
  expect(writes).toBe(0);
});
