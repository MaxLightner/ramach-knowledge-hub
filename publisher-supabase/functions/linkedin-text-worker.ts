// Ramach Publisher — scheduled LinkedIn TEXT-only worker. No retries, no fallback posting API.
const PROJECT_URL="https://siagiqpnozynunfeavcv.supabase.co";
const LINKEDIN_POST="https://api.linkedin.com/v2/ugcPosts";
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const DIGEST=/^[a-f0-9]{64}$/;
const PERSON_URN=/^urn:li:person:[A-Za-z0-9_-]{1,200}$/;
const POST_URN=/^urn:li:(share|ugcPost):[0-9]+$/;
const DEFINITE_REJECTIONS=new Set([400,401,403,404,405,413,422,429]);
type JsonRecord=Record<string,unknown>;
type Job={
 job_id:string; attempt_id:string; owner_id:string; version_id:string; review_digest:string;
 caption:string; destination_urn:string; visibility:"PUBLIC"; deadline:string;
 token_ciphertext:string; token_nonce:string; token_updated_at:string;
};
type Outcome={result:"succeeded"|"failed"|"uncertain";status:number|null;urn:string|null;code:string;};
function json(body:unknown,status=200):Response {
 return new Response(JSON.stringify(body),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer"}});
}
function adminHeaders():HeadersInit {
 if(Deno.env.get("SUPABASE_URL")?.replace(/\/$/,"")!==PROJECT_URL)throw new Error("Project mismatch");
 let modern:string|null=null;
 try{const k=JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS")??"{}");if(typeof k.default==="string")modern=k.default;}catch{}
 const key=modern??Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
 if(!key)throw new Error("Missing service credentials");
 return key.startsWith("sb_secret_")?{apikey:key,"Content-Type":"application/json"}:{apikey:key,Authorization:"Bearer "+key,"Content-Type":"application/json"};
}
async function rpc(name:"publisher_scheduler_claim"|"publisher_scheduler_begin"|"publisher_scheduler_finish",payload:JsonRecord):Promise<unknown>{
 const r=await fetch(PROJECT_URL+"/rest/v1/rpc/"+name,{method:"POST",headers:adminHeaders(),body:JSON.stringify(payload),redirect:"error",signal:AbortSignal.timeout(10000)});
 if(!r.ok)throw new Error("Backend request failed");return r.json();
}
function isRecord(v:unknown):v is JsonRecord{return v!==null&&typeof v==="object"&&!Array.isArray(v);}
function validUuid(v:unknown):v is string{return typeof v==="string"&&UUID.test(v);}
function validDate(v:unknown):v is string{return typeof v==="string"&&Number.isFinite(Date.parse(v));}
function base64Bytes(s:string):Uint8Array{return Uint8Array.from(atob(s),c=>c.charCodeAt(0));}
export function validJob(v:unknown):v is Job{
 if(!isRecord(v))return false;
 return validUuid(v.job_id)&&validUuid(v.attempt_id)&&validUuid(v.owner_id)&&validUuid(v.version_id)
   &&typeof v.review_digest==="string"&&DIGEST.test(v.review_digest)
   &&typeof v.caption==="string"&&v.caption.trim().length>0&&Array.from(v.caption).length<=3000
   &&typeof v.destination_urn==="string"&&PERSON_URN.test(v.destination_urn)&&v.visibility==="PUBLIC"
   &&validDate(v.deadline)&&Date.parse(v.deadline)>Date.now()
   &&validDate(v.token_updated_at)
   &&typeof v.token_ciphertext==="string"&&v.token_ciphertext.length>=24&&v.token_ciphertext.length<=32768&&/^[A-Za-z0-9+/]+={0,2}$/.test(v.token_ciphertext)
   &&typeof v.token_nonce==="string"&&/^[A-Za-z0-9+/]{16}$/.test(v.token_nonce);
}
async function decrypt(job:Job):Promise<string>{
 const raw=Deno.env.get("PUBLISHER_TOKEN_KEY_B64");
 if(!raw||!/^[A-Za-z0-9+/]{43}=$/.test(raw))throw new Error("Private token key absent");
 const bytes=base64Bytes(raw),iv=base64Bytes(job.token_nonce);
 if(bytes.length!==32||iv.length!==12)throw new Error("Token key or nonce invalid");
 const key=await crypto.subtle.importKey("raw",bytes,{name:"AES-GCM"},false,["decrypt"]);
 const sub=job.destination_urn.slice("urn:li:person:".length);
 const aad=new TextEncoder().encode("ramach-publisher|"+PROJECT_URL+"|linkedin|"+job.owner_id+"|"+sub+"|v1");
 const plain=await crypto.subtle.decrypt({name:"AES-GCM",iv,additionalData:aad},key,base64Bytes(job.token_ciphertext));
 const token=new TextDecoder("utf-8",{fatal:true}).decode(plain);
 if(token.length<10||token.length>16000||/\s/.test(token))throw new Error("Invalid token envelope");
 return token;
}
export function buildTextBody(job:Job):JsonRecord{
 return {author:job.destination_urn,lifecycleState:"PUBLISHED",specificContent:{"com.linkedin.ugc.ShareContent":{
  shareCommentary:{text:job.caption},shareMediaCategory:"NONE"
 }},visibility:{"com.linkedin.ugc.MemberNetworkVisibility":"PUBLIC"}};
}
export function classifyResponse(status:number,id:string|null):Outcome{
 let urn=id;
 try{if(urn)urn=decodeURIComponent(urn);}catch{urn=null;}
 if(status===201)return urn&&POST_URN.test(urn)?
  {result:"succeeded",status,urn,code:"created"}:
  {result:"uncertain",status,urn:null,code:"missing_provider_id"};
 if(DEFINITE_REJECTIONS.has(status))return {result:"failed",status,urn:null,code:"provider_rejected"};
 return {result:"uncertain",status,urn:null,code:"unexpected_status"};
}
async function finish(id:string,attempt:string,outcome:Outcome):Promise<boolean>{
 try{return await rpc("publisher_scheduler_finish",{p_job:id,p_attempt:attempt,p_result:outcome.result,p_status:outcome.status,p_post_urn:outcome.urn,p_code:outcome.code})===true;}catch{return false;}
}
export async function handle(request:Request):Promise<Response>{
 if(request.method!=="POST")return json({error:"Method not allowed"},405);
 const ts=request.headers.get("X-Ramach-Timestamp"),nonce=request.headers.get("X-Ramach-Nonce"),sig=request.headers.get("X-Ramach-Signature");
 if(!ts||! /^(?:[0-9]{10})$/.test(ts)||!nonce||! /^[a-f0-9]{32}$/.test(nonce)||!sig||!DIGEST.test(sig))return json({error:"Unauthorized"},401);
 // Ignore request bodies. The signed one-use tick authorizes the database to select the next due job only.
 let claimed:unknown;
 try{claimed=await rpc("publisher_scheduler_claim",{p_ts:ts,p_nonce:nonce,p_signature:sig});}catch{return json({error:"Scheduler unavailable"},503);}
 if(!isRecord(claimed)||claimed.authorized!==true)return json({error:"Unauthorized"},401);
 if(claimed.job===null)return json({state:"idle"});
 const raw=claimed.job;
 if(!validJob(raw)){
  if(isRecord(raw)&&validUuid(raw.job_id)&&validUuid(raw.attempt_id))await finish(raw.job_id,raw.attempt_id,{result:"failed",status:null,urn:null,code:"preflight_failed"});
  return json({state:"preflight_failed"},200);
 }
 const job=raw;
 let token:string;
 try{token=await decrypt(job);}catch{await finish(job.job_id,job.attempt_id,{result:"failed",status:null,urn:null,code:"preflight_failed"});return json({state:"preflight_failed"});}
 // Final database transition: verifies latest version/digest, owner, authorization, revocation,
 // account, token revision, scopes/expiry and approved schedule before external submission.
 let dispatch=false;
 try{dispatch=await rpc("publisher_scheduler_begin",{p_job:job.job_id,p_attempt:job.attempt_id,p_digest:job.review_digest,p_token_updated_at:job.token_updated_at})===true;}catch{
  // Final gate may have committed without a response. Never send and never reclaim.
  return json({state:"final_gate_unknown"},503);
 }
 if(!dispatch)return json({state:"not_dispatched"});
 let outcome:Outcome;
 const remaining=Date.parse(job.deadline)-Date.now();
 if(remaining<=0){outcome={result:"failed",status:null,urn:null,code:"deadline_before_send"};}
 else{
  try{
   // Exactly one POST. No retries, redirects, status fallback endpoint, or provider response body.
   const response=await fetch(LINKEDIN_POST,{method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json","X-Restli-Protocol-Version":"2.0.0"},
      body:JSON.stringify(buildTextBody(job)),redirect:"error",signal:AbortSignal.timeout(Math.max(1,Math.min(15000,remaining)))});
   outcome=classifyResponse(response.status,response.headers.get("X-RestLi-Id"));
  }catch{outcome={result:"uncertain",status:null,urn:null,code:"network_unknown"};}
 }
 const recorded=await finish(job.job_id,job.attempt_id,outcome);
 // Do not return text, account, token, job IDs, provider IDs, errors or secrets. The owner reads the private queue.
 return json({state:recorded?outcome.result:"outcome_record_pending"});
}
Deno.serve(handle);
