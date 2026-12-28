import {expect, test} from "@playwright/test";
import {API_BASE, register, postJson, injectSession} from "./helpers";

for (const width of [390,1440,320,720]) {
  test(`M04 puzzle choices ${width}`, async ({browser,request,baseURL}, info) => {
    expect(process.env.BOOKER_RUNTIME_ENV).toBe("test");
    expect(process.env.BOOKER_DATABASE_URL).toMatch(/^sqlite:\/\/\/\/tmp\//);
    expect([new URL(API_BASE).hostname,new URL(baseURL!).hostname]).toEqual(["127.0.0.1","127.0.0.1"]);
    const user = await register(request,`pieces-${Date.now()}@booker.test`,"Puzzle test");
    const org = await postJson<{id:string}>(request,"/orgs",user.token,{name:"Puzzle test",kind:"customer"});
    const context = await browser.newContext({baseURL, viewport:{width,height:width===320?720:width===390?844:960},
      hasTouch:true, reducedMotion:width===390?"no-preference":"reduce", serviceWorkers:"block",
      proxy:{server:"http://127.0.0.1:9",bypass:"127.0.0.1"}});
    try {
      await context.route(/^https?:/, route=>{
        const url=new URL(route.request().url());
        if ([new URL(API_BASE).origin,new URL(baseURL!).origin].includes(url.origin)) return route.continue();
        if(url.hostname==="images.unsplash.com" && route.request().resourceType()==="image"){
          const photo=url.pathname.includes("151916")?"venue":url.pathname.includes("149268")?"photographer":"dj";
          return route.fulfill({path:`public/design/puzzle-${photo}.png`});
        }
        return route.abort();
      });
      const page=await context.newPage();
      await injectSession(page,user.token,org.id);
      await page.goto("/events/new#eventFormat");
      const rail=page.locator("#m4 .m4-car");
      const main=rail.locator(".is-center");
      await expect(main).toContainText("Частная вечеринка",{timeout:15000});
      await rail.focus();
      await page.waitForTimeout(500);
      const label=main.locator(".m4-card-t");
      await expect(label).toHaveText("Частная вечеринка");
      expect(await label.evaluate(el=>{
        const text=document.createRange();
        text.selectNodeContents(el);
        return Array.from(text.getClientRects()).every(r=>[r.left+1,r.right-1].every(x=>
          el.contains(document.elementFromPoint(x,r.top+r.height/2))));
      })).toBe(true);
      await page.keyboard.press("ArrowRight");
      await expect(main).toContainText("Свадьба");
      await page.waitForTimeout(600);
      await rail.evaluate(el=>el.blur());
      await page.screenshot({path:info.outputPath(width+"-choices.png")});
      await expect(main).toHaveCSS("clip-path",/url|path/);
      const geometry=await main.evaluate(el=>{
        const box=el.getBoundingClientRect();
        const hit=(x:number,y:number)=>el.contains(document.elementFromPoint(box.x+x*box.width,box.y+y*box.height));
        const peers=Array.from(el.parentElement!.querySelectorAll(".m4-card:not(.is-center)")).filter(p=>{
          const rect=p.getBoundingClientRect();
          return rect.width < box.width && Math.min(innerWidth,rect.right)-Math.max(0,rect.left)>=44;
        });
        return {tab:hit(.49,.07),cut:!hit(.05,.38),body:hit(.5,.75),peers:peers.length,
          width:document.documentElement.scrollWidth,heights:Array.from(document.querySelectorAll(".m4-arrow"),b=>b.getBoundingClientRect().height)};
      });
      expect(geometry).toMatchObject({tab:true,cut:true,body:true,width});
      expect(geometry.peers).toBeGreaterThanOrEqual(2);
      expect(Math.min(...geometry.heights)).toBeGreaterThanOrEqual(44);
      const touch=await context.newCDPSession(page);
      const box=(await main.boundingBox())!;
      const y=box.y+box.height*.65;
      await touch.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[{x:width/2+40,y}]});
      await touch.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:[{x:width/2-40,y}]});
      await touch.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
      await expect(main).toContainText("Корпоратив");
      await rail.focus();
      await page.keyboard.press("ArrowLeft");
      await expect(main).toContainText("Свадьба");
      await expect(rail).toBeFocused();
      await page.waitForTimeout(500);
      await page.evaluate(()=>{
        const original=Element.prototype.animate;
        Element.prototype.animate=function(...args){
          if(this.matches(".m4-pc.is-lift")) document.documentElement.dataset.flight="true";
          return original.apply(this,args);
        };
      });
      if(width===390) {
        await rail.evaluate(el=>el.blur());
        await main.tap();
      }
      else await page.keyboard.press("Enter");
      await expect(page.locator(".m4-core-t")).toHaveText("Свадьба");
      await expect(rail).toHaveAttribute("aria-label","Дата и город");
      expect(await page.evaluate(()=>document.documentElement.dataset.flight==="true")).toBe(width===390);
      await page.locator(".m4-param").filter({hasText:"Формат"}).click();
      await expect(main).toHaveAttribute("aria-selected","true");
      await expect(main).toContainText("Свадьба");
    } finally {await context.close();}
  });
}

