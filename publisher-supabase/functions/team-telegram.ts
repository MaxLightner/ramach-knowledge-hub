// Standalone file deployed twice as team-telegram-admin and team-telegram-webhook.
// No token, payload, Telegram error body, or invite link is ever logged.
const URL_BASE="https://siagiqpnozynunfeavcv.supabase.co";
const HOOK=URL_BASE+"/functions/v1/team-telegram-webhook";
const ORIGIN="https://maxlightner.github.io";
const ownerHeaders={"Access-Control-Allow-Origin":ORIGIN,"Access-Control-Allow-Headers":"authorization,content-type,apikey","Access-Control-Allow-Methods":"POST,OPTIONS","Cache-Control":"no-store"};
const json=(status:number,data:unknown,owner=false)=>new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json","Cache-Control":"no-store",...(owner?ownerHeaders:{})}});
function service(){const k=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");if(!k)throw Error("configuration");return k;}
function token(){const k=Deno.env.get("TELEGRAM_BOT_TOKEN");if(!k||! /^\d+:[A-Za-z0-9_-]{20,100}$/.test(k))throw Error("configuration");return k;}
async function rpc(name:string,body:unknown,access?:string){
 const key=service();const r=await fetch(URL_BASE+"/rest/v1/rpc/"+name,{method:"POST",headers:{apikey:key,Authorization:access??"Bearer "+key,"Content-Type":"application/json"},body:JSON.stringify(body),redirect:"error",signal:AbortSignal.timeout(8000)});
 if(!r.ok)throw Error("rpc_rejected");return await r.json();
}
async function telegram(method:string,body:unknown){
 try{const r=await fetch("https://api.telegram.org/bot"+token()+"/"+method,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body),redirect:"error",signal:AbortSignal.timeout(9000)});
 const j=await r.json();return {ok:r.ok&&j.ok===true,result:j.result,definite:!r.ok&&[400,401,403,404,429].includes(r.status)&&j.ok===false};
 }catch{return {ok:false,definite:false};}
}
const safeInt=(x:unknown)=>typeof x==="number"&&Number.isSafeInteger(x)&&x>0;
const clean=(x:string)=>x.replace(/[\u0000-\u0008\u000B-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g,"").trim();
async function webhook(req:Request){
 if(req.method!=="POST")return json(405,{ok:false});
 const secret=req.headers.get("X-Telegram-Bot-Api-Secret-Token")??"";
 if(!/^[a-f0-9]{64}$/.test(secret))return json(401,{ok:false});
 let update:any;try{const raw=await req.text();if(raw.length>16000)return json(413,{ok:false});update=JSON.parse(raw);}catch{return json(400,{ok:false});}
 const msg=update?.message;
 if(!Number.isSafeInteger(update?.update_id)||update.update_id<0||!safeInt(msg?.from?.id)||msg?.chat?.type!=="private"||msg.from.is_bot!==false||msg.from.id!==msg.chat.id||typeof msg.text!=="string"||msg.text.length>1400)return json(200,{ok:true});
 let reply;try{reply=await rpc("team_service_ingest",{p_secret:secret,p_update:update.update_id,p_user:msg.from.id,p_chat:msg.chat.id,p_text:clean(msg.text)});}catch{return json(401,{ok:false});}
 if(typeof reply==="string"&&reply.length<=4000)await telegram("sendMessage",{chat_id:msg.chat.id,text:reply,protect_content:true,link_preview_options:{is_disabled:true}});
 return json(200,{ok:true});
}
async function admin(req:Request){
 if(req.headers.get("Origin")&&req.headers.get("Origin")!==ORIGIN)return json(403,{ok:false});
 if(req.method==="OPTIONS")return new Response(null,{status:204,headers:ownerHeaders});
 if(req.method!=="POST")return json(405,{ok:false},true);
 const access=req.headers.get("Authorization")??"";
 if(!/^Bearer [A-Za-z0-9._-]{20,4096}$/.test(access))return json(401,{ok:false},true);
 try{if(await rpc("team_owner_status",{},access)!==true)return json(403,{ok:false},true);}catch{return json(401,{ok:false},true);}
 let b:any;try{const raw=await req.text();if(raw.length>4000)return json(413,{ok:false},true);b=JSON.parse(raw);}catch{return json(400,{ok:false},true);}
 try{
 if(b.action==="setup"){
 const bot=await telegram("getMe",{});if(!bot.ok||!safeInt(bot.result?.id)||bot.result?.username?.toLowerCase()!=="ramachtaskassistantbot")return json(409,{ok:false,code:"wrong_bot"},true);
 const cfg=await rpc("team_service_setup",{p_action:"secret"});if(!/^[a-f0-9]{64}$/.test(cfg.secret))throw Error("configuration");
 const hook=await telegram("setWebhook",{url:HOOK,secret_token:cfg.secret,allowed_updates:["message"],drop_pending_updates:false,max_connections:10});if(!hook.ok||hook.result!==true)return json(502,{ok:false,code:"webhook_setup_failed"},true);
 const info=await telegram("getWebhookInfo",{});if(!info.ok||info.result?.url!==HOOK)return json(502,{ok:false,code:"webhook_not_verified"},true);
 await rpc("team_service_setup",{p_action:"enable",p_bot_id:bot.result.id});return json(200,{ok:true,username:"RamachTaskAssistantBot",webhook:HOOK},true);
 }
 if(b.action==="send"&&typeof b.jobId==="string"&&/^[a-f0-9-]{36}$/.test(b.jobId)){
 const d=await rpc("team_owner_claim",{p_job:b.jobId},access);
 if(!d||!safeInt(d.chat_id)||typeof d.body!=="string"||d.body.length>1700)return json(409,{ok:false,code:"not_claimed"},true);
 const result=await telegram("sendMessage",{chat_id:d.chat_id,text:d.body,protect_content:true,link_preview_options:{is_disabled:true}});
 const state=result.ok&&safeInt(result.result?.message_id)?"sent":result.definite?"failed":"uncertain";
 await rpc("team_service_finish",{p_job:b.jobId,p_state:state,p_provider_id:state==="sent"?result.result.message_id:null});return json(200,{ok:state==="sent",state},true);
 }
 return json(400,{ok:false},true);
 }catch{return json(409,{ok:false,code:"not_completed"},true);}
}
Deno.serve(async req=>{try{const path=new URL(req.url).pathname.replace(/\/$/,"");return path.endsWith("/team-telegram-webhook")?await webhook(req):path.endsWith("/team-telegram-admin")?await admin(req):json(404,{ok:false});}catch{return json(500,{ok:false});}});