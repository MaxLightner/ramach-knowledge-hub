import { adminRpc,encryptToken,linkedInConfig,plain,REDIRECT_URI,REQUIRED_SCOPES,STATE_PATTERN,stateHash,validUuid } from "./common.ts";
const denied="اتصال لینکدین کامل نشد. به صفحهٔ مدیریت راماچ برگردید و دوباره تلاش کنید. هیچ محتوایی منتشر نشده است.";
Deno.serve(async req=>{
 if(req.method!=="GET")return plain("Method not allowed.",405);
 // Fixed callback: never echo query parameters, OAuth code, state, provider errors or any secret.
 const params=new URL(req.url).searchParams;
 const states=params.getAll("state");
 if(states.length!==1||!STATE_PATTERN.test(states[0]))return plain(denied,400);
 let config:{clientId:string,clientSecret:string};
 try{config=linkedInConfig();}catch{return plain("تنظیم خصوصی اتصال هنوز کامل نیست. انتشار غیرفعال است.",503);}
 let owner:string;
 try{
  const result=await adminRpc("publisher_consume_linkedin_state",{p_state_hash:await stateHash(states[0])});
  if(!validUuid(result))return plain(denied,400);
  owner=result;
 }catch{return plain(denied,503);}
 // State is already consumed atomically. It cannot be replayed even on provider failure.
 const codes=params.getAll("code");
 if(params.has("error")||codes.length!==1||!codes[0]||codes[0].length>8192)return plain(denied,400);
 try{
  const tokenRes=await fetch("https://www.linkedin.com/oauth/v2/accessToken",{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({grant_type:"authorization_code",code:codes[0],redirect_uri:REDIRECT_URI,client_id:config.clientId,client_secret:config.clientSecret}),redirect:"error",signal:AbortSignal.timeout(15000)});
  if(!tokenRes.ok)return plain(denied,502);
  const token=await tokenRes.json();
  const access=token.access_token;
  if(typeof access!=="string"||access.length<10||access.length>16000||/[\r\n\s]/.test(access)||!Number.isSafeInteger(token.expires_in)||token.expires_in<1||token.expires_in>365*86400)return plain(denied,400);
  if(token.token_type!==undefined&&String(token.token_type).toLowerCase()!=="bearer")return plain(denied,400);
  // Fail closed if the token response does not confirm all requested member scopes.
  const scopes=typeof token.scope==="string"?[...new Set(token.scope.split(/[\s,]+/).filter(Boolean))]:[];
  if(!REQUIRED_SCOPES.every(scope=>scopes.includes(scope)))return plain("دسترسی‌های ضروری لینکدین به‌طور کامل تأیید نشد؛ اتصال برای انتشار ذخیره نشد.",403);
  const infoRes=await fetch("https://api.linkedin.com/v2/userinfo",{headers:{Authorization:"Bearer "+access,Accept:"application/json"},redirect:"error",signal:AbortSignal.timeout(15000)});
  if(!infoRes.ok)return plain(denied,502);
  const info=await infoRes.json();
  const sub=info.sub;
  if(typeof sub!=="string"||!/^[A-Za-z0-9_-]{1,200}$/.test(sub))return plain(denied,400);
  const display=typeof info.name==="string"?info.name.slice(0,160):"LinkedIn member";
  const encrypted=await encryptToken(access,owner,sub);
  const account=await adminRpc("publisher_store_linkedin_connection",{p_owner:owner,p_sub:sub,p_display_name:display,p_scopes:scopes,p_expires_at:new Date(Date.now()+token.expires_in*1000).toISOString(),p_ciphertext:encrypted.ciphertext,p_nonce:encrypted.nonce});
  if(!validUuid(account))return plain(denied,503);
  return plain("حساب لینکدین با موفقیت متصل شد. هیچ محتوایی منتشر نشده است. انتشار خودکار تا تکمیل و تأیید صف غیرفعال می‌ماند.");
 }catch{return plain(denied,502);}
});
