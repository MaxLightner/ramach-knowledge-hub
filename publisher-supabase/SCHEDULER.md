# Ramach Publisher — TEXT-only automatic scheduler v1 (review)

**Only target Supabase project** siagiqpnozynunfeavcv. The schema and OAuth foundation are already deployed; no migration/run from any other project is supported. This code contains no owner credentials, long-lived signing key, LinkedIn token or private drafts.

## Release order
1. Verify existing schema, extension namespace, no currently scheduled job, and existing OAuth account metadata through authorized root connector. Apply `scheduler-migration.sql` as a second DB migration. It creates an encrypted-token-compatible, separate publication consent record and an initially disabled scheduler. It generates a 32-byte HMAC key inside SQL and stores it in an unexposed private table with no browser or service-role read grants. Never select/export that key.
2. Deploy Edge Function **linkedin-text-worker** to the exact project; `entrypoint_path=index.ts`, files [{name:"index.ts", content: contents of functions/linkedin-text-worker.ts}], verify_jwt=false. It accepts only short-lived signed cron nonce headers, calls only service-role RPCs, and makes at most one external posting request for a claimed explicit authorization. It uses the existing PUBLISHER_TOKEN_KEY_B64 decrypt key; do not rotate it or disclose it.
3. Verify missing/invalid timestamps/nonce/signature produce HTTP 401 without any job claim. Never create a real test posting. Use the checks below and mock tests; the actual LinkedIn publishing API must not be tested with arbitrary content.
4. Confirm the worker deployed and all new RLS/grants check out. Apply `scheduler-enable.sql` only to this same project after confirming the authorized user's intent to enable automation. It installs Supabase Cron/pg_net if missing, schedules one minute cadence, and enables the private config. It refuses if any authorized/in-flight scheduled work already exists during initial activation. Existing held review approvals remain held.
5. Verify cron job active and scheduler enabled without selecting signing material. Confirm queue remains empty/held until the owner explicitly authorizes a supported future post. Merge/release UI after backend checks; user can then explicitly choose public publication for an exact reviewed text version.

## Explicit approval boundary
- Existing review approval still creates **held**. Migration DOES NOT convert any held jobs into scheduled jobs.
- A new owner-only publication authorization must identify exact approval ID, immutable version ID and SHA-256 version digest, visibility PUBLIC (anyone on LinkedIn), exact stored account/URN, caption, scheduled start + deadline, and explicit consent literal. The UI presents all details before owner confirms. Media versions are rejected.
- The owner can revoke via the original approval. A newer version or revocation cancels held/scheduled/claimed jobs; a job already attempting may have reached the external service and cannot safely be promised to stop. It is never retried.
- The database requires the exact latest version, current owner Auth session when approving, matching digest recalculation, unrevoked approval, connected destination Account with exact URN and current scopes/expiry through window, verified encrypted token. Worker repeats checks after claim and just before final dispatch; pending jobs are scheduled by DB UTC, one due job per minute; window minimum two minutes, maximum 24 hours. A schedule is the window for starting an external request, not a guarantee of LinkedIn remote completion inside it.
- Execution after explicit authorization does not require the browser to stay open. Owner still must be enrolled and email-confirmed at dispatch; revoked approvals and superseded versions fail closed.

