// Ramach Publisher, project siagiqpnozynunfeavcv only. No credentials are committed.
export const PROJECT_URL="https://siagiqpnozynunfeavcv.supabase.co";
export const REDIRECT_URI=PROJECT_URL+"/functions/v1/linkedin-oauth-callback";
export const HUB_ORIGIN="https://maxlightner.github.io";
export const LINKEDIN_SCOPE="openid profile w_member_social";
export const REQUIRED_SCOPES=LINKEDIN_SCOPE.split(" ");
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
export const STATE_PATTERN=/^[A-Za-z0-9_-]{43}$/;

export function json(body:unknown,status=200,cors=false):Response {
 const headers:Record<string,string>={"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store","Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff"};
 if(cors){headers["Access-Control-Allow-Origin"]=HUB_ORIGIN;headers["Vary"]="Origin";headers["Access-Control-Allow-Methods"]="POST, OPTIONS";headers["Access-Control-Allow-Headers"]="Authorization, apikey, Content-Type, X-Client-Info";}
 return new Response(JSON.stringify(body),{status,headers});
}
export function plain(text:string,status=200):Response {
 return new Response(text,{status,headers:{"Content-Type":"text/plain; charset=utf-8","Cache-Control":"no-store","Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff","Content-Security-Policy":"default-src 'none'; frame-ancestors 'none'"}});
}
function assertProject():void {
 const envUrl=Deno.env.get("SUPABASE_URL")?.replace(/\/$/,"");
 if(envUrl!==PROJECT_URL)throw new Error("Project configuration mismatch");
}
function namedKey(name:string):string|null {
 try{const obj=JSON.parse(Deno.env.get(name)??"{}");return typeof obj.default==="string"?obj.default:null;}catch{return null;}
}
function authKey():string {
 assertProject();
 const key=namedKey("SUPABASE_PUBLISHABLE_KEYS")??Deno.env.get("SUPABASE_ANON_KEY");
 if(!key)throw new Error("Auth key missing");
 return key;
}
function adminHeaders():HeadersInit {
 assertProject();
 const key=namedKey("SUPABASE_SECRET_KEYS")??Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
 if(!key)throw new Error("Admin key missing");
 return key.startsWith("sb_secret_")?{apikey:key,"Content-Type":"application/json"}:{apikey:key,Authorization:"Bearer "+key,"Content-Type":"application/json"};
}
export async function currentUser(request:Request):Promise<string|null> {
 const bearer=request.headers.get("Authorization");
 if(!bearer||!/^Bearer [A-Za-z0-9_.-]{30,8192}$/.test(bearer)||bearer.includes("sb_publishable_")||bearer.includes("sb_secret_"))return null;
 try{
  const res=await fetch(PROJECT_URL+"/auth/v1/user",{method:"GET",headers:{apikey:authKey(),Authorization:bearer},redirect:"error",signal:AbortSignal.timeout(10000)});
  if(!res.ok)return null;
  const user=await res.json();
  return typeof user.id==="string"&&uuid.test(user.id)&&user.email_confirmed_at?user.id:null;
 }catch{return null;}
}
export async function adminRpc(name:"publisher_issue_linkedin_state"|"publisher_consume_linkedin_state"|"publisher_store_linkedin_connection",payload:Record<string,unknown>):Promise<unknown> {
 const res=await fetch(PROJECT_URL+"/rest/v1/rpc/"+name,{method:"POST",headers:adminHeaders(),body:JSON.stringify(payload),redirect:"error",signal:AbortSignal.timeout(15000)});
 if(!res.ok)throw new Error("Backend authorization service failed");
 return res.json();
}
function toBase64(bytes:Uint8Array):string {
 let s="";for(const byte of bytes)s+=String.fromCharCode(byte);
 return btoa(s);
}
export function randomState():string {return toBase64(crypto.getRandomValues(new Uint8Array(32))).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");}
export async function stateHash(state:string):Promise<string> {
 const hash=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(state));
 return Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,"0")).join("");
}
function encryptionBytes():Uint8Array {
 const raw=Deno.env.get("PUBLISHER_TOKEN_KEY_B64");
 if(!raw||! /^[A-Za-z0-9+/]{43}=$/.test(raw))throw new Error("Token encryption key missing");
 const bytes=Uint8Array.from(atob(raw),c=>c.charCodeAt(0));
 if(bytes.length!==32)throw new Error("Token encryption key invalid");
 return bytes;
}
export function linkedInConfig():{clientId:string,clientSecret:string} {
 assertProject();
 const clientId=(Deno.env.get("LINKEDIN_CLIENT_ID")??Deno.env.get("linkedin ID"))?.trim();
 const clientSecret=(Deno.env.get("LINKEDIN_CLIENT_SECRET")??Deno.env.get("linkedin client secret"))?.trim();
 if(!clientId||!clientSecret||!/^[A-Za-z0-9_-]{3,200}$/.test(clientId)||clientSecret.length<6)throw new Error("LinkedIn client credentials not configured");
 encryptionBytes();
 adminHeaders();
 return {clientId,clientSecret};
}
export async function encryptToken(token:string,owner:string,sub:string):Promise<{ciphertext:string,nonce:string}> {
 const key=await crypto.subtle.importKey("raw",encryptionBytes(),{name:"AES-GCM"},false,["encrypt"]);
 const iv=crypto.getRandomValues(new Uint8Array(12));
 const aad=new TextEncoder().encode("ramach-publisher|"+PROJECT_URL+"|linkedin|"+owner+"|"+sub+"|v1");
 const cipher=await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:aad},key,new TextEncoder().encode(token));
 return {ciphertext:toBase64(new Uint8Array(cipher)),nonce:toBase64(iv)};
}
export function validUuid(value:unknown): value is string {return typeof value==="string"&&uuid.test(value);}