const coreSummaryFixture = {
  artistId: "core-summary-artist",
  artistName: "Александра Сергеевна Петрова",
  venueId: "core-summary-venue",
  venueName: "Исторический особняк Северный сад",
  hallId: "core-summary-hall",
  hallName: "Большой церемониальный зал",
};

for (const width of [320, 390, 393, 720, 1440]) {
  test(`M04 segment text fits its measured piece at ${width}px`, async ({browser,request,baseURL}, info) => {
    expect(process.env.BOOKER_RUNTIME_ENV).toBe("test");
    expect(process.env.BOOKER_DATABASE_URL).toMatch(/^sqlite:\/\/\/\/tmp\//);
    const user=await register(request,`m04-labels-${width}-${Date.now()}@booker.test`,"M04 segment labels");
    const org=await postJson<{id:string}>(request,"/orgs",user.token,{name:"M04 segment labels",kind:"customer"});
    const webOrigin=new URL(baseURL!).origin,apiOrigin=new URL(API_BASE).origin;
    const context=await browser.newContext({baseURL,viewport:{width,height:width===320?720:width===390?844:width===720?960:900},
      hasTouch:true,reducedMotion:width===390?"reduce":"no-preference",serviceWorkers:"block",
      proxy:{server:"http://127.0.0.1:9",bypass:"127.0.0.1"}});
    try {
      await context.route(/^https?:\/\//,async route=>{
        const req=route.request(),url=new URL(req.url());
        if(url.origin===apiOrigin&&url.pathname==="/catalog/search") {
          const headers={"access-control-allow-origin":webOrigin,"access-control-allow-headers":"content-type,authorization,x-booker-org",
            "access-control-allow-methods":"GET,OPTIONS"};
          if(req.method()==="OPTIONS")return route.fulfill({status:204,headers});
          return route.fulfill({status:200,headers,contentType:"application/json",body:JSON.stringify({items:[
            {id:coreSummaryFixture.artistId,name:coreSummaryFixture.artistName,city:"Москва",category:"dj",media_url:"/design/puzzle-dj.png",open_slots:1,calendar_status:"open"},
          ],venues:[{id:coreSummaryFixture.venueId,name:coreSummaryFixture.venueName,city:"Москва",matching_halls:[
            {id:coreSummaryFixture.hallId,name:coreSummaryFixture.hallName,capacity:180},
          ]}]})});
        }
        if(url.origin===apiOrigin&&req.method()==="GET"&&url.pathname===`/artists/${coreSummaryFixture.artistId}`)
          return route.fulfill({status:200,contentType:"application/json",body:JSON.stringify({id:coreSummaryFixture.artistId,name:coreSummaryFixture.artistName})});
        if(url.origin===apiOrigin&&req.method()==="GET"&&url.pathname===`/venues/${coreSummaryFixture.venueId}`)
          return route.fulfill({status:200,contentType:"application/json",body:JSON.stringify({id:coreSummaryFixture.venueId,name:coreSummaryFixture.venueName,
            halls:[{id:coreSummaryFixture.hallId,name:coreSummaryFixture.hallName,capacity:180}]})});
        if(url.origin===apiOrigin&&req.method()==="POST") {
          if(url.pathname==="/analytics/events")return route.fulfill({status:204});
          throw new Error(`Unexpected M04 API write: ${url.pathname}`);
        }
        if(url.origin===apiOrigin||url.origin===webOrigin)return route.continue();
        if(url.hostname==="images.unsplash.com"&&req.resourceType()==="image")return route.fulfill({status:200,contentType:"image/svg+xml",
          body:'<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240"><rect width="320" height="240" fill="#d5c7b1"/></svg>'});
        return route.abort();
      });
      const page=await context.newPage();
      await injectSession(page,user.token,org.id);
      const day=new Date(Date.now()+7*86_400_000).toISOString().slice(0,10);
      const draft={title:"Частная вечеринка",kind:"Частная вечеринка",city:"Москва",date:day,startsAt:"19:00",endsAt:"23:00",guests:80,
        talentIds:[coreSummaryFixture.artistId],venueId:coreSummaryFixture.venueId,requirements:["Звук"],version:1,
        assemblyV5:{format:"private",date:Number(day.slice(-2)),dateISO:day,time:"19:00",city:"Москва",guests:80,
          artists:[coreSummaryFixture.artistId],venue:coreSummaryFixture.venueId,hall:coreSummaryFixture.hallName,hallId:coreSummaryFixture.hallId,
          rider:{matches:0,open:1,requirements:["Звук"]},budget:null}};
      await page.evaluate(value=>localStorage.setItem("booker.eventStudioMapDraft",JSON.stringify({draft:value,savedAt:new Date().toISOString()})),draft);
      await page.goto("/events/new");
      await page.waitForFunction(({artist,venue})=>Array.from(document.querySelectorAll("[data-m04-piece]")).some(el=>el.getAttribute("aria-label")?.includes(artist))&&Array.from(document.querySelectorAll("[data-m04-piece]")).some(el=>el.getAttribute("aria-label")?.includes(venue)), {artist:coreSummaryFixture.artistName,venue:coreSummaryFixture.venueName}, {timeout:20_000});
      await page.evaluate(()=>document.fonts.ready);
      const labels=await page.locator("[data-m04-piece]").evaluateAll(nodes=>{
        type Row={value:string|null;width:number;safe:number;inside:boolean;fontSize:number;box:{x:number;y:number;width:number;height:number}};
        type Label={id:string;label:string|null;clipExists:boolean;fits:boolean;readable:boolean;rows:Row[]};
        const byPiece=new Map<string,Label>();
        nodes.filter(node=>getComputedStyle(node).opacity!=="0"&&node.getAttribute("aria-hidden")!=="true").forEach(node=>{
          const texts=Array.from(node.querySelectorAll(".m4-face text")) as SVGTextElement[];
          const clip=node.getAttribute("data-m04-clip");
          const path=node.closest("svg")?.querySelector(`#${clip} path`) as SVGPathElement|null;
          const clipExists=!!path;
          const rows=texts.map(text=>({value:text.textContent,width:text.getComputedTextLength(),safe:Number(text.getAttribute("data-m04-safe-width")),
            inside:(()=>{const b=text.getBBox();return !!path&&[0,.25,.5,.75,1].every(x=>[0,.5,1].every(y=>path.isPointInFill(new DOMPoint(b.x+b.width*x,b.y+b.height*y))));})(),
            fontSize:Number(text.getAttribute("font-size")),box:(()=>{const r=text.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}})()}));
          const result:Label={id:node.getAttribute("data-m04-piece")??"",label:node.getAttribute("aria-label"),clipExists,
            fits:clipExists&&rows.every(row=>row.value!=="…"&&row.inside&&row.safe>0&&row.width<=row.safe+1)&&rows.every((a,i)=>rows.slice(i+1).every(b=>a.box.y+a.box.height<=b.box.y+1||b.box.y+b.box.height<=a.box.y+1||a.box.x+a.box.width<=b.box.x+1||b.box.x+b.box.width<=a.box.x+1)),readable:rows.every(row=>row.fontSize>=14),rows};
          const previous=byPiece.get(result.id);
          if(!previous||String(result.label).length>String(previous.label).length)byPiece.set(result.id,result);
        });
        return Array.from(byPiece.values());
      });
      await page.screenshot({path:info.outputPath(`m04-segment-labels-${width}.png`)});
      expect(labels.length).toBeGreaterThanOrEqual(5);
      expect(labels.every(label=>label.label?.endsWith("— изменить"))).toBe(true);
      expect(labels.filter(label=>!label.fits||!label.readable)).toEqual([]);
    } finally {await context.close();}
  });
}

