import { SUPABASE_PUBLISHABLE_KEY as KEY } from "./publisher-config.js?v=publisher-20261225-1";
const URL_BASE="https://siagiqpnozynunfeavcv.supabase.co";
const $=id=>document.getElementById(id);
const els={login:$("login"),app:$("app"),loginError:$("login-error"),msg:$("app-message")};
let token=null, pendingApproval=null, snapshot=null, busy=false;
const format=new Intl.DateTimeFormat("fa-IR",{dateStyle:"medium",timeStyle:"medium",timeZone:"Asia/Tehran"});
const dateText=s=>{const d=new Date(s);return Number.isFinite(d.getTime())?format.format(d)+" (تهران)":String(s??"");};
function make(tag,text,cls){const e=document.createElement(tag);if(text!==undefined)e.textContent=String(text);if(cls)e.className=cls;return e;}
function add(parent,tag,text,cls){const e=make(tag,text,cls);parent.append(e);return e;}
function message(text,kind="error"){els.msg.textContent=text;els.msg.className=kind;els.msg.hidden=!text;}
function loginError(text){els.loginError.textContent=text;els.loginError.hidden=!text;}
function validPublicKey(key){
 if(typeof key!=="string")return false;
 if(/^sb_publishable_[A-Za-z0-9_-]+$/.test(key))return true;
 try{const chunks=key.split(".");if(chunks.length!==3)return false;let p=chunks[1].replace(/-/g,"+").replace(/_/g,"/");p=p.padEnd(Math.ceil(p.length/4)*4,"=");return JSON.parse(atob(p)).role==="anon";}catch{return false;}
}
const configured=validPublicKey(KEY)&&window.top===window.self;
$("config-warning").hidden=configured;$("login-button").disabled=!configured;
function clearPrivate(){token=null;pendingApproval=null;snapshot=null;els.app.hidden=true;els.login.hidden=false;for(const id of ["accounts","drafts","versions","jobs","draft-select","account-select","approval-preview"])$(id).replaceChildren();$("caption").value="";$("draft-title").value="";$("email").value="";$("password").value="";$("scheduled").value="";$("deadline").value="";$("timing-preview").textContent="";if($("approval-modal").open)$("approval-modal").close();}
async function api(path,options={}){
 if(!configured)throw new Error("not configured");
 const headers={apikey:KEY,Accept:"application/json",...(options.headers??{})};
 if(token&&options.noAuth!==true)headers.Authorization="Bearer "+token;
 if(options.body!==undefined)headers["Content-Type"]="application/json";
 const response=await fetch(URL_BASE+path,{method:options.method??"GET",headers,body:options.body===undefined?undefined:JSON.stringify(options.body),credentials:"omit",cache:"no-store",redirect:"error",signal:AbortSignal.timeout(15000)});
 if(!response.ok){if(response.status===401&&token){clearPrivate();loginError("نشست پایان یافته است؛ دوباره وارد شوید.");}throw new Error("request failed");}
 const text=await response.text();
 return text?JSON.parse(text):null;
}
async function logout(){
 try{if(token)await api("/auth/v1/logout?scope=local",{method:"POST"});}catch{}
 clearPrivate();loginError("");
}
async function assertOwner(){
 const session=token;if(!session)throw new Error("not authenticated");
 const owner=await api("/rest/v1/rpc/publisher_owner_status",{method:"POST",body:{}});
 if(token!==session)throw new Error("session changed");
 if(owner!==true){try{await api("/auth/v1/logout?scope=local",{method:"POST"});}catch{}if(token===session)clearPrivate();loginError("دسترسی مالک معتبر نیست؛ دوباره وارد شوید.");throw new Error("not owner");}
}
$("login-form").addEventListener("submit",async ev=>{
 ev.preventDefault();if(!configured||busy)return;busy=true;$("login-button").disabled=true;loginError("");
 const email=$("email").value.trim(),password=$("password").value;$("password").value="";
 try{
  const result=await api("/auth/v1/token?grant_type=password",{method:"POST",noAuth:true,body:{email,password}});
  if(typeof result?.access_token!=="string")throw new Error("no session");
  token=result.access_token;
  await assertOwner();
  els.login.hidden=true;els.app.hidden=false;
  await refresh();
 }catch{try{if(token)await api("/auth/v1/logout?scope=local",{method:"POST"});}catch{}clearPrivate();loginError("ورود یا دسترسی مالک تأیید نشد.");}
 finally{busy=false;$("login-button").disabled=!configured;}
});
$("logout").addEventListener("click",logout);
window.addEventListener("pagehide",clearPrivate);
window.addEventListener("pageshow",e=>{if(e.persisted)clearPrivate();});
function table(name,sort){return api("/rest/v1/"+name+"?select=*&order="+sort);}
async function refresh(){
 const session=token;await assertOwner();
 const [accounts,drafts,versions,approvals,jobs,revocations]=await Promise.all([
  table("publisher_accounts","connected_at.desc"),table("publisher_drafts","created_at.desc"),table("publisher_versions","created_at.desc"),
  table("publisher_approvals","approved_at.desc"),table("publisher_jobs","created_at.desc"),table("publisher_revocations","revoked_at.desc")
 ]);
 if(![accounts,drafts,versions,approvals,jobs,revocations].every(Array.isArray))throw new Error("invalid result");
 if(!session||token!==session)throw new Error("session ended or changed");
 snapshot={accounts,drafts,versions,approvals,jobs,revocations};render();
}
$("refresh").addEventListener("click",async()=>{try{await refresh();message("داده‌ها تازه‌سازی شدند.","success");}catch{message("تازه‌سازی امن ممکن نیست.");}});
function selectOptions(node,rows,field){const old=node.value;node.replaceChildren();for(const item of rows){const o=make("option",field(item));o.value=item.id;node.append(o);}if(rows.some(x=>x.id===old))node.value=old;node.disabled=!rows.length;}
function versionCard(parent,v){
 add(parent,"h3","نسخه "+v.version+" · "+(snapshot.drafts.find(x=>x.id===v.draft_id)?.title??"پیش‌نویس"));
 add(parent,"div",v.caption,"caption").dir="auto";
 add(parent,"p","حساب مقصد: "+v.destination_urn,"mono");
 add(parent,"p","زمان از: "+dateText(v.scheduled_at)+" | پایان: "+dateText(v.publish_before),"info");
 add(parent,"p",v.scheduled_at+" → "+v.publish_before,"mono");
 if(v.media_sha256)add(parent,"p","رسانه تأییدشده: "+v.media_sha256,"mono");else add(parent,"p","رسانه: ندارد (متنی)","info");
 add(parent,"p","SHA-256: "+v.review_digest,"mono");
}
function render(){
 const d=snapshot;
 const accounts=$("accounts");accounts.replaceChildren();
 if(!d.accounts.length)add(accounts,"p","هنوز حساب احرازشده‌ای متصل نشده است.","info");
 for(const a of d.accounts){const card=add(accounts,"article",undefined,"item");add(card,"h3",a.display_name);add(card,"p",a.destination_urn,"mono");add(card,"p",(a.status==="connected"?"متصل":"قطع")+" · اعتبار تا "+dateText(a.token_expires_at),"info");}
 const drafts=$("drafts");drafts.replaceChildren();if(!d.drafts.length)add(drafts,"p","پیش‌نویسی ثبت نشده است.","info");for(const p of d.drafts){const card=add(drafts,"article",undefined,"item");add(card,"strong",p.title);add(card,"p",dateText(p.created_at),"info");}
 selectOptions($("draft-select"),d.drafts,p=>p.title);
 selectOptions($("account-select"),d.accounts.filter(a=>a.status==="connected"&&Date.parse(a.token_expires_at)>Date.now()),a=>a.display_name+" ("+a.destination_urn+")");
 $("version-submit").disabled=$("draft-select").disabled||$("account-select").disabled;
 const versions=$("versions");versions.replaceChildren();
 if(!d.versions.length)add(versions,"p","هنوز نسخه‌ای برای بازبینی ثبت نشده است.","info");
 const latest=new Map();for(const v of d.versions){if(!latest.has(v.draft_id)||v.version>latest.get(v.draft_id).version)latest.set(v.draft_id,v);}
 for(const v of d.versions){
  const card=add(versions,"article",undefined,"item");versionCard(card,v);
  const approval=d.approvals.find(a=>a.version_id===v.id);
  const revoked=approval&&d.revocations.some(r=>r.approval_id===approval.id);
  const tags=add(card,"div",undefined,"row");
  if(approval)add(tags,"span",revoked?"لغو شده":"تأیید دقیق ثبت شده — اجرا غیرفعال","tag");
  else if(latest.get(v.draft_id)?.id===v.id&&Date.parse(v.scheduled_at)>Date.now()){
   const b=add(tags,"button","بازبینی و تأیید همین نسخه");b.type="button";b.addEventListener("click",()=>review(v));
  }else add(tags,"span","نسخهٔ قدیمی یا زمان گذشته","tag");
  if(approval&&!revoked){const r=add(tags,"button","لغو تأیید","danger");r.type="button";r.addEventListener("click",()=>revoke(approval.id));}
 }
 const jobs=$("jobs");jobs.replaceChildren();
 if(!d.jobs.length)add(jobs,"p","صف خالی است.","info");
 for(const j of d.jobs){const card=add(jobs,"article",undefined,"item");const v=d.versions.find(x=>x.id===j.version_id);add(card,"strong",(d.drafts.find(x=>x.id===j.draft_id)?.title??"پیش‌نویس")+" · نسخه "+(v?.version??""));
 add(card,"p","در بازهٔ "+dateText(j.run_at)+" تا "+dateText(j.deadline),"info");add(card,"span",j.state==="held"?"held — منتظر فعال‌سازی اجرا":"لغو شده","tag "+j.state);add(card,"p",j.note,"info");}
}
async function create(tableName,body){await assertOwner();return api("/rest/v1/"+tableName,{method:"POST",headers:{Prefer:"return=minimal"},body});}
$("draft-form").addEventListener("submit",async e=>{e.preventDefault();try{await create("publisher_drafts",{title:$("draft-title").value.trim()});$("draft-title").value="";await refresh();message("پیش‌نویس ثبت شد.","success");}catch{message("پیش‌نویس ثبت نشد.");}});
function timing(){
 const a=new Date($("scheduled").value),b=new Date($("deadline").value);
 if(!Number.isFinite(a.getTime())||!Number.isFinite(b.getTime()))return null;
 return {scheduled_at:a.toISOString(),publish_before:b.toISOString(),start:a.getTime(),end:b.getTime()};
}
function showTiming(){const t=timing();$("timing-preview").textContent=t?"UTC: "+t.scheduled_at+" → "+t.publish_before+" · "+Intl.DateTimeFormat().resolvedOptions().timeZone:"";}
$("scheduled").addEventListener("change",showTiming);$("deadline").addEventListener("change",showTiming);
$("version-form").addEventListener("submit",async e=>{
 e.preventDefault();const t=timing();
 if(!t||t.start<=Date.now()||t.end<=t.start||t.end-t.start>86400000){message("زمان آینده و مهلت حداکثر ۲۴ ساعت را مشخص کنید.");return;}
 try{await create("publisher_versions",{draft_id:$("draft-select").value,account_id:$("account-select").value,caption:$("caption").value,scheduled_at:t.scheduled_at,publish_before:t.publish_before});
 $("caption").value="";await refresh();message("نسخهٔ تغییرناپذیر ثبت شد؛ هنوز تأیید یا انتشار نشده است.","success");}catch{message("نسخه ثبت نشد. حساب مقصد و زمان را بررسی کنید.");}
});
function review(v){
 pendingApproval={id:v.id,digest:v.review_digest};$("approval-preview").replaceChildren();versionCard($("approval-preview"),v);$("approval-check").checked=false;$("confirm-approval").disabled=true;$("approval-modal").showModal();
}
$("approval-check").addEventListener("change",()=>{$("confirm-approval").disabled=!$("approval-check").checked;});
$("cancel-approval").addEventListener("click",()=>{$("approval-modal").close();pendingApproval=null;});
$("approval-modal").addEventListener("close",()=>{pendingApproval=null;});
$("confirm-approval").addEventListener("click",async()=>{
 const current=pendingApproval;if(!current||!$("approval-check").checked)return;
 $("confirm-approval").disabled=true;
 try{await create("publisher_approvals",{version_id:current.id,review_digest:current.digest});$("approval-modal").close();await refresh();message("تأیید دقیق ثبت شد؛ انتشار واقعی غیرفعال است.","success");}
 catch{$("approval-modal").close();message("تأیید ثبت نشد؛ نسخه یا دسترسی را تازه‌سازی کنید.");}
});
async function revoke(id){if(!window.confirm("تأیید این نسخه لغو شود؟"))return;try{await create("publisher_revocations",{approval_id:id,reason:"لغو توسط مالک"});await refresh();message("تأیید لغو و کار نگه‌داشته‌شده لغو شد.","success");}catch{message("لغو تأیید انجام نشد.");}}
$("connect-linkedin").addEventListener("click",async()=>{
 try{
  await assertOwner();const result=await api("/functions/v1/linkedin-oauth-start",{method:"POST",body:{}});
  const href=new URL(result?.authorizationUrl);
  if(href.origin!=="https://www.linkedin.com"||href.pathname!=="/oauth/v2/authorization"||href.username||href.password)throw new Error("Unexpected authorization URL");
  location.assign(href.href);
 }catch{message("اتصال هنوز آماده نیست؛ تنظیم حساب مالک و Secretهای پروژه را بررسی کنید.");}
});
