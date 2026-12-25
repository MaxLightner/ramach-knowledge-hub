# Ramach Publisher — secure foundation (not a live publisher)

Target exactly **Ramach Publisher**: Supabase project ref `siagiqpnozynunfeavcv`, URL `https://siagiqpnozynunfeavcv.supabase.co`. Do not run against any other project. This reviewed source contains no account IDs, access token, customer data, draft content, or client secret.

## LinkedIn setup
1. In the authorized LinkedIn developer app, open **Auth > Authorized redirect URLs** and add exactly:
   https://siagiqpnozynunfeavcv.supabase.co/functions/v1/linkedin-oauth-callback
   No trailing slash. Enable/provision **Sign In with LinkedIn using OpenID Connect** and **Share on LinkedIn**, for the member scopes `openid profile w_member_social`. This is member-only, not a company page grant.
2. In this Supabase project only, use **Edge Functions > Secrets** to set `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET`, and `PUBLISHER_TOKEN_KEY_B64` (32 cryptographically random bytes in standard Base64, e.g. `openssl rand -base64 32` on a trusted private machine). Do not paste these values into chat or GitHub. Once connections exist, do not rotate the encryption secret without migration/re-encryption.
3. Apply the SQL migration `migration.sql`. It creates a single-owner allowlist but deliberately leaves it **empty**. A trusted administrator must verify the owner's actual Supabase Auth user in **Authentication > Users**, ensure the email is confirmed, then enroll only that exact UUID via trusted SQL. Never auto-enroll the first user, accept caller claims, or use user-editable metadata.

```sql
insert into publisher_private.workspace_owner(singleton,owner_id)
select true,id from auth.users
where id = 'REPLACE_WITH_VERIFIED_AUTH_USER_UUID'::uuid and email_confirmed_at is not null;
```

After enrollment, the authenticated owner calls `publisher_owner_status()` and gets true; other authenticated users get false, and anonymous callers cannot call it. Do not share passwords or access tokens. There is no public sign-up workflow in the publisher foundation.

## Deploy Edge Functions (same project only)
For each call to Supabase deploy_edge_function, set:
- project_id: siagiqpnozynunfeavcv
- name: linkedin-oauth-start OR linkedin-oauth-callback
- entrypoint_path: index.ts
- verify_jwt: false
- files: an array containing index.ts (contents of corresponding source `functions/linkedin-oauth-start.ts` or `functions/linkedin-oauth-callback.ts`) and common.ts (contents of `functions/common.ts`).

Setting verify_jwt false is required for the provider callback and intentionally used for the start handler too. Start verifies the user's session against Supabase Auth and an owner allowlist before issuing a state. The callback verifies/consumes a one-use SHA-256 state (10-minute expiry), trades the authorization code for the LinkedIn token on a fixed endpoint, verifies scopes and member via official userinfo, then encrypts the token at rest with AES-256-GCM. Tokens never enter a browser response. The callback returns only generic success/failure; it cannot post. All RPCs handling state and secrets are service-role-only. No key is embedded in code.

## Verify before any account connection
- Call the callback URL without OAuth parameters: expected HTTP 400, no side effect.
- POST to linkedin-oauth-start without a session: expected HTTP 401, no state.
- Confirm the SQL below returns owner count zero before enrollment. Verify all exposed objects have RLS and anonymous users cannot read or grant approvals. Authenticate with the verified enrolled owner; only then use the start URL and allow that owner to complete their LinkedIn consent privately.
- No real connection is assumed until the callback actually succeeds, owner-only metadata shows a connected exact destination with valid scope/expiry, and the owner confirms that is the intended account. Never submit a test post.

```sql
select count(*) as enrolled_owners from publisher_private.workspace_owner;
select c.relname,c.relrowsecurity,has_table_privilege('anon','public.'||c.relname,'SELECT') as anon_read
from pg_class c join pg_namespace n on n.oid=c.relnamespace
where n.nspname='public' and c.relname like 'publisher_%' and c.relkind='r' order by c.relname;
select has_function_privilege('authenticated','public.publisher_issue_linkedin_state(uuid,text)','EXECUTE') as auth_can_issue_state,
       has_function_privilege('anon','public.publisher_consume_linkedin_state(text)','EXECUTE') as anon_can_consume,
       has_function_privilege('authenticated','public.publisher_store_linkedin_connection(uuid,text,text,text[],timestamptz,text,text)','EXECUTE') as auth_can_store_token,
       has_column_privilege('authenticated','public.publisher_versions','review_digest','INSERT') as client_can_write_digest,
       has_table_privilege('authenticated','public.publisher_jobs','UPDATE') as client_can_write_queue;
select count(*) as queued_jobs from public.publisher_jobs;
```

## Exact version, approval, and queue
- Drafts and immutable versions are visible only to the enrolled Auth owner, enforced by RLS. The server assigns increasing version numbers, destination URN, and SHA-256 over exact caption, normalized UTC timing, exact account, and verified media metadata; clients cannot supply the digest. A newer version cancels held jobs.
- Approvals require the owner session, exact current version/digest, enrolled destination verified through the end of the authorized future window, and a connected token with member posting scope. Approval creates one uniquely keyed **held** job. Revocation cancels a held job. A revoked approval cannot be silently re-used; version anew and review again.
- The migration supports only text and server-verified media metadata. Media upload, private storage, and actual media verification endpoint are not implemented. Do not treat public GitHub draft preview URLs as private media.
- **No publisher worker, cron trigger, automatic publication, production secret, or user enrollment is enabled by this source.** The job table only permits held/cancelled states. A future executor should claim atomically, re-check all owner/version/approval/revocation/destination/time/media/credential gates server-side, and prevent duplicates before any external action. The current branch is deliberately not a publisher.

## References
- LinkedIn authorization-code flow: https://learn.microsoft.com/linkedin/shared/authentication/authorization-code-flow
- LinkedIn OIDC userinfo: https://learn.microsoft.com/linkedin/consumer/integrations/self-serve/sign-in-with-linkedin-v2
- Supabase Edge Functions auth: https://supabase.com/docs/guides/functions/auth
- Supabase secrets: https://supabase.com/docs/guides/functions/secrets
- Supabase RLS: https://supabase.com/docs/guides/database/postgres/row-level-security

## Private dashboard route (source-ready, not yet merged)

`publisher.html` is a generic static login shell, not a data file. It calls this exact Supabase Auth and Data API only after sign-in, checks the owner RPC, and stores the session access token in memory only (cleared on sign-out, navigation, or back-forward-cache restoration). Password is posted only to the official project Auth URL. No signup, persisted token, draft content, service key, or OAuth client secret is included. Configure `publisher-config.js` with the *publishable* project's key (modern `sb_publishable_...` preferred, legacy JWT is accepted only with `role: anon`). A blank config leaves sign-in disabled. The authenticated user can create draft titles, add exact text versions for verified connected accounts, inspect immutable digests, approve the exact details into the held queue, and revoke. Video/media upload endpoint and publisher worker are still intentionally absent.

After backend isolation and owner enrollment are verified, the route can be opened at `/publisher-supabase/publisher.html` on the existing GitHub Pages origin; the existing homepage and public workspace remain unchanged. Do not publish the static route with a service-role/secret key under any circumstance.