## One-attempt semantics
- SQL issues short-lived HMAC(timestamp + random nonce) per tick. The long-term key remains private in the database; only expiring proof travels in pg_net headers. Service RPC atomically consumes each nonce and uses SELECT FOR UPDATE SKIP LOCKED to claim at most one due job with random attempt ID. No request body controls the job. No Edge invocations when no due scheduled work.
- Worker decrypts the existing AES-GCM token using its owner/member-bound AAD, verifies exact claim shape, then calls final gate with attempt ID + digest + token update timestamp. The job enters attempting **before** external request. No state can transition back to scheduled. Abandoned claimed => failed; abandoned attempting => uncertain. A failed outcome or ambiguous network/5xx/response without ID is never automatically retried.
- Uses only official consumer Share on LinkedIn text API: POST https://api.linkedin.com/v2/ugcPosts (w_member_social), author exact connected Person URN, shareMediaCategory NONE, visibility PUBLIC, exact approved caption. Success only HTTP 201 and valid x-restli-id URN. No alternate endpoint, no redirect, no retry, no body/error/token logs. Some 4xx are explicit rejections; other ambiguous outcomes require manual reconciliation to avoid duplicates. If recording success fails after POST, the attempting job will become uncertain — do not create a new version to retry unless operator confirms no post exists.
- No image/video/media upload or caption generation. No company account or messaging.

## Safe verification (trusted SQL)
```sql
select c.relname,c.relrowsecurity,has_table_privilege('anon','public.'||c.relname,'SELECT') anon_read
from pg_class c join pg_namespace n on n.oid=c.relnamespace
where n.nspname='public' and c.relname like 'publisher_%' and c.relkind='r' order by c.relname;
select enabled from publisher_private.scheduler_config where singleton;
select count(*) as old_held_unconverted from public.publisher_jobs where state='held' and publication_auth_id is null;
select count(*) as explicitly_scheduled from public.publisher_jobs where state='scheduled' and publication_auth_id is not null;
select has_function_privilege('anon','public.publisher_scheduler_claim(text,text,text)','EXECUTE') as anon_can_claim,
 has_function_privilege('authenticated','public.publisher_scheduler_claim(text,text,text)','EXECUTE') as client_can_claim,
 has_function_privilege('authenticated','public.publisher_scheduler_begin(uuid,uuid,text,timestamptz)','EXECUTE') as client_can_begin,
 has_function_privilege('authenticated','public.publisher_scheduler_finish(uuid,uuid,text,integer,text,text)','EXECUTE') as client_can_finish,
 has_table_privilege('authenticated','public.publisher_jobs','UPDATE') as client_can_change_jobs,
 has_table_privilege('authenticated','publisher_private.scheduler_config','SELECT') as client_can_read_signing_secret;
```
Expected all anon/client privilege booleans false. Do not query private signing key. Test endpoint missing auth with POST empty JSON (HTTP 401); format-valid fake signatures also 401. Do not synthesize a valid signed cron tick or make test LinkedIn posts. After enable, verify only the named cron job and private config, not token/secret contents. Emergency pause: update publisher_private.scheduler_config set enabled=false where singleton; in-flight attempting outcomes may still complete.

References:
- LinkedIn Share on LinkedIn: https://learn.microsoft.com/linkedin/consumer/integrations/self-serve/share-on-linkedin
- Supabase scheduled Edge Functions: https://supabase.com/docs/guides/functions/schedule-functions
- Supabase pg_net: https://supabase.com/docs/guides/database/extensions/pg_net
- Supabase RLS: https://supabase.com/docs/guides/database/postgres/row-level-security

## Dashboard
The UI provides separate review (held only) and exact public LinkedIn text publication authorization actions. The confirmation displays caption, author URN, public visibility, and exact UTC/Tehran window. It will not authorize media. UI source keeps only a same-tab access JWT for at most 15 minutes, never refresh tokens or passwords, confirms Auth and owner RPC on restore, and opens LinkedIn consent in a separate tab. Do not merge dashboard UI before deploying the scheduler migration, as its new owner-only queries depend on that schema.

## Verification recorded during development
Twelve mocked worker scenarios passed (no valid headers, denied/replayed nonce, idle, begin gate denied, exact one successful mocked POST, missing provider ID, definite 429, ambiguous 500, timeout, decrypt failure without a send, encoded ID, and mismatched visibility). Browser script syntax and static no-localStorage/no-innerHTML checks passed. These are not actual LinkedIn posting tests; no real provider publication was attempted.
