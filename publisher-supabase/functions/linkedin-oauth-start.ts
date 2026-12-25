import { adminRpc,currentUser,HUB_ORIGIN,json,linkedInConfig,LINKEDIN_SCOPE,randomState,REDIRECT_URI,stateHash } from "./common.ts";
Deno.serve(async req=>{
 const origin=req.headers.get("Origin");
 if(req.method==="OPTIONS")return origin===HUB_ORIGIN?json({},200,true):json({error:"Not allowed"},403);
 if(req.method!=="POST")return json({error:"Method not allowed"},405,origin===HUB_ORIGIN);
 if(origin&&origin!==HUB_ORIGIN)return json({error:"Not allowed"},403);
 const user=await currentUser(req);
 if(!user)return json({error:"Confirmed owner sign-in required"},401,true);
 let clientId:string;
 try{clientId=linkedInConfig().clientId;}catch(e){const allowed=["Project configuration mismatch","LinkedIn client credentials not configured","Token encryption key missing","Token encryption key invalid","Admin key missing"];const reason=e instanceof Error&&allowed.includes(e.message)?e.message:"Configuration check failed";console.warn("publisher_config_check: "+reason);return json({error:"LinkedIn setup incomplete",reason},503,true);}
 try{
  const state=randomState();
  const ok=await adminRpc("publisher_issue_linkedin_state",{p_owner:user,p_state_hash:await stateHash(state)});
  if(ok!==true)return json({error:"This account is not the enrolled owner."},403,true);
  const url=new URL("https://www.linkedin.com/oauth/v2/authorization");
  url.search=new URLSearchParams({response_type:"code",client_id:clientId,redirect_uri:REDIRECT_URI,state,scope:LINKEDIN_SCOPE}).toString();
  return json({authorizationUrl:url.href},200,true);
 }catch{console.warn("publisher_config_check: server state RPC failed");return json({error:"Unable to start the connection securely."},503,true);}
});
