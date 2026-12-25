// Separate LinkedIn member video worker. Private staged bytes, deterministic scheduling, exactly one final post attempt.
const P="https://siagiqpnozynunfeavcv.supabase.co",L="https://api.linkedin.com/rest/",VERSION="202611",BUCKET="ramach-private-video";
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/,HEX=/^[a-f0-9]{64}$/,PERSON=/^urn:li:person:[A-Za-z0-9_-]{1,200}$/,VIDEO=/^urn:li:video:[A-Za-z0-9_-]{1,200}$/,POST=/^urn:li:(share|ugcPost):[0-9]+$/;
const output=(code:number,x:unknown)=>new Response(JSON.stringify(x),{status:code,headers:{"Content-Type":"application/json","Cache-Control":"no-store","Referrer-Policy":"no-referrer"}});
function admin(){if(Deno.env.get("SUPABASE_URL")?.replace(/\/$/,"")!==P)throw Error("project");const key=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");if(!key)throw Error("credentials");return {apikey:key,Authorization:"Bearer "+key};}
async function rpc(name:string,b:unknown){const r=await fetch(P+"/rest/v1/rpc/"+name,{method:"POST",headers:{...admin(),"Content-Type":"application/json"},body:JSON.stringify(b),redirect:"error",signal:AbortSignal.timeout(10000)});if(!r.ok)throw Error("rpc");return r.json();}
async function digest(b:BufferSource){return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",b)),x=>x.toString(16).padStart(2,"0")).join("");}
function path(job:string){return P+"/storage/v1/object/"+BUCKET+"/"+job+".mp4";}
async function stage(req:Request){
 const job=req.headers.get("X-Video-Job")??"",cap=req.headers.get("X-Video-Stage-Capability")??"";
 if(!UUID.test(job)||!HEX.test(cap))return output(401,{ok:false});
 const size=Number(req.headers.get("Content-Length"));if(!Number.isSafeInteger(size)||size<75000||size>20971520||req.headers.get("Content-Type")!=="video/mp4")return output(400,{ok:false});
 const bytes=await req.arrayBuffer();if(bytes.byteLength!==size)return output(400,{ok:false});
 const sha=await digest(bytes),capHash=await digest(new TextEncoder().encode(cap));
 if(await rpc("video_stage_claim",{p_job:job,p_hash:capHash,p_size:size,p_sha:sha})!==true)return output(403,{ok:false});
 let stored=false;
 try{let r=await fetch(path(job),{method:"POST",headers:{...admin(),"Content-Type":"video/mp4","x-upsert":"false"},body:bytes,redirect:"error",signal:AbortSignal.timeout(30000)});stored=r.ok;}catch{}
 if(await rpc("video_stage_finish",{p_job:job,p_ok:stored})!==true)return output(409,{ok:false});
 return output(stored?200:502,{ok:stored,sha256:sha,bytes:size});
}
function valid(j:any){return j&&UUID.test(j.job_id)&&UUID.test(j.attempt)&&UUID.test(j.owner_id)&&PERSON.test(j.destination_urn)&&HEX.test(j.sha256)&&Number.isSafeInteger(j.byte_size)&&j.byte_size>=75000&&j.byte_size<=20971520&&typeof j.caption==="string"&&j.caption.trim().length>0&&j.caption.length<=6000&&typeof j.title==="string"&&j.title.length<=320&&Number.isFinite(Date.parse(j.scheduled_at))&&Date.parse(j.publish_before)>Date.now()&&(j.action==="upload"||j.action==="check");}
const b64=(s:string)=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
async function decrypt(j:any){
 const raw=Deno.env.get("PUBLISHER_TOKEN_KEY_B64");if(!raw||!/^[A-Za-z0-9+/]{43}=$/.test(raw)||! /^[A-Za-z0-9+/]{16}$/.test(j.token_nonce))throw Error("key");
 const key=await crypto.subtle.importKey("raw",b64(raw),{name:"AES-GCM"},false,["decrypt"]);
 const aad=new TextEncoder().encode("ramach-publisher|"+P+"|linkedin|"+j.owner_id+"|"+j.destination_urn.slice("urn:li:person:".length)+"|v1");
 const plain=await crypto.subtle.decrypt({name:"AES-GCM",iv:b64(j.token_nonce),additionalData:aad},key,b64(j.token_ciphertext));const t=new TextDecoder("utf-8",{fatal:true}).decode(plain);if(t.length<10||t.length>16000||/\s/.test(t))throw Error("token");return t;
}
function headers(token:string){return {Authorization:"Bearer "+token,"Linkedin-Version":VERSION,"X-Restli-Protocol-Version":"2.0.0","Content-Type":"application/json"};}
async function linked(token:string,relative:string,method:string,body?:unknown){
 return fetch(L+relative,{method,headers:headers(token),...(body===undefined?{}:{body:JSON.stringify(body)}),redirect:"error",signal:AbortSignal.timeout(14000)});
}
async function upload(j:any,t:string){
 const obj=await fetch(P+"/storage/v1/object/authenticated/"+BUCKET+"/"+j.job_id+".mp4",{headers:admin(),redirect:"error",signal:AbortSignal.timeout(20000)});if(!obj.ok)throw Error("private_object");
 const bytes=await obj.arrayBuffer();if(bytes.byteLength!==j.byte_size||await digest(bytes)!==j.sha256)throw Error("media_integrity");
 let r=await linked(t,"videos?action=initializeUpload","POST",{initializeUploadRequest:{owner:j.destination_urn,fileSizeBytes:j.byte_size,uploadCaptions:false,uploadThumbnail:false}});if(r.status!==200)throw Error("initialize_rejected");
 const v=(await r.json()).value;if(!v||!VIDEO.test(v.video)||!Array.isArray(v.uploadInstructions)||v.uploadInstructions.length===0||v.uploadInstructions.length>10||typeof v.uploadToken!=="string")throw Error("upload_schema");
 let offset=0;const parts=[];
 for(const i of v.uploadInstructions){
 const url=new URL(i.uploadUrl);if(url.protocol!=="https:"||url.hostname!=="www.linkedin.com"||!url.pathname.startsWith("/dms-uploads/")||url.username||url.password||url.port||!Number.isSafeInteger(i.firstByte)||!Number.isSafeInteger(i.lastByte)||i.firstByte!==offset||i.lastByte<i.firstByte||i.firstByte>=j.byte_size||i.lastByte-i.firstByte>4194303)throw Error("upload_instruction");
 // LinkedIn signed upload URL only, no bearer or service credentials forwarded.
 r=await fetch(url,{method:"PUT",headers:{"Content-Type":"application/octet-stream"},body:bytes.slice(i.firstByte,Math.min(i.lastByte+1,j.byte_size)),redirect:"error",signal:AbortSignal.timeout(25000)});
 if(!r.ok)throw Error("part_rejected");let etag=r.headers.get("ETag");if(!etag||etag.length>4000)throw Error("part_etag");etag=etag.replace(/^"|"$/g,"");parts.push(etag);offset=Math.min(i.lastByte+1,j.byte_size);
 }
 if(offset!==j.byte_size)throw Error("part_coverage");
 r=await linked(t,"videos?action=finalizeUpload","POST",{finalizeUploadRequest:{video:v.video,uploadToken:v.uploadToken,uploadedPartIds:parts}});if(r.status!==200)throw Error("finalize_rejected");
 if(await rpc("video_worker_uploaded",{p_job:j.job_id,p_attempt:j.attempt,p_video:v.video})!==true)throw Error("upload_record");
 return output(200,{state:"processing"});
}
async function finish(j:any,state:string,code:string,post:string|null=null){try{if(await rpc("video_worker_finish",{p_job:j.job_id,p_attempt:j.attempt,p_state:state,p_post:post,p_code:code})===true)return output(200,{state});}catch{}return output(503,{state:"unconfirmed"});}
async function check(j:any,t:string){
 if(!VIDEO.test(j.provider_video))return finish(j,"failed","video_urn_invalid");
 const r=await linked(t,"videos/"+encodeURIComponent(j.provider_video),"GET");if(r.status!==200)return finish(j,"failed","video_status_rejected");
 const v=await r.json();if(v.owner!==j.destination_urn||v.id!==j.provider_video)return finish(j,"failed","video_owner_mismatch");
 if(v.status==="PROCESSING_FAILED"||v.status==="FAILED")return finish(j,"failed","video_processing_failed");
 if(v.status!=="AVAILABLE"||Date.now()<Date.parse(j.scheduled_at)){const ok=await rpc("video_worker_checked",{p_job:j.job_id,p_attempt:j.attempt,p_available:v.status==="AVAILABLE"});return output(ok===true?200:409,{state:v.status==="AVAILABLE"?"ready":"processing"});}
 if(Date.now()>=Date.parse(j.publish_before))return finish(j,"failed","window_expired");
 if(await rpc("video_worker_begin",{p_job:j.job_id,p_attempt:j.attempt,p_video:j.provider_video,p_token_updated:j.token_updated_at})!==true)return output(409,{state:"not_authorized"});
 // Once begin is committed, no retry or fallback is possible.
 if(Date.now()>=Date.parse(j.publish_before))return finish(j,"failed","window_expired");
 try{
 const response=await linked(t,"posts","POST",{author:j.destination_urn,commentary:j.caption,visibility:"PUBLIC",distribution:{feedDistribution:"MAIN_FEED",targetEntities:[],thirdPartyDistributionChannels:[]},content:{media:{title:j.title,id:j.provider_video}},lifecycleState:"PUBLISHED",isReshareDisabledByAuthor:false});
 let id=response.headers.get("x-restli-id");try{if(id)id=decodeURIComponent(id);}catch{id=null;}
 if(response.status===201&&id&&POST.test(id))return finish(j,"succeeded","created",id);
 if([400,401,403,404,405,413,422,429].includes(response.status))return finish(j,"failed","provider_rejected");
 return finish(j,"uncertain","provider_result_unconfirmed");
 }catch{return finish(j,"uncertain","provider_result_unconfirmed");}
}
async function tick(req:Request){
 const ts=req.headers.get("X-Ramach-Timestamp")??"",nonce=req.headers.get("X-Ramach-Nonce")??"",sig=req.headers.get("X-Ramach-Signature")??"";
 if(!/^\d{10}$/.test(ts)||! /^[a-f0-9]{32}$/.test(nonce)||!HEX.test(sig))return output(401,{ok:false});
 const j=await rpc("video_worker_claim",{p_ts:ts,p_nonce:nonce,p_sig:sig});if(j?.denied)return output(401,{ok:false});if(j?.idle)return output(200,{state:"idle"});
 if(!valid(j))return output(409,{state:"invalid"});
 try{const t=await decrypt(j);return j.action==="upload"?await upload(j,t):await check(j,t);}catch{return finish(j,"failed","prepublication_step_failed");}
}
Deno.serve(async req=>{try{if(req.method!=="POST")return output(405,{ok:false});return new URL(req.url).pathname.endsWith("/stage")?await stage(req):await tick(req);}catch{return output(500,{ok:false});}});