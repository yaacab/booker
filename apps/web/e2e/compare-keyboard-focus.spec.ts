import {expect,test,type Page,type Locator} from "@playwright/test";
import {API_BASE} from "./helpers";

const ids=["demo-1","demo-2","demo-3","demo-4"],date="2027-03-08";
const path="/compare?"+new URLSearchParams({type:"venue",ids:ids.join(","),date});
async function fixture(page:Page,baseURL:string){
  let writes=0;
  await page.emulateMedia({reducedMotion:"reduce"});
  await page.route(u=>["http:","https:"].includes(u.protocol),async route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.origin===new URL(baseURL).origin)return route.continue();
    if(url.origin!==new URL(API_BASE).origin)return route.abort();
    const headers={"access-control-allow-origin":"*","access-control-allow-headers":"authorization,content-type,x-booker-org","access-control-allow-methods":"GET,OPTIONS"};
    if(request.method()==="OPTIONS")return route.fulfill({status:204,headers});
    if(request.method()!=="GET"){writes++;return route.abort();}
    const reply=(json:unknown)=>route.fulfill({json,headers});
    if(url.pathname==="/compare")return reply({fields:["city","category","verified","capacity","honorarium_hint"],detail_fields:["availability_on_date"],availability_date:date,
      columns:ids.map((id,i)=>({id,name:`Демо ${i+1}`,city:"Москва",category:"venue",verified:true,capacity:100,honorarium_hint:"от 25 000 ₽",availability_on_date:i===0?"published_open":"unknown"}))});
    if(ids.some(id=>url.pathname===`/venues/${id}`))return reply({media_url:null});
    return reply({items:[],venues:[]});
  });
  return ()=>writes;
}

async function geometry(region:Locator){
  return region.evaluate(el=>{
    const target=document.activeElement as HTMLElement;
    const area=el.getBoundingClientRect(),rect=target.getBoundingClientRect();
    const left=area.left+(el as HTMLElement).clientLeft,right=left+el.clientWidth;
    const label=target.closest("tr")?.firstElementChild as HTMLElement|undefined;
    const sticky=Boolean(label&&getComputedStyle(label).position==="sticky");
    const visibleLeft=sticky?Math.max(left,Math.min(right,label!.getBoundingClientRect().right)):left;
    const centerX=(rect.left+rect.right)/2,centerY=(rect.top+rect.bottom)/2;
    const hit=document.elementFromPoint(centerX,centerY);
    return {
      target:target.getAttribute("aria-label")||target.textContent?.trim(),href:target.getAttribute("href"),
      index:Array.from(el.querySelectorAll("a[href],button:not([disabled])")).indexOf(target),
      left:rect.left,right:rect.right,visibleLeft,visibleRight:right,scrollLeft:el.scrollLeft,sticky,
      horizontal:rect.left>=visibleLeft-1&&rect.right<=right+1,
      centerHit:hit===target||Boolean(hit&&target.contains(hit)),centerY,docWidth:document.documentElement.scrollWidth,
      docX:window.scrollX,viewportWidth:window.innerWidth,
    };
  });
}

for(const [width,height] of [[720,450],[768,844],[320,720],[390,844],[430,932],[1440,900]]){
  test(`sequential keyboard focus reveals every comparison control at ${width}x${height} CSS viewport`,async({page,baseURL},info)=>{
    const writes=await fixture(page,baseURL!);
    await page.setViewportSize({width,height});await page.goto(path);
    const region=page.getByRole("region",{name:"Таблица сравнения кандидатов"});
    await expect(region).toBeVisible();
    const controls=region.locator("a[href],button:not([disabled])");
    await expect(controls).toHaveCount(16);
    await region.focus();
    const max=await region.evaluate(el=>el.scrollWidth-el.clientWidth);
    if(max>1){
      await page.keyboard.press("ArrowRight");
      await expect.poll(()=>region.evaluate(el=>el.scrollLeft)).toBeGreaterThan(0);
      await page.keyboard.press("ArrowLeft");
      await expect.poll(()=>region.evaluate(el=>el.scrollLeft)).toBeLessThanOrEqual(1);
      // Force the far edge through keyboard (not a direct scrollLeft assignment).
      for(let n=0;n<Math.ceil(max/30)+2;n++)await page.keyboard.press("ArrowRight");
      await expect.poll(()=>region.evaluate(el=>el.scrollLeft)).toBeGreaterThanOrEqual(max-1);
    }
    const observed=[];
    for(let index=0;index<16;index++){
      await page.keyboard.press("Tab");
      await expect(controls.nth(index)).toBeFocused();
      try{await expect.poll(async()=>{const g=await geometry(region);return g.horizontal&&g.centerHit;},{timeout:1500}).toBe(true);}
      catch(err){console.log("CLIPPED",JSON.stringify(await geometry(region)));throw err;}
      const g=await geometry(region);observed.push(g);
      expect(g.docWidth).toBe(width);expect(g.docX).toBe(0);
      expect(g.centerHit,JSON.stringify(g)).toBe(true);
    }
    expect(observed.slice(12).map(g=>g.href)).toEqual(ids.map(id=>`/venues/${id}`));
    await page.screenshot({path:info.outputPath(`focus-footer-${width}.jpg`),quality:90,type:"jpeg"});
    for(let index=14;index>=0;index--){
      await page.keyboard.press("Shift+Tab");
      await expect(controls.nth(index)).toBeFocused();
      await expect.poll(async()=>{const g=await geometry(region);return g.horizontal&&g.centerHit&&g.docX===0;},{timeout:1500}).toBe(true);
    }
    await page.keyboard.press("Shift+Tab");await expect(region).toBeFocused();
    await expect(page).toHaveURL(u=>u.searchParams.get("date")===date&&u.searchParams.get("ids")===ids.join(","));
    await expect(region.getByRole("rowheader",{name:"Доступность на дату"})).toBeVisible();
    expect(writes()).toBe(0);
    console.log("FOCUS",JSON.stringify({width,height,max,observed}));
  });
}
