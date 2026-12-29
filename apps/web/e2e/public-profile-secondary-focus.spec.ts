import {expect,test} from "@playwright/test";
import {API_BASE} from "./helpers";
const artistId="10101010-1010-4010-8010-101010101010";
const venueId="20202020-2020-4020-8020-202020202020";
const hallId="30303030-3030-4030-8030-303030303030";
const start=new Date(Date.now()+10*86400000);
const slot={id:"40404040-4040-4040-8040-404040404040",starts_at:start.toISOString(),ends_at:new Date(start.getTime()+4*3600000).toISOString(),status:"open"};
const base={city:"Москва",verified:false,facts:{note:"Синтетический профиль"},tariffs:[],media_url:null,rider:{}};
const profiles=[
  {kind:"artists",id:artistId,data:{...base,id:artistId,name:"DJ Nova",category:"dj",slots:[slot]}},
  {kind:"venues",id:venueId,data:{...base,id:venueId,name:"Клуб Сигнал",capacity:100,organization_id:"synthetic-org",halls:[{id:hallId,name:"Зал",capacity:100}],slots:[{...slot,hall:"Зал",hall_id:hallId}]}},
] as const;

for(const [width,height] of [[320,568],[390,844],[430,932],[720,450],[768,844],[1440,900]] as const){
  test(`public profile secondary keyboard focus ${width}×${height} CSS viewport`,async({browser,baseURL},info)=>{
    test.setTimeout(60_000);
    expect(new URL(baseURL!).hostname).toBe("127.0.0.1");
    expect(new URL(API_BASE).hostname).toBe("127.0.0.1");
    const ctx=await browser.newContext({baseURL,viewport:{width,height},reducedMotion:"reduce",serviceWorkers:"block",proxy:{server:"http://127.0.0.1:9",bypass:"127.0.0.1"}});
    let writes=0;const errors:string[]=[];
    try{
      await ctx.route(u=>u.protocol==="http:"||u.protocol==="https:",async route=>{
        const u=new URL(route.request().url());
        if(u.origin===new URL(baseURL!).origin)return route.continue();
        if(u.origin!==new URL(API_BASE).origin)return route.abort();
        const headers={"access-control-allow-origin":new URL(baseURL!).origin,"access-control-allow-headers":"content-type,authorization,x-booker-org","access-control-allow-methods":"GET,OPTIONS"};
        const reply=(json:unknown)=>route.fulfill({status:200,headers,json});
        if(route.request().method()==="OPTIONS")return route.fulfill({status:204,headers});
        if(route.request().method()!=="GET"){writes++;return route.abort();}
        const profile=profiles.find(p=>u.pathname===`/${p.kind}/${p.id}`);
        if(profile)return reply(profile.data);
        if(u.pathname.endsWith("/reviews"))return reply({items:[],reputation:{review_count:0,show_rating:false}});
        return reply({items:[]});
      });
      const page=await ctx.newPage();page.on("pageerror",e=>errors.push(e.message));
      for(const profile of profiles){
        await page.goto(`/${profile.kind}/${profile.id}`);
        await expect(page.getByRole("heading",{name:profile.data.name,exact:true})).toBeVisible();
        await expect(page.locator(".public-profile-heading .profile-primary-action")).toHaveAttribute("href","#profile-booking");
        await expect(page.locator(".profile-secondary-actions a").filter({hasText:"Поделиться"})).toHaveAttribute("href",`/${profile.kind}/${profile.id}/share`);
        const seen=new Set<string>();
        for(let n=0;n<45;n++){
          await page.keyboard.press("Tab");
          const f=await page.evaluate(()=>{
            const el=document.activeElement as HTMLElement|null;
            if(!el?.matches(".profile-secondary-actions a[href],.profile-secondary-actions button"))return null;
            const r=el.getBoundingClientRect(),s=getComputedStyle(el);
            const nav=document.querySelector(".bottom-nav"),sticky=document.querySelector(".sticky-cta");
            const top=(e:Element|null)=>e&&getComputedStyle(e).display!=="none"?e.getBoundingClientRect().top:innerHeight;
            const clearBottom=Math.min(innerHeight,top(nav),top(sticky));
            const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
            return {text:(el.innerText||el.getAttribute("aria-label")||"").trim(),rect:{x:r.x,y:r.y,w:r.width,h:r.height,bottom:r.bottom},clearBottom,hit:!!hit&&el.contains(hit),blocker:hit?.closest(".sticky-cta,.bottom-nav")?.className?.toString()||hit?.tagName,focusVisible:el.matches(":focus-visible"),outline:s.outlineStyle,scrollMargin:s.scrollMarginBlockEnd};
          });
          if(!f)continue;
          seen.add(f.text);
          console.log(JSON.stringify({width,height,kind:profile.kind,...f}));
          expect.soft(f.hit,`${profile.kind}: ${f.text} hit`).toBe(true);
          expect.soft(f.rect.y,`${profile.kind}: ${f.text} top`).toBeGreaterThanOrEqual(0);
          expect.soft(f.rect.bottom,`${profile.kind}: ${f.text} stays above sticky controls`).toBeLessThanOrEqual(f.clearBottom+1);
          expect(f.focusVisible).toBe(true);
          expect(f.outline).not.toBe("none");
          if(!f.hit||f.rect.bottom>f.clearBottom+1||f.text.includes("Поделиться"))await page.screenshot({path:info.outputPath(`${profile.kind}-focus-${n}.png`)});
          if(seen.size===3)break;
        }
        expect(seen.size).toBe(3);
        await page.evaluate(()=>window.scrollTo({top:350,behavior:"instant"}));
        const g=await page.evaluate(()=>{
          const h=document.querySelector("header.top")!,s=getComputedStyle(h),cta=document.querySelector(".sticky-cta"),nav=document.querySelector(".bottom-nav");
          const visible=cta&&getComputedStyle(cta).display!=="none";
          let sticky=null;
          if(visible&&cta){const target=cta.querySelector("a,button")!,r=target.getBoundingClientRect();sticky={hit:target.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)),gap:nav&&getComputedStyle(nav).display!=="none"?nav.getBoundingClientRect().top-cta.getBoundingClientRect().bottom:null};}
          return {doc:document.documentElement.scrollWidth,viewport:innerWidth,headerBottom:h.getBoundingClientRect().bottom,headerColor:s.backgroundColor,headerBlur:s.backdropFilter,sticky};
        });
        console.log(JSON.stringify({width,height,kind:profile.kind,layout:g}));
        expect(g.doc).toBe(g.viewport);expect(g.headerBottom).toBeLessThanOrEqual(0);
        expect(g.headerColor).toBe("rgba(0, 0, 0, 0)");expect(g.headerBlur).toBe("none");
        if(g.sticky){expect(g.sticky.hit).toBe(true);if(g.sticky.gap!==null)expect(g.sticky.gap).toBeGreaterThanOrEqual(0);}
      }
      expect(writes).toBe(0);expect(errors).toEqual([]);
    }finally{await ctx.close();}
  });
}