for (const width of [320, 390, 393, 720, 1440]) {
  test(`M04 central summary stays inside the gold circle at ${width}px`, async ({browser,request,baseURL}, info) => {
    expect(process.env.BOOKER_RUNTIME_ENV).toBe("test");
    expect(process.env.BOOKER_DATABASE_URL).toMatch(/^sqlite:\/\/\/\/tmp\//);
    expect([new URL(API_BASE).hostname,new URL(baseURL!).hostname]).toEqual(["127.0.0.1","127.0.0.1"]);
    const user=await register(request,`m04-core-${width}-${Date.now()}@booker.test`,"M04 core labels");
    const org=await postJson<{id:string}>(request,"/orgs",user.token,{name:"M04 core labels",kind:"customer"});
    const webOrigin=new URL(baseURL!).origin,apiOrigin=new URL(API_BASE).origin;
    const context=await browser.newContext({baseURL,viewport:{width,height:width===320?720:width===390?844:width===720?960:900},
      hasTouch:true,reducedMotion:width===390?"reduce":"no-preference",serviceWorkers:"block",
      proxy:{server:"http://127.0.0.1:9",bypass:"127.0.0.1"}});
    try {
      await context.route(/^https?:\/\//,async route=>{
        const req=route.request(),url=new URL(req.url());
        if(url.origin===apiOrigin&&url.pathname==="/catalog/search") {
          const headers={"access-control-allow-origin":webOrigin,"access-control-allow-headers":"content-type,authorization,x-booker-org",
            "access-control-allow-methods":"GET,OPTIONS"};
          if(req.method()==="OPTIONS")return route.fulfill({status:204,headers});
          return route.fulfill({status:200,headers,contentType:"application/json",body:JSON.stringify({items:[
            {id:coreSummaryFixture.artistId,name:coreSummaryFixture.artistName,city:"Москва",category:"dj",media_url:"/design/puzzle-dj.png",open_slots:1,calendar_status:"open"},
          ],venues:[{id:coreSummaryFixture.venueId,name:coreSummaryFixture.venueName,city:"Москва",matching_halls:[
            {id:coreSummaryFixture.hallId,name:coreSummaryFixture.hallName,capacity:180},
          ]}]})});
        }
        if(url.origin===apiOrigin&&req.method()==="GET"&&url.pathname===`/artists/${coreSummaryFixture.artistId}`) {
          return route.fulfill({status:200,contentType:"application/json",body:JSON.stringify({id:coreSummaryFixture.artistId,name:coreSummaryFixture.artistName})});
        }
        if(url.origin===apiOrigin&&req.method()==="GET"&&url.pathname===`/venues/${coreSummaryFixture.venueId}`) {
          return route.fulfill({status:200,contentType:"application/json",body:JSON.stringify({id:coreSummaryFixture.venueId,name:coreSummaryFixture.venueName,
            halls:[{id:coreSummaryFixture.hallId,name:coreSummaryFixture.hallName,capacity:180}]})});
        }
        if(url.origin===apiOrigin&&req.method()==="POST") {
          if(url.pathname==="/analytics/events")return route.fulfill({status:204});
          throw new Error(`Unexpected M04 API write: ${url.pathname}`);
        }
        if(url.origin===apiOrigin||url.origin===webOrigin)return route.continue();
        if(url.hostname==="images.unsplash.com"&&req.resourceType()==="image")return route.fulfill({status:200,contentType:"image/svg+xml",
          body:'<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240"><rect width="320" height="240" fill="#d5c7b1"/></svg>'});
        return route.abort();
      });
      const page=await context.newPage();
      await injectSession(page,user.token,org.id);
      const day=new Date(Date.now()+7*86_400_000).toISOString().slice(0,10);
      const draft={title:"Частная вечеринка",kind:"Частная вечеринка",city:"Москва",date:day,startsAt:"19:00",endsAt:"23:00",guests:80,
        talentIds:[coreSummaryFixture.artistId],venueId:coreSummaryFixture.venueId,requirements:["Звук"],version:1,
        assemblyV5:{format:"private",date:Number(day.slice(-2)),dateISO:day,time:"19:00",city:"Москва",guests:80,
          artists:[coreSummaryFixture.artistId],venue:coreSummaryFixture.venueId,hall:coreSummaryFixture.hallName,hallId:coreSummaryFixture.hallId,
          rider:{matches:0,open:1,requirements:["Звук"]},budget:null}};
      await page.evaluate(value=>localStorage.setItem("booker.eventStudioMapDraft",JSON.stringify({draft:value,savedAt:new Date().toISOString()})),draft);
      await page.goto("/events/new");
      const core=page.locator("#m4 .m4-core");
      await expect(core.locator(".m4-core-t")).toHaveText("Частная вечеринка");
      const summary=`${coreSummaryFixture.artistName} · ${coreSummaryFixture.venueName} · ${coreSummaryFixture.hallName}`;
      await expect(core.locator(".m4-core-s .m4-sr")).toHaveText(summary);
      expect(await core.ariaSnapshot()).toContain(summary);
      await expect(core.locator(".m4-core-s-compact")).toHaveText("1 артист · зал");
      await expect(core.locator(".m4-core-s-compact")).toBeVisible();
      await expect(core.locator(".m4-core-n")).toHaveText("6 из 7");
      const measure=()=>core.evaluate(el=>{
        const coreBox=el.getBoundingClientRect(),ring=el.querySelector(".m4-ring-bg")!.getBoundingClientRect(),cx=ring.left+ring.width/2,cy=ring.top+ring.height/2,radius=Math.min(ring.width,ring.height)/2-1;
        const summarySelector=el.querySelector(".m4-core-warn")?".m4-core-warn .m4-core-s-compact":el.querySelector(".m4-core-s-compact")?".m4-core-s-compact":null;
        const selectors=[".m4-k",".m4-core-t",summarySelector,".m4-core-n",".m4-send"].filter((selector):selector is string=>!!selector&&!!el.querySelector(selector)&&getComputedStyle(el.querySelector(selector)!).display!=="none"&&getComputedStyle(el.querySelector(selector)!).clip==="auto");
        const labels=selectors.map(selector=>{
          const node=el.querySelector(selector)!;const range=document.createRange();range.selectNodeContents(node);
          const lines=Array.from(range.getClientRects()).map(r=>({left:r.left,top:r.top,right:r.right,bottom:r.bottom}));
          return {selector,display:getComputedStyle(node).display,lines,box:(()=>{const r=node.getBoundingClientRect();return {left:r.left,top:r.top,right:r.right,bottom:r.bottom}})()};
        });
        const cornerDistances=labels.flatMap(label=>label.lines).flatMap(rect=>[
          [rect.left,rect.top],[rect.right,rect.top],[rect.left,rect.bottom],[rect.right,rect.bottom],
        ].map(([x,y])=>Math.hypot(x-cx,y-cy)));
        const inside=Math.max(...cornerDistances)<=radius;
        const svg=el.closest("#m4")!.querySelector(".m4-svg") as SVGSVGElement;
        const corePath=svg.querySelector("clipPath#m4-c-core path") as SVGPathElement;
        const ringNode=el.querySelector(".m4-ring-fg") as SVGCircleElement,ringMatrix=ringNode.getScreenCTM()!;
        const outerRadius=Math.min(ring.width,ring.height)/2+parseFloat(getComputedStyle(ringNode).strokeWidth)*Math.hypot(ringMatrix.a,ringMatrix.b)/2;
        const svgInverse=(svg.querySelector(".m4-pc .m4-bob") as SVGGElement).getScreenCTM()!.inverse();
        const angles=Array.from({length:360},(_,i)=>i*Math.PI/180);
        const outsidePoint=(outsideAngle:number|undefined)=>{
          if(outsideAngle===undefined)return null;
          const point=new DOMPoint(cx+outerRadius*Math.cos(outsideAngle),cy+outerRadius*Math.sin(outsideAngle)).matrixTransform(svgInverse);
          return {x:point.x,y:point.y,centerX:360,centerY:305,distance:Math.hypot(point.x-360,point.y-305)};
        };
        const outsideAngle=angles.find(angle=>{
          const point=new DOMPoint(cx+outerRadius*Math.cos(angle),cy+outerRadius*Math.sin(angle)).matrixTransform(svgInverse);
          return !corePath.isPointInFill(point);
        });
        const ringInsidePuzzleCore=outsideAngle===undefined;
        const overlap=(a:{left:number;top:number;right:number;bottom:number},b:{left:number;top:number;right:number;bottom:number})=>
          a.left<b.right-1&&a.right>b.left+1&&a.top<b.bottom-1&&a.bottom>b.top+1;
        const readyButton=el.querySelector<HTMLButtonElement>(".m4-send");
        const buttonBox=readyButton?.getBoundingClientRect();
        const buttonHit=readyButton&&buttonBox ? readyButton.contains(document.elementFromPoint(buttonBox.x+buttonBox.width/2,buttonBox.y+buttonBox.height/2)) : null;
        return {centered:Math.abs(cx-innerWidth/2)<=1,buttonHit,buttonWidth:buttonBox?.width??null,mainScrollX:el.closest(".m4-main")?.scrollLeft,width:coreBox.width,height:coreBox.height,ring:{cx,cy,radius,maxLabelDistance:Math.max(...cornerDistances),ringInsidePuzzleCore,outsideAngle:outsideAngle===undefined?null:outsideAngle,outsidePoint:outsidePoint(outsideAngle),corePathBox:(()=>{const b=corePath.getBBox();return {x:b.x,y:b.y,width:b.width,height:b.height};})()},inside,labels,overlaps:labels.some((a,i)=>labels.slice(i+1).some(b=>overlap(a.box,b.box))),documentWidth:document.documentElement.scrollWidth};
      });
      const geometry=await measure();
      console.log(JSON.stringify({width,geometry}));
      await page.screenshot({path:info.outputPath(`core-summary-${width}.png`)});
      expect(geometry.documentWidth).toBe(width);
      expect(geometry.centered).toBe(true);
      expect(geometry.labels.every(label=>label.display!=="none"&&label.lines.length>0)).toBe(true);
      expect(geometry.inside).toBe(true);
      expect(geometry.ring.ringInsidePuzzleCore).toBe(true);
      expect(geometry.overlaps).toBe(false);
      // Edit through the current app instance, never overwrite its storage
      // while the debounced autosave from the previous draft may still run.
      const savedDraft=()=>page.evaluate(()=>{
        const raw=localStorage.getItem("booker.eventStudioMapDraft");
        if(!raw)return null;
        const saved=JSON.parse(raw).draft;
        return {version:saved.version,guests:saved.guests,visualGuests:saved.assemblyV5?.guests,
          hallId:saved.assemblyV5?.hallId,venueId:saved.venueId,visualVenue:saved.assemblyV5?.venue,
          date:saved.date,visualDate:saved.assemblyV5?.dateISO,visualBudget:saved.assemblyV5?.budget??null};
      });
      const expectedState=(guests:number,budget:number|null)=>({guests,visualGuests:guests,
        hallId:coreSummaryFixture.hallId,venueId:coreSummaryFixture.venueId,visualVenue:coreSummaryFixture.venueId,
        date:day,visualDate:day,visualBudget:budget});
      const savedStatus=page.getByText("сохранено на этом устройстве",{exact:true});
      await expect.poll(savedDraft).toMatchObject(expectedState(80,null));
      await expect(savedStatus).toBeVisible();
      const originalVersion=(await savedDraft())!.version;
      const params=page.getByRole("navigation",{name:"Части события"});
      const changeNumber=async(name:RegExp,value:string)=>{
        await params.getByRole("button",{name}).click();
        await page.locator(".m4-sub input[type=number]").fill(value);
        await page.locator(".m4-sub").getByRole("button",{name:"Выбрать"}).click();
      };
      await changeNumber(/Гости/,"200");
      await expect(core.locator(".m4-core-warn .m4-sr")).toHaveText("проверьте: зал на 180 — гостей 200");
      await expect.poll(savedDraft).toMatchObject(expectedState(200,null));
      await expect(savedStatus).toBeVisible();
      const warningVersion=(await savedDraft())!.version;
      expect(warningVersion).toBeGreaterThan(originalVersion);
      await page.reload();
      await expect(core.locator(".m4-core-warn .m4-sr")).toHaveText("проверьте: зал на 180 — гостей 200");
      await expect.poll(savedDraft).toMatchObject({version:warningVersion,...expectedState(200,null)});
      await expect(core.locator(".m4-core-warn .m4-core-s-compact")).toHaveText("200/180 мест");
      await expect(core.locator(".m4-core-warn .m4-core-s-compact")).toBeVisible();
      const warningGeometry=await measure();
      console.log(JSON.stringify({width, warningGeometry}));
      await page.screenshot({path:info.outputPath(`core-warning-${width}.png`)});
      expect(warningGeometry.ring.ringInsidePuzzleCore).toBe(true);
      expect(warningGeometry.inside).toBe(true);
      expect(warningGeometry.overlaps).toBe(false);
      await changeNumber(/Бюджет/,"50000");
      await expect.poll(savedDraft).toMatchObject(expectedState(200,50_000));
      await expect(savedStatus).toBeVisible();
      const readyVersion=(await savedDraft())!.version;
      expect(readyVersion).toBeGreaterThan(warningVersion);
      await page.reload();
      await expect.poll(savedDraft).toMatchObject({version:readyVersion,...expectedState(200,50_000)});
      await expect(core.locator(".m4-send")).toBeVisible();
      await expect(core.locator(".m4-core-warn")).toBeVisible({timeout:15000});
      await expect(core.locator(".m4-core-warn .m4-sr")).toHaveText("проверьте: зал на 180 — гостей 200");
      expect(await core.ariaSnapshot()).toContain("проверьте: зал на 180 — гостей 200");
      await expect(core.locator(".m4-core-warn .m4-core-s-compact")).toHaveText("Мало мест");
      await expect(core.locator(".m4-send")).toHaveAccessibleName(/^Отправить/);
      await expect.poll(async()=>{
        const g=await measure();
        return {inside:g.inside, overlap:g.overlaps, ring:g.ring.ringInsidePuzzleCore, centered:g.centered, buttonHit:g.buttonHit};
      }).toEqual({inside:true, overlap:false, ring:true, centered:true, buttonHit:true});
      const readyGeometry=await measure();
      console.log(JSON.stringify({width,readyGeometry}));
      await page.screenshot({path:info.outputPath(`core-ready-${width}.png`)});
      expect(readyGeometry.ring.ringInsidePuzzleCore).toBe(true);
      expect(readyGeometry.inside).toBe(true);
      expect(readyGeometry.overlaps).toBe(false);
      expect(readyGeometry.centered).toBe(true);
      expect(readyGeometry.buttonHit).toBe(true);
      expect(readyGeometry.buttonWidth).toBeLessThan(2*(readyGeometry.ring.radius+1));
      await core.locator(".m4-send").focus();
      await expect(core.locator(".m4-send")).toBeFocused();
      expect((await measure()).centered).toBe(true);
    } finally {await context.close();}
  });
}
