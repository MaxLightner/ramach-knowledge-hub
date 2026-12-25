import { SUPABASE_PUBLISHABLE_KEY as KEY } from "./publisher-config.js?v=publisher-20261225-2";
const URL_BASE="https://siagiqpnozynunfeavcv.supabase.co";
const $=id=>document.getElementById(id);
const els={login:$("login"),app:$("app"),loginError:$("login-error"),msg:$("app-message")};
let token=null, sessionExpiry=0, expiryTimer=null, pendingApproval=null, pendingPublication=null, snapshot=null, busy=false;
const SESSION_KEY="ramach.publisher.owner.access.v2";
const RETENTION_MS=15*60*1000;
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

function jwtExpiry(session){
 try{const parts=session.split(".");if(parts.length!==3)return 0;let p=parts[1].replace(/-/g,"+").replace(/_/g,"/");p=p.padEnd(Math.ceil(p.length/4)*4,"=");const payload=JSON.parse(atob(p));return Number.isSafeInteger(payload.exp)?payload.exp*1000:0;}catch{return 0;}
}
function removeSaved(){try{sessionStorage.removeItem(SESSION_KEY);}catch{}}
function saveVerifiedSession(){
 if(!token||sessionExpiry<=Date.now())return;
 // Only confirmed owner's short-retention access JWT; NEVER the refresh token or password.
 // Same tab/origin only; actual JWT expiry bounds local retention.
 try{sessionStorage.setItem(SESSION_KEY,JSON.stringify({accessToken:token,expiresAt:sessionExpiry}));}catch{}
}
function prepareSession(access,storedExpiry){
 const actual=jwtExpiry(access);const now=Date.now();
 if(actual<=now||typeof access!=="string")throw Error("Invalid session expiration");
 token=access;sessionExpiry=Math.min(actual,now+RETENTION_MS,storedExpiry??Infinity);
 if(sessionExpiry<=now)throw Error("Expired session");
}
function scheduleExpiry(){
 if(expiryTimer!==null)clearTimeout(expiryTimer);
 expiryTimer=setTimeout(()=>{clearPrivate();loginError("نشست کوتاه‌مدت پایان یافت؛ دوباره وارد شوید.");},Math.max(0,sessionExpiry-Date.now()));
}
function clearPrivate(preserveSaved=false){
 if(!preserveSaved)removeSaved();
 if(expiryTimer!==null)clearTimeout(expiryTimer);
 expiryTimer=null;token=null;sessionExpiry=0;pendingApproval=null;pendingPublication=null;snapshot=null;els.app.hidden=true;els.login.hidden=false;
 for(const id of ["accounts","drafts","versions","jobs","video-jobs","draft-select","account-select","approval-preview","publication-preview","oauth-link"])$(id).replaceChildren();
 $("caption").value="";$("draft-title").value="";$("email").value="";$("password").value="";$("scheduled").value="";$("deadline").value="";$("timing-preview").textContent="";
 if($("approval-modal").open)$("approval-modal").close();if($("publication-modal").open)$("publication-modal").close();
}
async function restoreVerifiedSession(){
 if(!configured||busy)return;
 let saved;try{saved=JSON.parse(sessionStorage.getItem(SESSION_KEY)??"null");}catch{removeSaved();return;}
 const now=Date.now();
 if(!saved||typeof saved.accessToken!=="string"||!Number.isFinite(saved.expiresAt)||saved.expiresAt<=now||saved.expiresAt>now+RETENTION_MS||saved.expiresAt>jwtExpiry(saved.accessToken)){removeSaved();return;}
 busy=true;$("login-button").disabled=true;
 try{
  prepareSession(saved.accessToken,saved.expiresAt);
  const user=await api("/auth/v1/user");if(!user?.id||!user.email_confirmed_at)throw Error("Unverified account");
  await assertOwner();scheduleExpiry();els.login.hidden=true;els.app.hidden=false;await refresh();
 }catch{clearPrivate();loginError("نشست قبلی اعتبار ندارد؛ دوباره وارد شوید.");}
 finally{busy=false;$("login-button").disabled=!configured;}
}
async function api(path,options={}){
 if(!configured)throw new Error("not configured");
 if(token&&sessionExpiry<=Date.now()){clearPrivate();loginError("نشست کوتاه‌مدت پایان یافته است.");throw Error("Session expired");}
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
  prepareSession(result.access_token);
  await assertOwner();saveVerifiedSession();scheduleExpiry();
  els.login.hidden=true;els.app.hidden=false;
  await refresh();
 }catch{try{if(token)await api("/auth/v1/logout?scope=local",{method:"POST"});}catch{}clearPrivate();loginError("ورود یا دسترسی مالک تأیید نشد.");}
 finally{busy=false;$("login-button").disabled=!configured;}
});
$("logout").addEventListener("click",logout);
window.addEventListener("pagehide",()=>clearPrivate(true));
window.addEventListener("pageshow",e=>{if(e.persisted)restoreVerifiedSession();});
$("hub-back").addEventListener("click",()=>clearPrivate());
function table(name,sort){return api("/rest/v1/"+name+"?select=*&order="+sort);}
async function refresh(){
 const session=token;await assertOwner();
 const [accounts,drafts,versions,approvals,jobs,revocations,publicationAuthorizations,schedulerEnabled,videoJobs]=await Promise.all([
  table("publisher_accounts","connected_at.desc"),table("publisher_drafts","created_at.desc"),table("publisher_versions","created_at.desc"),
  table("publisher_approvals","approved_at.desc"),table("publisher_jobs","created_at.desc"),table("publisher_revocations","revoked_at.desc"),table("publisher_publication_authorizations","authorized_at.desc"),api("/rest/v1/rpc/publisher_scheduler_status",{method:"POST",body:{}}),table("publisher_video_jobs","approved_at.desc").catch(()=>null)
 ]);
 if(![accounts,drafts,versions,approvals,jobs,revocations,publicationAuthorizations].every(Array.isArray)||typeof schedulerEnabled!=="boolean")throw new Error("invalid result");
 if(!session||token!==session)throw new Error("session ended or changed");
 snapshot={accounts,drafts,versions,approvals,jobs,revocations,publicationAuthorizations,schedulerEnabled,videoJobs};render();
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
 $("scheduler-status").textContent=d.schedulerEnabled?"زمان‌بندی خودکار روشن است: فقط نسخهٔ متنی با اجازهٔ جداگانهٔ انتشار عمومی در زمان دقیق ارسال می‌شود.":"زمان‌بندی خودکار در حال حاضر متوقف است؛ هیچ تأیید بررسی‌ای به‌تنهایی منتشر نمی‌شود.";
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
  if(approval){
   const authorization=d.publicationAuthorizations.find(x=>x.approval_id===approval.id);
   const job=d.jobs.find(x=>x.approval_id===approval.id);
   add(tags,"span",revoked?"تأیید لغو شده":authorization?"اجازهٔ انتشار جداگانه ثبت شده":"تأیید بازبینی؛ هنوز مجوز انتشار نیست","tag");
   if(!revoked&&!authorization&&job?.state==="held"&&latest.get(v.draft_id)?.id===v.id&&d.schedulerEnabled&&!v.media_id&&!v.media_sha256&&Date.parse(v.scheduled_at)>Date.now()+30000&&Date.parse(v.publish_before)-Date.parse(v.scheduled_at)>=120000){
    const b=add(tags,"button","زمان‌بندی انتشار عمومی همین نسخه");b.type="button";b.addEventListener("click",()=>reviewPublication(v,approval));
   }else if(!revoked&&!authorization&&job?.state==="held"){add(tags,"span","برای انتشار خودکار، زمان معتبر، حساب متصل، متن بدون رسانه و زمان‌بندی روشن لازم است.","info");}
   if(!revoked){const r=add(tags,"button","لغو تأیید","danger");r.type="button";r.addEventListener("click",()=>revoke(approval.id,job?.state));}
  }else if(latest.get(v.draft_id)?.id===v.id&&Date.parse(v.scheduled_at)>Date.now()){
   const b=add(tags,"button","تأیید بازبینی (بدون انتشار)");b.type="button";b.addEventListener("click",()=>review(v));
  }else add(tags,"span","نسخهٔ قدیمی یا زمان گذشته","tag");
 }
 const jobs=$("jobs");jobs.replaceChildren();
 if(!d.jobs.length)add(jobs,"p","صف خالی است.","info");
 for(const j of d.jobs){const card=add(jobs,"article",undefined,"item");const v=d.versions.find(x=>x.id===j.version_id);add(card,"strong",(d.drafts.find(x=>x.id===j.draft_id)?.title??"پیش‌نویس")+" · نسخه "+(v?.version??""));
 add(card,"p","در بازهٔ "+dateText(j.run_at)+" تا "+dateText(j.deadline),"info");
 const labels={held:"بازبینی‌شده؛ مجوز انتشار ندارد",scheduled:"انتشار خودکار زمان‌بندی شد",claimed:"در حال بررسی نهایی",attempting:"ارسال ممکن است در جریان باشد",succeeded:"✅ منتشر شده (تأیید لینکدین)",failed:"ناموفق — بدون تلاش مجدد",uncertain:"نتیجه نامشخص — بررسی دستی لازم است",cancelled:"لغو شده",expired:"مهلت گذشته"};
 add(card,"span",labels[j.state]??"وضعیت نامشخص","tag "+j.state);
 add(card,"p",j.note,"info");
 if(j.provider_status)add(card,"p","LinkedIn HTTP "+j.provider_status,"mono");if(j.provider_post_urn&&/^urn:li:(share|ugcPost):[0-9]+$/.test(j.provider_post_urn)){const link=add(card,"a","مشاهده پست تأییدشده در لینکدین ↗","info");link.href="https://www.linkedin.com/feed/update/"+encodeURIComponent(j.provider_post_urn)+"/";link.target="_blank";link.rel="noopener noreferrer";}
 if(j.state==="uncertain")add(card,"p","ممکن است پست در لینکدین ساخته شده باشد. قبل از ایجاد نسخهٔ جایگزین، حساب مقصد را دستی بررسی کنید.","warning");}
 const videos=$("video-jobs");videos.replaceChildren();
 if(!Array.isArray(d.videoJobs))add(videos,"p","صف ویدیویی هنوز در دسترس نیست.","info");
 else if(!d.videoJobs.length)add(videos,"p","صف ویدیویی خالی است.","info");
 else for(const j of d.videoJobs){const card=add(videos,"article",undefined,"item");add(card,"strong",j.title);add(card,"div",j.caption,"caption").dir="auto";add(card,"p","مقصد: "+(d.accounts.find(x=>x.id===j.account_id)?.display_name??j.destination_urn),"info");add(card,"p","از "+dateText(j.scheduled_at)+" تا "+dateText(j.publish_before),"info");add(card,"p","SHA-256: "+j.sha256,"mono");
 const states={awaiting_media:"در انتظار دریافت فایل خصوصی",staging:"در حال ذخیره خصوصی",queued:"فایل تأییدشده؛ زمان‌بندی شده",uploading:"آماده‌سازی ویدیو در لینکدین (بدون انتشار)",processing:"در حال پردازش ویدیو",ready:"آماده برای زمان انتشار",checking:"بررسی نهایی",attempting:"درخواست انتشار در جریان",succeeded:"✅ منتشرشده (تأیید لینکدین)",failed:"ناموفق؛ بدون تکرار خودکار",uncertain:"نامشخص؛ بررسی دستی",expired:"مهلت گذشته",cancelled:"لغوشده"};
 add(card,"span",states[j.state]??"نامشخص","tag "+j.state);if(j.outcome)add(card,"p",j.outcome,"mono");
 if(j.provider_post&&/^urn:li:(share|ugcPost):[0-9]+$/.test(j.provider_post)){const link=add(card,"a","مشاهده پست تأییدشده ↗","info");link.href="https://www.linkedin.com/feed/update/"+encodeURIComponent(j.provider_post)+"/";link.target="_blank";link.rel="noopener noreferrer";}
 if(["awaiting_media","staging","queued","uploading","processing","ready","checking"].includes(j.state)){const btn=add(card,"button","لغو انتشار ویدیو","secondary");btn.addEventListener("click",async()=>{if(!window.confirm("زمان‌بندی همین ویدیو لغو شود؟"))return;try{await assertOwner();if(await api("/rest/v1/rpc/video_owner_cancel",{method:"POST",body:{p_job:j.id}})!==true)throw Error("not cancelled");await refresh();message("انتشار ویدیویی لغو شد.","success");}catch{message("لغو تأیید نشد؛ وضعیت صف را بررسی کنید.");}});}
 }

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
 if(!t||t.start<=Date.now()+30000||t.end-t.start<120000||t.end-t.start>86400000){message("زمان آینده (حداقل ۳۰ ثانیه بعد) و مهلت ۲ دقیقه تا ۲۴ ساعت را مشخص کنید.");return;}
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
 try{await create("publisher_approvals",{version_id:current.id,review_digest:current.digest});$("approval-modal").close();await refresh();message("تأیید بازبینی ثبت شد. برای انتشار خودکار باید اجازهٔ جداگانه بدهید.","success");}
 catch{$("approval-modal").close();message("تأیید ثبت نشد؛ نسخه یا دسترسی را تازه‌سازی کنید.");}
});
function reviewPublication(v,approval){
 pendingPublication={version_id:v.id,approval_id:approval.id,review_digest:v.review_digest};
 $("publication-preview").replaceChildren();versionCard($("publication-preview"),v);
 add($("publication-preview"),"p","دسترسی: عمومی (PUBLIC) — همهٔ کاربران لینکدین می‌توانند این پست متنی را ببینند.","warning");
 $("publication-check").checked=false;$("confirm-publication").disabled=true;$("publication-modal").showModal();
}
$("publication-check").addEventListener("change",()=>{$("confirm-publication").disabled=!$("publication-check").checked;});
$("cancel-publication").addEventListener("click",()=>{$("publication-modal").close();pendingPublication=null;});
$("publication-modal").addEventListener("close",()=>{pendingPublication=null;});
$("confirm-publication").addEventListener("click",async()=>{
 const choice=pendingPublication;if(!choice||!$("publication-check").checked)return;
 $("confirm-publication").disabled=true;
 try{
  await create("publisher_publication_authorizations",{...choice,visibility:"PUBLIC",authorization_text:"AUTHORIZE_PUBLIC_LINKEDIN_TEXT_PUBLICATION_OF_EXACT_VERSION_AT_APPROVED_WINDOW"});
  $("publication-modal").close();await refresh();message("اجازهٔ دقیق انتشار خودکار ثبت شد. کار در بازهٔ تأییدشده، حتی با بسته شدن مرورگر، بررسی و حداکثر یک‌بار ارسال می‌شود.","success");
 }catch{$("publication-modal").close();message("زمان‌بندی ثبت نشد؛ نسخه، حساب، بازهٔ مجاز یا نشست مالک را بررسی و تازه‌سازی کنید.");}
});
async function revoke(id,state){if(!window.confirm(state==="attempting"?"ارسال بیرونی ممکن است شروع شده باشد؛ لغو نمی‌تواند توقف درخواست جاری را تضمین کند. تأیید لغو شود؟":"تأیید این نسخه و هر زمان‌بندی منتشرنشده لغو شود؟"))return;try{await create("publisher_revocations",{approval_id:id,reason:"لغو توسط مالک"});await refresh();message("لغو تأیید ثبت شد؛ ارسال شروع‌نشده لغو می‌شود. نتیجهٔ هر ارسال در جریان را در صف بررسی کنید.","success");}catch{message("لغو تأیید انجام نشد.");}}
$("connect-linkedin").addEventListener("click",async()=>{
 try{
  await assertOwner();const result=await api("/functions/v1/linkedin-oauth-start",{method:"POST",body:{}});
  const href=new URL(result?.authorizationUrl);
  if(href.origin!=="https://www.linkedin.com"||href.pathname!=="/oauth/v2/authorization"||href.username||href.password)throw new Error("Unexpected authorization URL");
  const panel=$("oauth-link");panel.replaceChildren();const link=add(panel,"a","ادامهٔ اتصال در زبانهٔ جدید لینکدین ↗","tag");link.href=href.href;link.target="_blank";link.rel="noopener noreferrer";add(panel,"p","پس از تکمیل اتصال در زبانهٔ دیگر، به این صفحه بازگردید و تازه‌سازی بزنید.","info");
 }catch{message("اتصال هنوز آماده نیست؛ تنظیم حساب مالک و Secretهای پروژه را بررسی کنید.");}
});

restoreVerifiedSession();
