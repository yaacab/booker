import {expect,test} from "@playwright/test";
import {API_BASE} from "./helpers";

test("artist private vitrina displays only actual completed-profile booking count",async({browser,baseURL},info)=>{
  test.setTimeout(60_000);
  expect(new URL(baseURL!).hostname).toBe("127.0.0.1");
  expect(new URL(API_BASE).hostname).toBe("127.0.0.1");
  const org={id:"private-fact-org",name:"Демо",kind:"artist",role:"owner"};
  const facts=[{completed_profile_booking_count:12},{completed_profile_booking_count:0},{},{completed_profile_booking_count:"0"},{completed_profile_booking_count:-1},{completed_profile_booking_count:1.5}];
  const artists=facts.map((_,i)=>({resource_type:"artist",resource_id:`profile-fact-${i}`,label:`Демо-артист ${i+1}`}));
  const context=await browser.newContext({baseURL,viewport:{width:320,height:568},serviceWorkers:"block",proxy:{server:"http://127.0.0.1:9",bypass:"127.0.0.1"}});
  let release!:()=>void;const wait=new Promise<void>(r=>{release=r});
  let delay=false,writes=0;const reads:string[]=[];
  try{
    await context.addInitScript(id=>{localStorage.setItem("booker.token","synthetic-session-only");localStorage.setItem("booker.org",id);},org.id);
    await context.route(u=>u.protocol==="http:"||u.protocol==="https:",async route=>{
      const u=new URL(route.request().url());
      if(u.origin===new URL(baseURL!).origin)return route.continue();
      if(u.origin!==new URL(API_BASE).origin)return route.abort();
      const headers={"access-control-allow-origin":new URL(baseURL!).origin,"access-control-allow-headers":"content-type,authorization,x-booker-org","access-control-allow-methods":"GET,POST,OPTIONS"};
      const reply=(json:unknown)=>route.fulfill({status:200,headers,json});
      if(route.request().method()==="OPTIONS")return route.fulfill({status:204,headers});
      if(route.request().method()!=="GET"){
        if(u.pathname==="/analytics/events")return reply({});
        writes++;return route.abort();
      }
      if(u.pathname==="/me")return reply({email:"demo@booker.test",organizations:[org],active_organization_id:org.id});
      if(u.pathname.endsWith("/calendar-targets"))return reply({items:artists});
      if(u.pathname.endsWith("/supply-completeness"))return reply({score:80,publication_enabled:false,missing:[]});
      const index=artists.findIndex(a=>u.pathname===`/artists/${a.resource_id}`);
      if(index!==-1){
        reads.push(artists[index].resource_id);
        if(index===0 && delay)await wait;
        return reply({id:artists[index].resource_id,name:artists[index].label,city:"Москва",category:"dj",verified:true,media_url:null,rider:{},tariffs:[],slots:[],facts:{deals:55,...facts[index]}});
      }
      return reply({items:[]});
    });
    const page=await context.newPage();const errors:string[]=[];page.on("pageerror",e=>errors.push(e.message));
    await page.goto("/cabinet/performer/services");
    const widget=page.locator("section.dashboard-widget",{has:page.getByRole("heading",{name:"Витрина и райдер"})});
    const summary=widget.getByTestId("performer-portfolio-summary");
    const select=widget.getByTestId("performer-artist-selector").locator("select");
    const count=summary.getByTestId("performer-completed-profile-bookings");
    await expect(summary).toContainText(artists[0].label);
    for(const width of [320,390,1440]){
      await page.setViewportSize({width,height:width===320?568:844});
      for(let i=0;i<artists.length;i++){
        await select.selectOption(artists[i].resource_id);
        await expect(summary).toContainText(artists[i].label);
        if(i<2){
          await expect.soft(count).toContainText(`Завершённые сделки этого профиля в Букере: ${i===0?12:0}`,{timeout:700});
          if(i===0&&await count.count()){
            const m=await count.evaluate(el=>({view:document.documentElement.clientWidth,page:document.documentElement.scrollWidth,client:el.clientWidth,scroll:el.scrollWidth}));
            console.log(JSON.stringify({width,...m}));expect(m.page).toBeLessThanOrEqual(m.view+1);expect(m.scroll).toBeLessThanOrEqual(m.client+1);
            await count.scrollIntoViewIfNeeded();await page.screenshot({path:info.outputPath(`count-${width}.png`)});
          }
        }else await expect(count).toHaveCount(0);
      }
    }
    // A deliberately late positive profile cannot overwrite the selected zero.
    delay=true;await select.selectOption(artists[0].resource_id);
    await expect.poll(()=>reads.filter(id=>id===artists[0].resource_id).length).toBeGreaterThan(3);
    await expect(summary).toHaveCount(0);
    await select.selectOption(artists[1].resource_id);
    await expect(summary).toContainText(artists[1].label);
    release();await page.waitForTimeout(350);
    await expect(summary).toContainText(artists[1].label);
    await expect.soft(count).toContainText("Завершённые сделки этого профиля в Букере: 0",{timeout:700});
    org.role="viewer";await page.reload();
    await expect(summary).toContainText(artists[1].label);
    await expect(count).toHaveCount(0);
    expect(writes).toBe(0);expect(errors).toEqual([]);
    console.log(JSON.stringify({reads,writes,errors}));
  }finally{release();await context.close();}
});
