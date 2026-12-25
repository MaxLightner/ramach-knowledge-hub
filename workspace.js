
const REPO = "MaxLightner/ramach-knowledge-hub";
const OWNER_ID = 70883766;
const OWNER_LOGIN = "MaxLightner";
const github = "https://github.com/" + REPO;
const rawURL = "https://raw.githubusercontent.com/" + REPO + "/main/data/workspace.json";
const apiURL = "https://api.github.com/repos/" + REPO + "/issues";
const statuses = {todo:"در صف",doing:"در حال انجام",done:"انجام‌شده",blocked:"متوقف"};
const priorities = {high:"بالا",medium:"متوسط",low:"پایین"};
const priorityRank = {high:0,medium:1,low:2};
const numbers = new Intl.NumberFormat("fa-IR");
const dateFormat = new Intl.DateTimeFormat("fa-IR",{dateStyle:"medium",timeZone:"UTC"});
const timestampFormat = new Intl.DateTimeFormat("fa-IR",{dateStyle:"medium",timeStyle:"short",timeZone:"Asia/Tehran"});
function fa(n){return numbers.format(n);}
function asText(v){return typeof v==="string"?v:String(v??"");}
function isDue(s){return typeof s==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&!Number.isNaN(Date.parse(s+"T00:00:00Z"))&&new Date(s+"T00:00:00Z").toISOString().slice(0,10)===s;}
function dateLabel(s){return isDue(s)?dateFormat.format(new Date(s+"T00:00:00Z")):"بدون مهلت";}
function localDate(now=new Date()){const bits=new Intl.DateTimeFormat("en-CA",{year:"numeric",month:"2-digit",day:"2-digit",calendar:"gregory",timeZone:"Asia/Tehran"}).formatToParts(now);return ["year","month","day"].map(k=>bits.find(p=>p.type===k).value).join("-");}
function addDays(s,count){const d=new Date(s+"T00:00:00Z");d.setUTCDate(d.getUTCDate()+count);return d.toISOString().slice(0,10);}
function isLate(task,today){return task.status!=="done"&&isDue(task.due)&&task.due<today;}
function normalize(value){return asText(value).normalize("NFKC").replace(/ي/g,"ی").replace(/ك/g,"ک").replace(/[۰-۹]/g,c=>String(c.charCodeAt(0)-1776)).replace(/[٠-٩]/g,c=>String(c.charCodeAt(0)-1632)).toLowerCase().trim();}
export function canonicalize(value){if(Array.isArray(value))return value.map(canonicalize);if(value!==null&&typeof value==="object"){const out=Object.create(null);for(const k of Object.keys(value).sort())out[k]=canonicalize(value[k]);return out;}return value;}
export async function sha256Bytes(bytes){
  if(!globalThis.crypto?.subtle)throw new Error("Secure digest unavailable");
  const hash=await globalThis.crypto.subtle.digest("SHA-256",bytes);
  return Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,"0")).join("");
}
export async function reviewDigest(review){return sha256Bytes(new TextEncoder().encode(JSON.stringify(canonicalize(review))));}
export function previewConfig(review){
  if(review.previewUrl===undefined&&review.previewSha256===undefined)return null;
  if(typeof review.previewUrl!=="string"||!/^media\/[a-zA-Z0-9][a-zA-Z0-9_.-]{0,159}\.(mp4|webm)$/.test(review.previewUrl)||review.previewUrl.includes("..")||typeof review.previewSha256!=="string"||!/^[a-f0-9]{64}$/.test(review.previewSha256))throw new Error("Invalid preview metadata");
  return {path:review.previewUrl,hash:review.previewSha256,mime:review.previewUrl.endsWith(".webm")?"video/webm":"video/mp4"};
}
export async function verifiedPreviewBytes(bytes,expected){return (await sha256Bytes(bytes))===expected;}
async function fetchVerifiedPreview(config,revision){
  const maxBytes=30*1024*1024;
  const candidates=["https://raw.githubusercontent.com/"+REPO+"/"+(revision||"main")+"/"+config.path,config.path];
  for(const src of candidates){
    try{
      const response=await fetch(src+"?v="+Date.now(),{cache:"no-store"});
      if(!response.ok)continue;
      const size=Number(response.headers.get("Content-Length"));
      if(Number.isFinite(size)&&size>maxBytes)continue;
      const bytes=await response.arrayBuffer();
      if(!bytes.byteLength||bytes.byteLength>maxBytes||!(await verifiedPreviewBytes(bytes,config.hash)))continue;
      return URL.createObjectURL(new Blob([bytes],{type:config.mime}));
    }catch{}
  }
  throw new Error("Preview integrity unavailable");
}
function zonedStamp(value){
  if(typeof value!=="string")return NaN;
  const m=value.match(/^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(?:\.\d{1,3})?(Z|[+-](?:0\d|1[0-4]):[0-5]\d)$/);
  if(!m||!isDue(m[1]))return NaN;
  return Date.parse(value);
}
function validAccount(channel,account){
  if(typeof account!=="string"||account.length>200||/[\u0000-\u001f\u007f]/.test(account))return false;
  if(channel==="LinkedIn"&&/^urn:li:(person|organization):[A-Za-z0-9_-]+$/.test(account))return true;
  if(channel==="Instagram"&&/^@[a-zA-Z0-9._]{2,30}$/.test(account))return true;
  if(channel==="Telegram"&&/^@[a-zA-Z0-9_]{5,32}$/.test(account))return true;
  try{
    const u=new URL(account);
    if(u.protocol!=="https:"||u.username||u.password||u.port||u.search||u.hash)return false;
    if(channel==="LinkedIn")return /^(www\.)?linkedin\.com$/.test(u.hostname)&&/^\/(in|company)\/[a-zA-Z0-9_%.-]+\/?$/.test(u.pathname);
    if(channel==="Instagram")return /^(www\.)?instagram\.com$/.test(u.hostname)&&/^\/[a-zA-Z0-9._]{2,30}\/?$/.test(u.pathname);
    if(channel==="Telegram")return u.hostname==="t.me"&&/^\/[a-zA-Z0-9_]{5,32}\/?$/.test(u.pathname);
  }catch{}
  return false;
}
export function publicationConfig(review){
  if(review.kind!=="publication")return null;
  const media=previewConfig(review);
  if(!media||!/(?:-|_)v\d+(?:[-_.]|$)/i.test(media.path)||!["LinkedIn","Instagram","Telegram"].includes(review.channel)||!validAccount(review.channel,review.destinationAccount)||typeof review.body!=="string"||!review.body.trim()||review.body.length>10000)throw new Error("Missing exact publication scope");
  if(review.scheduledAt!==undefined&&review.publishWindow!==undefined)throw new Error("Choose exactly one timing");
  let timing,start,end;
  if(review.scheduledAt!==undefined){start=end=zonedStamp(review.scheduledAt);if(!Number.isFinite(start))throw new Error("Invalid publication time");timing="scheduled "+review.scheduledAt;}
  else{
    const window=review.publishWindow;
    if(!window||typeof window!=="object"||!Number.isFinite(start=zonedStamp(window.start))||!Number.isFinite(end=zonedStamp(window.end))||end<=start||end-start>7*86400000)throw new Error("Invalid publication window");
    timing="window "+window.start+" to "+window.end;
  }
  return {channel:review.channel,account:review.destinationAccount,timing,start,end,media};
}
function eligibleReview(review){
  if(!review||review.state!=="review"||!["concept","publication"].includes(review.kind)||typeof review.id!=="string"||!/^[A-Z0-9][A-Z0-9-]{1,79}$/.test(review.id)||!Number.isSafeInteger(review.version)||review.version<1)return false;
  try{previewConfig(review);if(review.kind==="publication")publicationConfig(review);return true;}catch{return false;}
}
export function approvalDescriptor(review,digest){
  if(!eligibleReview(review)||typeof digest!=="string"||!/^[0-9a-f]{64}$/.test(digest))return null;
  const header=["RAMACH-APPROVAL/1","repository: "+REPO,"review: "+review.id,"version: "+review.version];
  if(review.kind==="concept")return {title:"RAMACH APPROVE "+review.id+" v"+review.version,body:[...header,"kind: concept","scope: production-only","sha256: "+digest,"","I approve this exact version for producing the sample only. This is not permission to publish, post, or send content."].join("\n")};
  const p=publicationConfig(review);
  return {title:"RAMACH APPROVE PUBLICATION "+review.id+" v"+review.version,body:[...header,"kind: publication","scope: publication-only","platform: "+p.channel,"destination-account: "+p.account,"timing: "+p.timing,"media-path: "+p.media.path,"media-sha256: "+p.media.hash,"sha256: "+digest,"","I authorize publication of this exact approved version, caption and media, only to this specified platform and destination account at the specified time or within the specified window. No other version, destination, time, or content is approved."].join("\n")};
}
function normalizedBody(s){return typeof s==="string"?s.replace(/\r\n?/g,"\n").trimEnd():"";}
export function matchesApproval(issue,descriptor){
  return !!descriptor&&!!issue&&!issue.pull_request&&issue.state==="open"&&issue.user?.id===OWNER_ID&&Number.isSafeInteger(issue.number)&&issue.number>0&&issue.title===descriptor.title&&normalizedBody(issue.body)===descriptor.body;
}
export function filterTasks(data,filters,today=localDate()){
  const projects=new Map(data.projects.map(p=>[p.id,p]));
  return data.tasks.filter(t=>{
    if(filters.project!=="all"&&t.project!==filters.project)return false;
    if(filters.branch!=="all"&&t.branch!==filters.branch)return false;
    if(filters.status!=="all"&&t.status!==filters.status)return false;
    if(filters.priority!=="all"&&t.priority!==filters.priority)return false;
    if(filters.due==="none"&&isDue(t.due))return false;
    if(filters.due==="late"&&!isLate(t,today))return false;
    if(filters.due==="today"&&t.due!==today)return false;
    if(filters.due==="week"&&(!isDue(t.due)||t.due<today||t.due>addDays(today,7)))return false;
    const project=projects.get(t.project);const branch=project?.branches?.find(b=>b.id===t.branch);
    return !filters.query||normalize([t.title,t.id,t.owner,t.notes,project?.name,branch?.name].join(" ")).includes(normalize(filters.query));
  }).sort((a,b)=>{
    if((a.status==="done")!==(b.status==="done"))return a.status==="done"?1:-1;
    const rank=(priorityRank[a.priority]??3)-(priorityRank[b.priority]??3);if(rank)return rank;
    const aDate=isDue(a.due)?a.due:"9999-12-31",bDate=isDue(b.due)?b.due:"9999-12-31";
    return aDate.localeCompare(bDate)||String(a.id??"").localeCompare(String(b.id??""));
  });
}
function parseWorkspace(value){if(!value||value.schema!==1||!["projects","tasks","meetings","reviews"].every(k=>Array.isArray(value[k])))throw new Error("Unsupported workspace schema");return value;}
async function fetchJson(url){const response=await fetch(url,{cache:"no-store",headers:{Accept:"application/json"}});if(!response.ok)throw new Error("HTTP "+response.status);return response.json();}
async function currentRef(){
  const r=await fetchJson("https://api.github.com/repos/"+REPO+"/git/ref/heads/main?v="+Date.now());
  if(r.ref!=="refs/heads/main"||r.object?.type!=="commit"||typeof r.object.sha!=="string"||!/^[a-f0-9]{40}$/.test(r.object.sha))throw new Error("Main revision unavailable");
  return r.object.sha;
}
async function loadWorkspace(){
  try{
    const revision=await currentRef();
    const file=await fetchJson("https://api.github.com/repos/"+REPO+"/contents/data/workspace.json?ref="+revision+"&v="+Date.now());
    if(file.type!=="file"||file.encoding!=="base64"||typeof file.content!=="string")throw new Error("Invalid canonical workspace response");
    const bytes=Uint8Array.from(atob(file.content.replace(/\s/g,"")),c=>c.charCodeAt(0));
    return {data:parseWorkspace(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes))),current:true,revision};
  }catch(mainError){
    try{return {data:parseWorkspace(await fetchJson("data/workspace.json?v="+Date.now())),current:false,revision:null};}
    catch(pagesError){return {data:parseWorkspace(await fetchJson(rawURL+"?v="+Date.now())),current:false,revision:null};}
  }
}
async function fetchOpenOwnerIssues(){
  const all=[];
  for(let page=1;page<=10;page++){
    const url=new URL(apiURL);
    url.search=new URLSearchParams({state:"open",creator:OWNER_LOGIN,per_page:"100",page:String(page),sort:"updated",direction:"desc",v:String(Date.now())});
    const list=await fetchJson(url);
    if(!Array.isArray(list))throw new Error("Invalid issue response");
    all.push(...list);
    if(list.length<100)return all;
  }
  throw new Error("Issue list not fully checked");
}
function safeRepoHref(value){try{const u=new URL(value);if(u.protocol==="https:"&&u.hostname==="github.com"&&!u.username&&!u.password&&u.pathname.startsWith("/"+REPO+"/"))return u.href;}catch{}return null;}
if(typeof document!=="undefined"){
  const byId=id=>document.getElementById(id);
  function el(tag,className,text){const node=document.createElement(tag);if(className)node.className=className;if(text!==undefined)node.textContent=asText(text);return node;}
  function addText(parent,tag,cl,t){const n=el(tag,cl,t);parent.append(n);return n;}
  function external(text,url,cls="action-link"){const a=el("a",cls,text);a.href=url;a.target="_blank";a.rel="noopener noreferrer";return a;}
  function badge(label,key){const s=el("span","badge "+(["todo","doing","done","blocked","overdue","high","medium","low","review","approved","unknown"].includes(key)?key:"unknown"),label);return s;}
  function opt(select,value,label){const o=el("option","",label);o.value=value;select.append(o);}
  let workspace=null, selectedProject="all", sequence=0;
  const mediaUrls=new Set();
  const projectFor=id=>workspace.projects.find(p=>p.id===id);
  const branchFor=t=>projectFor(t.project)?.branches?.find(b=>b.id===t.branch);
  function currentFilters(){return {project:selectedProject,branch:byId("branch").value||"all",status:byId("status").value,priority:byId("priority").value,due:byId("due").value,query:byId("query").value};}
  function showMessage(text,error=false){const node=byId("alert");node.textContent=text||"";node.hidden=!text;node.classList.toggle("error",error);}
  function refreshProjects(){
    const list=byId("projects");list.replaceChildren();
    for(const p of [{id:"all",name:"همه پروژه‌ها"},...workspace.projects]){
      const button=el("button","project"+(p.id===selectedProject?" active":""));button.type="button";button.setAttribute("aria-pressed",String(p.id===selectedProject));addText(button,"span","",p.name);addText(button,"span","",fa(p.id==="all"?workspace.tasks.length:workspace.tasks.filter(t=>t.project===p.id).length));
      button.addEventListener("click",()=>{selectedProject=p.id;refreshProjects();refreshBranches();renderTasks();});list.append(button);
    }
  }
  function refreshBranches(){
    const select=byId("branch");const old=select.value;select.replaceChildren();opt(select,"all","همه شاخه‌ها");
    if(selectedProject!=="all"){for(const b of projectFor(selectedProject)?.branches??[])opt(select,b.id,b.name);}
    select.disabled=selectedProject==="all"||select.options.length===1;
    select.value=Array.from(select.options).some(o=>o.value===old)?old:"all";
  }
  function statCounts(){const t=workspace.tasks;const today=localDate();byId("count-projects").textContent=fa(workspace.projects.length);byId("count-open").textContent=fa(t.filter(x=>x.status!=="done").length);byId("count-doing").textContent=fa(t.filter(x=>x.status==="doing").length);byId("count-late").textContent=fa(t.filter(x=>isLate(x,today)).length);}
  function renderTasks(){
    const list=byId("task-list");list.replaceChildren();const today=localDate();const tasks=filterTasks(workspace,currentFilters(),today);byId("task-count").textContent="("+fa(tasks.length)+" نتیجه)";
    if(!tasks.length){addText(list,"div","empty","کاری با این فیلتر پیدا نشد.");return;}
    for(const t of tasks){
      const item=el("article","task");const text=el("div");const meta=el("div","task-meta");addText(meta,"bdi","id",t.id);addText(meta,"span","",projectFor(t.project)?.name??t.project);if(branchFor(t))addText(meta,"span","", " / "+branchFor(t).name);text.append(meta);addText(text,"h3","task-title",t.title);if(t.notes)addText(text,"p","task-notes",t.notes);item.append(text);
      const owner=el("div","task-owner");addText(owner,"strong","",t.owner||"بدون مسئول");const due=addText(owner,"div",isLate(t,today)?"due overdue":"due",dateLabel(t.due));if(isDue(t.due))due.title=t.due;item.append(owner);
      const state=el("div","state-line");state.append(badge(statuses[t.status]??"نامشخص",t.status),badge("اولویت "+(priorities[t.priority]??"نامشخص"),t.priority));item.append(state);list.append(item);
    }
  }
  function renderMeetings(){
    const wrap=byId("meetings");wrap.replaceChildren();byId("meeting-count").textContent=fa(workspace.meetings.length)+" ثبت";
    if(!workspace.meetings.length){addText(wrap,"div","empty","صورت‌جلسه‌ای ثبت نشده است.");return;}
    for(const m of [...workspace.meetings].sort((a,b)=>asText(b.date).localeCompare(asText(a.date)))){
      const card=el("article","card");const meta=el("div","task-meta");addText(meta,"bdi","id",m.id);addText(meta,"span","",dateLabel(m.date));card.append(meta);addText(card,"h3","",m.title);addText(card,"p","desc",m.summary);const ul=el("ul");for(const decision of Array.isArray(m.decisions)?m.decisions:[])addText(ul,"li","",decision);if(ul.children.length)card.append(ul);
      const url=safeRepoHref(m.url);if(url)card.append(external("مشاهده صورت‌جلسه کامل ↗",url));wrap.append(card);
    }
  }
  async function renderReviews(current,run,revision){
    const wrap=byId("reviews");wrap.replaceChildren();byId("review-count").textContent=fa(workspace.reviews.length)+" نسخه";
    if(!workspace.reviews.length){addText(wrap,"div","empty","موردی برای بازبینی وجود ندارد.");return;}
    const entries=[];
    for(const r of workspace.reviews){
      const card=el("article","card");const top=el("div","card-top");const meta=el("div","task-meta");addText(meta,"bdi","id",r.id);addText(meta,"bdi","version","v"+asText(r.version));addText(meta,"span","",projectFor(r.project)?.name??r.project);top.append(meta,badge(r.state==="review"?"آماده بازبینی":"وضعیت "+asText(r.state),"review"));card.append(top);addText(card,"h3","",r.title);addText(card,"p","desc",[r.channel,r.audience,r.format].filter(Boolean).join(" · "));
      const body=addText(card,"div","review-body",r.body);body.dir="auto";if(r.notes)addText(card,"div","review-notes",r.notes);
      if(r.kind==="publication"){
        try{
          const p=publicationConfig(r);const s=el("div","review-scope");addText(s,"strong","","محدودهٔ دقیق انتشار");addText(s,"div","","پلتفرم: "+p.channel);const dest=addText(s,"div","","حساب مقصد: "+p.account);dest.dir="auto";const when=addText(s,"div","","زمان انتشار: "+p.timing);when.dir="auto";card.append(s);
        }catch{addText(card,"div","review-notes","مقصد، زمان، متن یا هش رسانه کامل نیست؛ تأیید انتشار غیرفعال است.");}
      }
      const preview=el("div","preview-slot");card.append(preview);
      const status=addText(card,"p","review-state","در حال بررسی تأیید…");status.setAttribute("aria-live","polite");const digestNode=addText(card,"small","digest","");const actions=el("div","review-actions");card.append(actions);
      wrap.append(card);entries.push({r,status,digestNode,actions,preview,previewOk:true});
    }
    await Promise.all(entries.map(async e=>{
      try{
        const config=previewConfig(e.r);if(!config)return;
        e.previewOk=false;addText(e.preview,"p","task-notes","در حال بررسی یکپارچگی فایل پیش‌نمایش…");
        const url=await fetchVerifiedPreview(config,revision);
        if(run!==sequence){URL.revokeObjectURL(url);return;}
        mediaUrls.add(url);e.preview.replaceChildren();
        const v=el("video","review-preview");v.controls=true;v.playsInline=true;v.preload="metadata";v.src=url;v.setAttribute("aria-label","پیش‌نمایش ویدیویی "+asText(e.r.title));e.preview.append(v);addText(e.preview,"p","task-notes","پیش‌نمایش نسخه؛ SHA-256 فایل با دادهٔ ثبت‌شده منطبق است.");e.previewOk=true;
      }catch(err){e.previewOk=false;e.preview.replaceChildren();addText(e.preview,"p","review-state error","فایل پیش‌نمایش در دسترس نیست یا هش آن با نسخه منطبق نیست؛ تأیید غیرفعال است.");}
    }));
    if(run!==sequence)return;
    const configured=entries.filter(x=>eligibleReview(x.r)&&x.previewOk);
    const eligible=configured.filter(e=>e.r.kind==="concept"||publicationConfig(e.r).end>=Date.now());
    for(const e of entries.filter(x=>!x.previewOk))e.status.textContent="تأیید تا بررسی موفق پیش‌نمایش غیرفعال است.";
    for(const e of entries.filter(x=>x.previewOk&&!eligibleReview(x.r)))e.status.textContent="تأیید از این مسیر برای این نوع یا وضعیت نسخه فعال نیست.";
    for(const e of configured.filter(x=>!eligible.includes(x))){e.status.textContent="زمان یا بازهٔ انتشار گذشته است؛ تأیید غیرفعال است.";e.status.classList.add("error");}
    if(!eligible.length)return;
    if(!current){for(const e of eligible){e.status.textContent="نسخهٔ جاری مخزن در دسترس نیست؛ وضعیت تأیید نامشخص است.";e.status.classList.add("error");}return;}
    let issues;
    try{
      issues=await fetchOpenOwnerIssues();if(run!==sequence)return;
      if(await currentRef()!==revision)throw new Error("Main changed during review");
      if(run!==sequence)return;
    }catch(err){if(run!==sequence)return;for(const e of eligible){e.status.textContent="نسخهٔ جاری یا تأیید از گیت‌هاب قابل بررسی نیست. تا تازه‌سازی موفق، این نسخه تأییدشده محسوب نمی‌شود.";e.status.classList.add("error");}return;}
    for(const e of eligible){
      try{
        const digest=await reviewDigest(e.r);if(run!==sequence)return;const desc=approvalDescriptor(e.r,digest);
        e.digestNode.textContent="SHA-256 نسخه: "+digest;
        const found=issues.filter(i=>matchesApproval(i,desc)).sort((a,b)=>b.number-a.number)[0];
        if(found){e.status.classList.add("good");e.status.textContent=e.r.kind==="concept"?"تأیید معتبر مالک برای تولید نمونه (نه انتشار)":"تأیید معتبر مالک برای انتشار همین نسخه در مقصد و زمان مشخص";e.actions.append(external("مشاهده / لغو تأیید در گیت‌هاب ↗",github+"/issues/"+found.number));}
        else{
          e.status.textContent="منتظر تأیید مالک؛ هیچ Issue باز و منطبق یافت نشد.";
          const url=new URL(github+"/issues/new");url.search=new URLSearchParams({title:desc.title,body:desc.body});
          e.actions.append(external(e.r.kind==="concept"?"تأیید همین نسخه برای تولید نمونه ↗":"تأیید انتشار همین نسخه ↗",url.href,"approve"));
          addText(e.actions,"span","task-notes","Issue عمومی را با حساب مالک ثبت کنید؛ سپس تازه‌سازی بزنید. ثبت Issue از حساب دیگری معتبر نیست.");
        }
      }catch(err){e.status.textContent="شناسهٔ دقیق نسخه قابل محاسبه نیست؛ تأیید غیرفعال است.";e.status.classList.add("error");}
    }
  }
  async function refresh(){
    const run=++sequence;for(const url of mediaUrls)URL.revokeObjectURL(url);mediaUrls.clear();const button=byId("refresh");button.disabled=true;showMessage("");byId("loading").hidden=false;byId("dashboard").hidden=true;byId("source").textContent="در حال دریافت نسخهٔ داده…";
    try{
      const result=await loadWorkspace();if(run!==sequence)return;workspace=result.data;if(!workspace.projects.some(p=>p.id===selectedProject))selectedProject="all";
      const updated=Date.parse(workspace.updatedAt);byId("source").textContent=(result.current?"دادهٔ مخزن اصلی":"نسخهٔ منتشرشدهٔ Pages (ممکن است قدیمی باشد)")+" · آخرین تغییر: "+(Number.isFinite(updated)?timestampFormat.format(new Date(updated)):"نامشخص");
      if(!result.current)showMessage("ارتباط با نسخهٔ اصلی گیت‌هاب برقرار نشد. دادهٔ منتشرشده نمایش داده می‌شود؛ تأیید نسخه تا اتصال موفق غیرفعال است.");
      statCounts();refreshProjects();refreshBranches();renderTasks();renderMeetings();byId("dashboard").hidden=false;byId("loading").hidden=true;await renderReviews(result.current,run,result.revision);
    }catch(err){if(run!==sequence)return;byId("loading").hidden=true;byId("dashboard").hidden=true;byId("source").textContent="دریافت داده ناموفق";showMessage("دادهٔ مشترک دریافت نشد. اتصال را بررسی کنید و دوباره «تازه‌سازی» بزنید.",true);}
    finally{if(run===sequence)button.disabled=false;}
  }
  for(const id of ["query","branch","status","priority","due"]){byId(id).addEventListener(id==="query"?"input":"change",()=>{if(workspace)renderTasks();});}
  byId("refresh").addEventListener("click",refresh);refresh();
}
