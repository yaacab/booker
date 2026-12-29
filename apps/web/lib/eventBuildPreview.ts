import { CATEGORY, PILOT_CITIES } from "./copy";

export type Pin = {resource_id:string; hall_id?:string};
export type PreviewRoleForm = {slot:string;category:string;required:boolean;pin?:Pin};
export type PreviewForm = {
 city:string;startDate:string;startTime:string;endDate:string;endTime:string;guests:string;budget:string;
 roles:PreviewRoleForm[];requiresAssembly:boolean;requiresEquipment:boolean;
};
type Role = {slot:string;resource_type:"artist"|"venue";category?:string;required:boolean;pin?:Pin};
export type PreviewInput = {
 city:string;starts_at:string;ends_at:string;guest_count:number;budget_rub:number;roles:Role[];
 requires_assembly:boolean;requires_equipment:boolean;
};
export type BuildItem = {slot:string;resource_type:"artist"|"venue";resource_id:string;hall_id:string|null;from_rub:number|null};
export type Variant = {tier:"economy"|"optimal"|"premium";compatibility:"match"|"unknown";
 known_floor_rub:number|null;unknown_cost_count:number;items:BuildItem[]};
export type PreviewResponse = {status:"preview"|"incomplete"|"insufficient_data";note:string;variants:Variant[]};
const record=(x:unknown):x is Record<string,unknown>=>x!==null&&typeof x==="object"&&!Array.isArray(x);
const id=(x:unknown):x is string=>typeof x==="string"&&/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(x);
const positive=(x:unknown):x is number=>typeof x==="number"&&Number.isSafeInteger(x)&&x>0&&x<=2147483647;
const amount=(x:unknown):x is number|null=>x===null||positive(x);
const name=(x:unknown):x is string=>typeof x==="string"&&x.trim().length>0&&x.length<=300;
function number(text:string):number|null{
 if(!/^[1-9]\d{0,9}$/.test(text)) return null;
 const n=Number(text);
 return positive(n)?n:null;
}
function timestamp(d:string,t:string):string|null {
 if(!/^\d{4}-\d{2}-\d{2}$/.test(d)||!/^([01]\d|2[0-3]):[0-5]\d$/.test(t))return null;
 const text=`${d}T${t}:00+03:00`, ms=Date.parse(text);
 if(!Number.isFinite(ms)||new Date(ms+3*3600000).toISOString().slice(0,16)!==`${d}T${t}`)return null;
 return text;
}
export function makePreviewInput(form:PreviewForm,now=Date.now()):PreviewInput|null {
 const starts=timestamp(form.startDate,form.startTime),ends=timestamp(form.endDate,form.endTime);
 const guests=number(form.guests),budget=number(form.budget);
 if(!starts||!ends||Date.parse(starts)<=now||Date.parse(ends)<=Date.parse(starts)
    ||Date.parse(ends)-Date.parse(starts)>24*3600000||Date.parse(ends)>now+366*86400000||!guests||!budget
    ||!PILOT_CITIES.some(c=>c===form.city)||form.roles.length<1||form.roles.length>4
    ||typeof form.requiresAssembly!=="boolean"||typeof form.requiresEquipment!=="boolean"
    ||!form.roles.some(r=>r.required===true)) return null;
 const slots=new Set<string>(),pinned=new Set<string>();
 const roles:Role[]=[];
 for(const r of form.roles){
   if(!id(r.slot)||slots.has(r.slot)||!Object.hasOwn(CATEGORY,r.category)||typeof r.required!=="boolean")return null;
   slots.add(r.slot);
   const resource_type=r.category==="venue"?"venue":"artist";
   const role:Role={slot:r.slot,resource_type,required:r.required,...(resource_type==="artist"?{category:r.category}:{})};
   if(r.pin){
     if(!id(r.pin.resource_id)||(resource_type==="venue"?!id(r.pin.hall_id):r.pin.hall_id!=null)
       ||pinned.has(resource_type+":"+r.pin.resource_id))return null;
     pinned.add(resource_type+":"+r.pin.resource_id);
     role.pin={resource_id:r.pin.resource_id,...(resource_type==="venue"?{hall_id:r.pin.hall_id}:{})};
   }
   roles.push(role);
 }
 if(roles.filter(r=>r.resource_type==="artist").length>3||roles.filter(r=>r.resource_type==="venue").length>1)return null;
 return {city:form.city,starts_at:starts,ends_at:ends,guest_count:guests,budget_rub:budget,roles,requires_assembly:form.requiresAssembly,requires_equipment:form.requiresEquipment};
}
export function canPreview(me:unknown, org:string|null):boolean {
 if(!org||!record(me)||me.active_organization_id!==org||!Array.isArray(me.organizations))return false;
 const match=me.organizations.filter(o=>record(o)&&o.id===org);
 return match.length===1&&match[0].kind==="customer"&&["owner","admin","manager"].includes(match[0].role);
}
export function readPreviewResponse(value:unknown,input:PreviewInput):PreviewResponse|null {
 if(!record(value)||!["preview","incomplete","insufficient_data"].includes(String(value.status))||typeof value.note!=="string"
   ||!Array.isArray(value.variants)||value.variants.length>3)return null;
 if((value.status==="preview"&&!value.variants.length)||(value.status==="insufficient_data"&&value.variants.length))return null;
 const roles=new Map(input.roles.map(r=>[r.slot,r])), required=input.roles.filter(r=>r.required||r.pin).map(r=>r.slot);
 const variants:Variant[]=[], tiers=new Set<string>(), compositions=new Set<string>();
 for(const v of value.variants){
  if(!record(v)||!["economy","optimal","premium"].includes(String(v.tier))||tiers.has(String(v.tier))
    ||!["match","unknown"].includes(String(v.compatibility))||!amount(v.known_floor_rub)
    ||typeof v.unknown_cost_count!=="number"||!Number.isSafeInteger(v.unknown_cost_count)||v.unknown_cost_count<0
    ||!Array.isArray(v.items)||!v.items.length||v.items.length>input.roles.length)return null;
  const items:BuildItem[]=[],seen=new Set<string>(),suppliers=new Set<string>();
  for(const item of v.items){
   if(!record(item)||!id(item.slot)||seen.has(item.slot)||!id(item.resource_id)||!amount(item.from_rub))return null;
   const role=roles.get(item.slot);
   if(!role||item.resource_type!==role.resource_type||
      (role.resource_type==="venue"?(!id(item.hall_id)||item.from_rub!==null):item.hall_id!==null)||
      suppliers.has(role.resource_type+":"+item.resource_id)||
      (role.pin&&(item.resource_id!==role.pin.resource_id||item.hall_id!==(role.pin.hall_id??null))))return null;
   seen.add(item.slot);suppliers.add(role.resource_type+":"+item.resource_id);
   items.push({slot:item.slot,resource_type:role.resource_type,resource_id:item.resource_id,hall_id:item.hall_id as string|null,from_rub:item.from_rub});
  }
  if(!required.every(slot=>seen.has(slot)))return null;
  const known=items.filter(i=>i.from_rub!==null).reduce((sum,i)=>sum+i.from_rub!,0);
  if((known||null)!==v.known_floor_rub||items.filter(i=>i.from_rub===null).length!==v.unknown_cost_count||known>input.budget_rub)return null;
  const composition=JSON.stringify(items.map(i=>[i.slot,i.resource_type,i.resource_id,i.hall_id]).sort());
  if(compositions.has(composition))return null;
  if(!variants.length&&v.tier!=="economy")return null;
  if(variants.length&&variants[variants.length-1].tier==="premium")return null;
  if(v.tier==="premium"){
   const baseline=variants.find(i=>i.tier==="optimal")??variants[0];
   if(v.compatibility!=="match"||!baseline||items.length<=baseline.items.length||
      !baseline.items.every(i=>items.some(j=>JSON.stringify(i)===JSON.stringify(j)))||
      v.unknown_cost_count>baseline.unknown_cost_count)return null;
  } else if(items.some(i=>!required.includes(i.slot)))return null;
  if(v.tier==="optimal"&&variants[0]&&!(v.compatibility==="match"&&variants[0].compatibility==="unknown"||
    v.compatibility===variants[0].compatibility&&v.unknown_cost_count<variants[0].unknown_cost_count))return null;
  tiers.add(String(v.tier));compositions.add(composition);
  variants.push({tier:v.tier as Variant["tier"],compatibility:v.compatibility as Variant["compatibility"],known_floor_rub:v.known_floor_rub,unknown_cost_count:v.unknown_cost_count,items});
 }
 return {status:value.status as PreviewResponse["status"],note:value.note,variants};
}
export function readPublicBuildItem(item:BuildItem,input:PreviewInput,value:unknown):{name:string;hallName:string|null}|null {
 if(!record(value)||value.id!==item.resource_id||value.city!==input.city||!name(value.name))return null;
 const role=input.roles.find(r=>r.slot===item.slot);
 if(!role||role.resource_type!==item.resource_type)return null;
 if(item.resource_type==="artist"){
  if(value.category!==role.category||item.hall_id!==null||!Array.isArray(value.tariffs))return null;
  // The endpoint computes exact-duration references. The anonymous profile
  // tariff projection omits hours, so a cheaper different-duration tariff is
  // not a contradiction, and unknown must stay unknown. A known snapshot
  // amount must still appear in the current public list or the variant is stale.
  if(item.from_rub!==null&&!value.tariffs.some(t=>record(t)&&t.honorarium_rub===item.from_rub))return null;
  return {name:value.name,hallName:null};
 }
 if(item.from_rub!==null||!id(item.hall_id)||!Array.isArray(value.halls))return null;
 const halls=value.halls.filter(h=>record(h)&&h.id===item.hall_id);
 if(halls.length!==1||!name(halls[0].name))return null;
 const capacity=halls[0].capacity;
 if(capacity!=null&&(!positive(capacity)||capacity<input.guest_count))return null;
 return {name:value.name,hallName:halls[0].name};
}
