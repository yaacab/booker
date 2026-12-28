import {expect,test,type Locator} from "@playwright/test";
import {API_BASE,DEMO_ACCOUNTS,fetchMe,injectSession,login} from "./helpers";

async function visual(locator:Locator) {
  return locator.evaluate(el=>{
    const style=getComputedStyle(el),box=el.getBoundingClientRect();
    const rgb=(v:string)=>v.match(/\d+(?:\.\d+)?/g)?.map(Number)||[];
    const composite=(front:number[],back:number[])=>[0,1,2].map(i=>front[i]*(front[3]??1)+back[i]*(1-(front[3]??1)));
    const parents:Element[]=[];for(let e:Element|null=el;e;e=e.parentElement)parents.unshift(e);
    let bg=[255,255,255];for(const node of parents){const c=rgb(getComputedStyle(node).backgroundColor);if(c.length>=3)bg=composite(c,bg);}
    const color=composite(rgb(style.color),bg);
    const luminance=(c:number[])=>c.map(x=>x/255).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4).reduce((a,x,i)=>a+x*[.2126,.7152,.0722][i],0);
    const l1=luminance(color),l2=luminance(bg);
    return {height:box.height,width:box.width,font:parseFloat(style.fontSize),color:style.color,background:style.backgroundColor,contrast:(Math.max(l1,l2)+.05)/(Math.min(l1,l2)+.05),outline:style.outlineStyle,outlineWidth:parseFloat(style.outlineWidth)};
  });
}

test("supplier calendar controls and truthful status labels are readable and distinguish current view",async({browser,request,baseURL},info)=>{
  test.setTimeout(180_000);
  expect(process.env.BOOKER_RUNTIME_ENV).toBe("test");
  expect(process.env.BOOKER_DATABASE_URL).toMatch(/^sqlite:\/\/\/\/tmp\//);
  expect(process.env.BOOKER_PAYMENT_PROVIDER).toBe("stub");
  expect(process.env.BOOKER_EMAIL_PROVIDER).toBe("disabled");
  const api=new URL(API_BASE),web=new URL(baseURL!);
  expect(api.hostname).toBe("127.0.0.1");expect(web.hostname).toBe("127.0.0.1");
  for(const kind of ["artist","venue"] as const){
    const owner=await login(request,kind==="artist"?DEMO_ACCOUNTS.artist:DEMO_ACCOUNTS.venue);
    const org=(await fetchMe(request,owner.token)).organizations.find(o=>o.kind===kind)!;
    for(const viewport of [{width:320,height:568},{width:390,height:844},{width:1440,height:900}]){
      const context=await browser.newContext({baseURL,viewport,reducedMotion:"reduce",serviceWorkers:"block",proxy:{server:"http://127.0.0.1:9",bypass:"127.0.0.1"}});
      try {
        const page=await context.newPage();let writes=0;
        await page.route("**/*",route=>{
          const req=route.request(),url=new URL(req.url());
          if(![api.origin,web.origin].includes(url.origin)&&url.protocol!=="data:")return route.abort();
          if(!["GET","OPTIONS","HEAD"].includes(req.method())){
            if(url.pathname!=="/analytics/events")writes++;
            return route.abort();
          }
          return route.continue();
        });
        await injectSession(page,owner.token,org.id);
        await page.goto("/cabinet/"+(kind==="artist"?"performer":"venue")+"/calendar");
        if(kind==="venue"){
          const week=page.getByRole("group",{name:"Вид календаря залов"});
          await expect(week).toBeVisible();
          const current=await visual(week.getByRole("button",{name:"Неделя"}));
          const alternate=await visual(week.getByRole("button",{name:"Месяц"}));
          expect.soft(current.height).toBeGreaterThanOrEqual(44);
          expect.soft(current.background).not.toBe(alternate.background);
          await week.getByRole("button",{name:"Месяц"}).click();
        }
        const month=page.locator(".month-calendar");
        await expect(month).toBeVisible();
        const select=month.locator(".month-day.status-unknown:not(.adjacent)[aria-pressed=false]").first();
        await select.click();
        const empty=month.locator(".month-details-empty");
        await expect(empty).toContainText("На этот день доступность не опубликована.");
        const manage=month.locator(".month-manage-action");
        const legend=month.locator(".month-legend > span").first();
        const timezone=month.locator(".month-timezone");
        const group=month.getByRole("group",{name:"Вид календаря",exact:true});
        const current=group.getByRole("button",{name:"Месяц"}), alternate=group.getByRole("button",{name:"Список"});
        const measurements={legend:await visual(legend),empty:await visual(empty),timezone:await visual(timezone),manage:await visual(manage),current:await visual(current),alternate:await visual(alternate),arrow:await visual(month.getByRole("button",{name:"Следующий месяц"}))};
        console.log(JSON.stringify({kind,viewport,measurements}));
        for(const label of [measurements.legend,measurements.empty,measurements.timezone]){
          expect.soft(label.font).toBeGreaterThanOrEqual(11);
          expect.soft(label.contrast).toBeGreaterThanOrEqual(4.5);
        }
        for(const control of [measurements.manage,measurements.current,measurements.alternate,measurements.arrow])expect.soft(control.height).toBeGreaterThanOrEqual(44);
        expect.soft(measurements.arrow.width).toBeGreaterThanOrEqual(44);
        expect.soft(measurements.manage.width).toBeGreaterThanOrEqual(120);
        expect.soft(measurements.manage.height).toBeLessThanOrEqual(72);
        expect.soft(measurements.current.background).not.toBe(measurements.alternate.background);
        expect.soft(measurements.current.contrast).toBeGreaterThanOrEqual(4.5);
        expect.soft(measurements.alternate.contrast).toBeGreaterThanOrEqual(4.5);
        await month.evaluate(el=>window.scrollTo({top:scrollY+el.getBoundingClientRect().top-12,behavior:"instant"}));
        await page.screenshot({path:info.outputPath(kind+"-"+viewport.width+"-empty.png")});
        await manage.focus();
        await page.keyboard.press("Shift+Tab"); // keyboard navigation into the calendar
        await page.keyboard.press("Tab");
        await expect(manage).toBeFocused();
        const focused=await visual(manage);
        expect.soft(focused.outline).toBe("solid");expect.soft(focused.outlineWidth).toBeGreaterThanOrEqual(2);
        await manage.evaluate(el=>el.scrollIntoView({block:"center",behavior:"instant"}));
        await manage.click({trial:true});
        await page.screenshot({path:info.outputPath(kind+"-"+viewport.width+"-detail.png")});
        await alternate.click();await expect(alternate).toHaveAttribute("aria-pressed","true");
        await current.click();await expect(current).toHaveAttribute("aria-pressed","true");
        expect.soft(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(viewport.width);
        expect(writes).toBe(0);
      }finally{await context.close();}
    }
  }
});
