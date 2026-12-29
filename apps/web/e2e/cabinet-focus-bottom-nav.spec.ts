import {expect,test,type Locator} from "@playwright/test";
import {DEMO_ACCOUNTS,login,fetchMe,injectSession} from "./helpers";

test("keyboard focus stays above mobile navigation across all three cabinets",async({browser,request,baseURL},info)=>{
  test.setTimeout(180_000);
  const roles=[
    {kind:"venue",route:"/cabinet/venue",email:DEMO_ACCOUNTS.venue,primary:"Открыть заявки",href:"/cabinet/venue/requests"},
    {kind:"customer",route:"/cabinet/customer",email:DEMO_ACCOUNTS.customer,primary:"Создать событие",href:"/events/new"},
    {kind:"artist",route:"/cabinet/performer",email:DEMO_ACCOUNTS.artist,primary:"Открыть заявки",href:"/cabinet/performer/requests"},
  ];
  for(const role of roles){
    const auth=await login(request,role.email),me=await fetchMe(request,auth.token);
    const org=me.organizations.find(o=>o.kind===role.kind)!;
    // 720×450 is the reduced CSS viewport equivalent of 1440×900 at 200%, not real zoom.
    for(const viewport of [{width:320,height:568},{width:720,height:450},{width:390,height:844}]){
      const context=await browser.newContext({baseURL,viewport,reducedMotion:"reduce"});
      try{
        const page=await context.newPage();let domainWrites=0;
        await page.route("https://**",r=>r.abort());
        page.on("request",r=>{
          if(!["GET","OPTIONS"].includes(r.method())&&/^\/(events|bookings|requests|slots|artists|venues|auth\/logout)(\/|$)/.test(new URL(r.url()).pathname))domainWrites++;
        });
        await injectSession(page,auth.token,org.id);
        await page.goto(role.route);
        const main=page.locator("main.cabinet-reference");
        const primary=main.locator(".cabinet-hero-actions").getByRole("link",{name:role.primary,exact:true});
        const subject=role.kind==="venue"
          ?main.getByRole("button",{name:viewport.width===720?"Добавить зал":"Сохранить фото",exact:true})
          :role.kind==="customer"?main.getByRole("link",{name:"Создать событие: город, дата и тип",exact:true})
          :main.locator(".cabinet-signout").getByRole("button");
        await expect(primary).toBeVisible({timeout:20000});
        await expect(primary).toHaveAttribute("href",role.href);
        await expect(subject).toBeVisible({timeout:15000});
        if(role.kind==="customer")await expect(subject).toHaveAttribute("href","/events/new");

        async function audit(target:Locator,label:string){
          const geometry=await target.evaluate(el=>{
            const r=el.getBoundingClientRect(),style=getComputedStyle(el),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2),nav=document.querySelector(".bottom-nav")!.getBoundingClientRect();
            // Inline links can wrap: the union rectangle can include whitespace between lines.
            const fragments=[...el.getClientRects()].filter(rect=>rect.width>0&&rect.height>0);
            const hitFragments=fragments.every(rect=>{
              const target=document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2);
              return target===el||el.contains(target);
            });
            return {top:r.top,bottom:r.bottom,navTop:nav.top,scrollWidth:document.documentElement.scrollWidth,
              focusVisible:el.matches(":focus-visible"),outline:style.outline,hit:hitFragments,fragments:fragments.length,
              obscuredBy:hit?.closest("nav")?.className||null,text:el.textContent?.trim()};
          });
          console.log(JSON.stringify({role:role.kind,viewport,label,...geometry}));
          await page.screenshot({path:info.outputPath(`${role.kind}-${viewport.width}-${label}.png`)});
          expect(geometry.scrollWidth).toBe(viewport.width);
          expect(geometry.focusVisible).toBeTruthy();
          expect(geometry.outline).not.toContain("none");
          expect(geometry.hit).toBeTruthy();
          expect(geometry.bottom+2).toBeLessThanOrEqual(geometry.navTop);
        }
        let primaryReached=false,subjectReached=false;
        for(let i=0;i<75 && !(primaryReached&&subjectReached);i++){
          await page.keyboard.press("Tab");
          if(!primaryReached && await primary.evaluate(el=>el===document.activeElement)){
            await audit(primary,"primary");primaryReached=true;
          }
          if(!subjectReached && await subject.evaluate(el=>el===document.activeElement)){
            await audit(subject,"subject");subjectReached=true;
          }
        }
        expect(primaryReached).toBeTruthy();
        expect(subjectReached).toBeTruthy();
        expect(domainWrites).toBe(0);
      }finally{await context.close();}
    }
  }
});
