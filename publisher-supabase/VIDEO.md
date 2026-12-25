# Independent LinkedIn personal video scheduler (source-ready)

Apply only to Ramach Publisher project siagiqpnozynunfeavcv. Does not modify existing text scheduler. No private file, approval, caption, account identity, or token in repo.

1. Apply video-migration.sql. New bucket is private, restrictive RLS denies all client access to its objects; service-only one-use staging and worker RPCs. Authenticated enrolled owner can read metadata, cancel before attempt. Verify RLS and grants. Existing pgcrypto, pg_net, pg_cron required.
2. Deploy functions/linkedin-video-worker.ts as linkedin-video-worker, entrypoint index.ts, verify_jwt=false. Existing server token encryption and service credential are reused. POST /functions/v1/linkedin-video-worker without headers or with fake valid-shape signature returns 401. POST /functions/v1/linkedin-video-worker/stage without capability returns 401. Do not exercise any valid post path as a test.
3. Trusted root verifies exact owner chat authorization, computes actual file SHA256 and byte count locally, selects exact account ID/URN from connected owner account metadata, verifies future UTC schedule. Generate 32-byte random hex capability locally, retain it only in private shell, compute SHA256 over its ASCII string. Use trusted SQL to call public.video_admin_authorize with named params p_owner, p_account, p_destination, p_file, p_approval (immutable verified chat message ID), p_caption, p_title, p_sha, p_size, p_at, p_before, p_cap_hash, p_confirmation='VERIFIED_OWNER_DIRECT_CHAT_APPROVAL_OF_EXACT_LINKEDIN_VIDEO'. No simulated owner UI JWT. Returns queue UUID. This does not send anything.
4. Stage exact approved MP4:
```sh
curl --fail-with-body --max-time 90 -X POST \
  -H "X-Video-Job: $JOB_ID" -H "X-Video-Stage-Capability: $CAP" \
  -H 'Content-Type: video/mp4' --data-binary "@$FILE" \
  https://siagiqpnozynunfeavcv.supabase.co/functions/v1/linkedin-video-worker/stage
```
Use no verbose output; capability is one-use, 60 minute expiry. Expected 200 and exact byte/hash; verify queue state queued and storage metadata size via trusted SQL, do not return raw credential. No public URLs.
5. Apply video-enable.sql once after checks. Separate minute cron HMAC key/nonce replay prevention. It preuploads approved bytes at most two hours before scheduled time, registers and finalizes private LinkedIn video asset, polls AVAILABLE and rechecks exact person owner. Only at/after scheduled time and before deadline can atomically transition to attempting and issue exactly one final /rest/posts request. No automatic retry or fallback after an ambiguous response. Processing/permission issues fail closed. Only 201 + valid post URN marks succeeded. Verify state and timestamp by owner-only read; notify only on actual outcome. Keep existing text cron unchanged.
6. Owner can cancel using video_owner_cancel before attempted post. Once attempting, cancellation cannot recall external submission; ambiguous outcome must be checked manually.

Uses official LinkedIn Videos API and Posts API, API version 202611, w_member_social for member-owned video, exact signed upload host, no token forwarded to upload URL. API entitlements and successful asset preparation must still be verified in real operation; no posting tests executed.

Refs: https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/videos-api?view=li-lms-2026-11; https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api?view=li-lms-2026-09; https://supabase.com/docs/guides/storage/serving/downloads.
