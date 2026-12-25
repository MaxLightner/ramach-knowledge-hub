-- Ramach Publisher TEXT scheduler, additive migration. Apply only to project siagiqpnozynunfeavcv.
-- Deliberately disabled. Existing approvals/jobs remain held and never auto-launch.
begin;
create extension if not exists pgcrypto with schema extensions;
do $$ begin
 if to_regprocedure('extensions.hmac(bytea,bytea,text)') is null or to_regprocedure('extensions.gen_random_bytes(integer)') is null then
   raise exception 'pgcrypto must be available in the extensions schema';
 end if;
end $$;

create table publisher_private.scheduler_config(
 singleton boolean primary key default true check(singleton),
 enabled boolean not null default false,
 signing_key bytea not null check(octet_length(signing_key)=32),
 created_at timestamptz not null default now()
);
insert into publisher_private.scheduler_config(singleton,enabled,signing_key)
values(true,false,extensions.gen_random_bytes(32));
create table publisher_private.scheduler_nonces(
 nonce text primary key check(nonce ~ '^[a-f0-9]{32}$'),
 used_at timestamptz not null default now()
);
alter table publisher_private.scheduler_config enable row level security;
alter table publisher_private.scheduler_nonces enable row level security;
revoke all on publisher_private.scheduler_config,publisher_private.scheduler_nonces from public,anon,authenticated,service_role;

create table public.publisher_publication_authorizations(
 id uuid primary key default gen_random_uuid(),
 approval_id uuid not null unique references public.publisher_approvals(id) on delete restrict,
 version_id uuid not null unique references public.publisher_versions(id) on delete restrict,
 owner_id uuid not null default auth.uid() references auth.users(id) on delete restrict,
 account_id uuid not null references public.publisher_accounts(id) on delete restrict,
 destination_urn text not null,
 review_digest text not null check(review_digest ~ '^[a-f0-9]{64}$'),
 visibility text not null check(visibility='PUBLIC'),
 authorization_text text not null check(authorization_text='AUTHORIZE_PUBLIC_LINKEDIN_TEXT_PUBLICATION_OF_EXACT_VERSION_AT_APPROVED_WINDOW'),
 scheduled_at timestamptz not null,
 publish_before timestamptz not null,
 authorized_at timestamptz not null default now()
);
alter table public.publisher_publication_authorizations enable row level security;
revoke all on public.publisher_publication_authorizations from public,anon,authenticated;
grant select on public.publisher_publication_authorizations to authenticated;
grant insert(approval_id,version_id,review_digest,visibility,authorization_text) on public.publisher_publication_authorizations to authenticated;
create policy owner_read_publication_authorizations on public.publisher_publication_authorizations for select to authenticated
 using((select publisher_private.is_owner()) and owner_id=(select auth.uid()));
create policy owner_create_publication_authorization on public.publisher_publication_authorizations for insert to authenticated
 with check((select publisher_private.is_owner()) and owner_id=(select auth.uid()));
create index publisher_publication_authorizations_owner_idx on public.publisher_publication_authorizations(owner_id);
create index publisher_publication_authorizations_account_idx on public.publisher_publication_authorizations(account_id);

alter table public.publisher_jobs drop constraint publisher_jobs_state_check;
alter table public.publisher_jobs
 add column publication_auth_id uuid unique references public.publisher_publication_authorizations(id) on delete restrict,
 add column attempt_id uuid unique,
 add column claimed_at timestamptz,
 add column attempt_started_at timestamptz,
 add column completed_at timestamptz,
 add column provider_status integer check(provider_status between 100 and 599),
 add column provider_post_urn text,
 add column outcome_code text;
alter table public.publisher_jobs add constraint publisher_jobs_state_check check(state in
 ('held','cancelled','scheduled','claimed','attempting','succeeded','failed','uncertain','expired'));
alter table public.publisher_jobs add constraint publisher_jobs_authorization_check check(
  state in ('held','cancelled') or publication_auth_id is not null);
alter table public.publisher_jobs add constraint publisher_jobs_success_check check(
  (state='succeeded' and provider_post_urn is not null and provider_status is not null and provider_status=201 and provider_post_urn ~ '^urn:li:(share|ugcPost):[0-9]+$')
  or (state<>'succeeded' and provider_post_urn is null));
create index publisher_jobs_scheduled_idx on public.publisher_jobs(run_at,id) where state='scheduled';
create index publisher_jobs_inflight_idx on public.publisher_jobs(claimed_at) where state in ('claimed','attempting');

-- Exactly the version digest algorithm of the deployed foundation migration.
create function publisher_private.compute_version_digest(v public.publisher_versions) returns text
language sql stable set search_path='' as $$
 select encode(sha256(convert_to(jsonb_build_object(
  'draft_id',(v).draft_id,'version',(v).version,'platform',(v).platform,'account_id',(v).account_id,
  'destination_urn',(v).destination_urn,'caption',(v).caption,'media_id',(v).media_id,
  'media_path',(v).media_object_path,'media_sha256',(v).media_sha256,
  'scheduled_at_utc',to_char((v).scheduled_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
  'publish_before_utc',to_char((v).publish_before at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
 )::text,'UTF8')),'hex')
$$;
revoke all on function publisher_private.compute_version_digest(public.publisher_versions) from public,anon,authenticated,service_role;

-- Owner explicitly authorizes real public publishing only AFTER reviewing a held approval.
-- This trigger can only run through an authenticated owner insert, with a current Auth session.
create function publisher_private.check_publication_authorization() returns trigger language plpgsql security definer set search_path='' as $$
declare v public.publisher_versions%rowtype; a public.publisher_accounts%rowtype; j public.publisher_jobs%rowtype; sid text;
begin
 if not publisher_private.is_owner() then raise exception 'Owner authorization required' using errcode='42501'; end if;
 sid:=auth.jwt()->>'session_id';
 if sid is null or sid !~ '^[0-9a-fA-F-]{36}$' then raise exception 'Active authenticated owner session required' using errcode='42501'; end if;
 if not exists(select 1 from auth.sessions s join auth.users u on u.id=s.user_id where s.id=sid::uuid and s.user_id=auth.uid() and u.email_confirmed_at is not null)
 then raise exception 'Active authenticated owner session required' using errcode='42501'; end if;
 new.owner_id:=auth.uid();
 select * into v from public.publisher_versions where id=new.version_id and owner_id=new.owner_id;
 if not found then raise exception 'Version unavailable' using errcode='42501'; end if;
 perform 1 from public.publisher_drafts where id=v.draft_id and owner_id=new.owner_id for update;
 if not found then raise exception 'Draft unavailable' using errcode='42501'; end if;
 if new.review_digest is distinct from v.review_digest or v.review_digest is distinct from publisher_private.compute_version_digest(v)
    or exists(select 1 from public.publisher_versions x where x.draft_id=v.draft_id and x.version>v.version)
 then raise exception 'Only the exact latest version can be authorized'; end if;
 if v.platform<>'linkedin' or v.media_id is not null or v.media_object_path is not null or v.media_sha256 is not null
 then raise exception 'Automatic worker is restricted to LinkedIn text-only posts'; end if;
 if new.visibility is distinct from 'PUBLIC'
    or new.authorization_text is distinct from 'AUTHORIZE_PUBLIC_LINKEDIN_TEXT_PUBLICATION_OF_EXACT_VERSION_AT_APPROVED_WINDOW'
 then raise exception 'Explicit public publication consent required'; end if;
 if v.scheduled_at<=clock_timestamp()+interval '30 seconds' or v.publish_before<v.scheduled_at+interval '2 minutes' or v.publish_before>v.scheduled_at+interval '24 hours'
 then raise exception 'Schedule must be future with a publication window between two minutes and 24 hours'; end if;
 if not exists(select 1 from public.publisher_approvals a0 where a0.id=new.approval_id and a0.version_id=v.id and a0.owner_id=new.owner_id and a0.review_digest=v.review_digest)
    or exists(select 1 from public.publisher_revocations r where r.approval_id=new.approval_id)
 then raise exception 'A current exact review approval is required'; end if;
 select * into a from public.publisher_accounts where id=v.account_id and owner_id=new.owner_id for update;
 if not found or a.status<>'connected' or a.platform<>'linkedin' or a.destination_urn<>v.destination_urn
    or a.token_expires_at<v.publish_before or not (a.scopes @> array['openid','profile','w_member_social']::text[])
    or not exists(select 1 from publisher_private.linkedin_tokens t where t.account_id=a.id and t.key_version=1)
 then raise exception 'Verified destination and credential valid through window required'; end if;
 select * into j from public.publisher_jobs where approval_id=new.approval_id and version_id=v.id and owner_id=new.owner_id for update;
 if not found or j.state<>'held' or j.publication_auth_id is not null then raise exception 'Only an unexecuted held approval can be authorized'; end if;
 new.account_id:=v.account_id;new.destination_urn:=v.destination_urn;new.scheduled_at:=v.scheduled_at;new.publish_before:=v.publish_before;new.authorized_at:=clock_timestamp();
 return new;
end $$;
revoke all on function publisher_private.check_publication_authorization() from public,anon,authenticated,service_role;
create trigger publication_authorization_before_insert before insert on public.publisher_publication_authorizations
 for each row execute function publisher_private.check_publication_authorization();

create function publisher_private.schedule_explicit_authorization() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if not publisher_private.is_owner() or new.owner_id is distinct from auth.uid() then raise exception 'Owner authorization required' using errcode='42501'; end if;
 update public.publisher_jobs set state='scheduled',publication_auth_id=new.id,note='Explicit owner authorization; scheduled'
  where approval_id=new.approval_id and version_id=new.version_id and owner_id=new.owner_id and state='held' and publication_auth_id is null;
 if not found then raise exception 'Unable to schedule exact held job'; end if;
 return new;
end $$;
revoke all on function publisher_private.schedule_explicit_authorization() from public,anon,authenticated,service_role;
create trigger publication_authorization_after_insert after insert on public.publisher_publication_authorizations
 for each row execute function publisher_private.schedule_explicit_authorization();

-- Existing held-only triggers remain in place. New events also cancel scheduled or claimed jobs.
-- An attempting job might already have reached LinkedIn; its terminal outcome must be reconciled.
create function publisher_private.cancel_scheduled_on_new_version() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if not publisher_private.is_owner() or new.owner_id is distinct from auth.uid() then raise exception 'Owner authorization required' using errcode='42501'; end if;
 update public.publisher_jobs set state='cancelled',completed_at=clock_timestamp(),outcome_code='superseded',note='Superseded before dispatch'
   where draft_id=new.draft_id and version_id<>new.id and state in ('scheduled','claimed');
 return new;
end $$;
revoke all on function publisher_private.cancel_scheduled_on_new_version() from public,anon,authenticated,service_role;
create trigger publisher_version_cancel_scheduled after insert on public.publisher_versions for each row execute function publisher_private.cancel_scheduled_on_new_version();
create function publisher_private.cancel_scheduled_on_revocation() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if not publisher_private.is_owner() or new.owner_id is distinct from auth.uid() then raise exception 'Owner authorization required' using errcode='42501'; end if;
 update public.publisher_jobs set state='cancelled',completed_at=clock_timestamp(),outcome_code='revoked',note='Revoked before dispatch'
  where approval_id=new.approval_id and owner_id=new.owner_id and state in ('scheduled','claimed');
 return new;
end $$;
revoke all on function publisher_private.cancel_scheduled_on_revocation() from public,anon,authenticated,service_role;
create trigger publisher_revocation_cancel_scheduled after insert on public.publisher_revocations for each row execute function publisher_private.cancel_scheduled_on_revocation();

-- Check all immutable, identity, destination, schedule, and revocation gates at both claim and begin.
create function publisher_private.valid_dispatch(j public.publisher_jobs, at_time timestamptz) returns boolean
language sql stable set search_path='' as $$
 select exists(
   select 1 from public.publisher_publication_authorizations x
   join public.publisher_approvals a on a.id=x.approval_id and a.version_id=x.version_id and a.owner_id=x.owner_id
   join public.publisher_versions v on v.id=x.version_id and v.owner_id=x.owner_id
   join public.publisher_drafts d on d.id=v.draft_id and d.owner_id=x.owner_id
   join public.publisher_accounts c on c.id=v.account_id and c.owner_id=x.owner_id
   join publisher_private.workspace_owner o on o.owner_id=x.owner_id
   join auth.users u on u.id=o.owner_id and u.email_confirmed_at is not null
   join publisher_private.linkedin_tokens t on t.account_id=c.id and t.key_version=1
   where x.id=(j).publication_auth_id and x.approval_id=(j).approval_id and x.version_id=(j).version_id and x.owner_id=(j).owner_id and v.draft_id=(j).draft_id
     and x.review_digest=v.review_digest and a.review_digest=v.review_digest and v.review_digest=publisher_private.compute_version_digest(v)
     and x.account_id=v.account_id and x.destination_urn=v.destination_urn and c.destination_urn=v.destination_urn
     and x.visibility='PUBLIC' and x.authorization_text='AUTHORIZE_PUBLIC_LINKEDIN_TEXT_PUBLICATION_OF_EXACT_VERSION_AT_APPROVED_WINDOW'
     and v.platform='linkedin' and c.platform='linkedin' and c.destination_urn ~ '^urn:li:person:[A-Za-z0-9_-]{1,200}$'
     and v.media_id is null and v.media_sha256 is null and v.media_object_path is null
     and (j).run_at=v.scheduled_at and (j).deadline=v.publish_before and x.scheduled_at=v.scheduled_at and x.publish_before=v.publish_before
     and at_time>=(j).run_at and at_time<(j).deadline and c.status='connected' and c.token_expires_at>=(j).deadline
     and c.scopes @> array['openid','profile','w_member_social']::text[]
     and not exists(select 1 from public.publisher_versions n where n.draft_id=v.draft_id and n.version>v.version)
     and not exists(select 1 from public.publisher_revocations r where r.approval_id=a.id)
 )
$$;
revoke all on function publisher_private.valid_dispatch(public.publisher_jobs,timestamptz) from public,anon,authenticated,service_role;

create function publisher_private.scheduler_housekeeping() returns void language plpgsql set search_path='' as $$
begin
 -- No retry: an abandoned claim never dispatches; an abandoned attempt is uncertain forever.
 update public.publisher_jobs set state='failed',completed_at=clock_timestamp(),outcome_code='claim_abandoned',note='Claim expired before dispatch; no retry'
   where state='claimed' and claimed_at<clock_timestamp()-interval '2 minutes';
 update public.publisher_jobs set state='uncertain',completed_at=clock_timestamp(),outcome_code='attempt_abandoned',note='Dispatch outcome unknown; reconcile manually, never retry'
   where state='attempting' and attempt_started_at<clock_timestamp()-interval '2 minutes';
 update public.publisher_jobs set state='expired',completed_at=clock_timestamp(),outcome_code='window_expired',note='Publication window expired without dispatch'
   where state='scheduled' and deadline<=clock_timestamp();
 delete from publisher_private.scheduler_nonces where used_at<clock_timestamp()-interval '5 minutes';
end $$;
revoke all on function publisher_private.scheduler_housekeeping() from public,anon,authenticated,service_role;

-- The cron long-term HMAC key never leaves the private scheduler_config table.
-- Only a short-lived signed nonce travels in pg_net's HTTP queue; a successful claim consumes it once.
create function publisher_private.scheduler_mac(p_ts text,p_nonce text,p_key bytea) returns text
language sql immutable set search_path='' as $$
 select encode(extensions.hmac(convert_to('ramach-scheduler-v1:'||p_ts||':'||p_nonce,'UTF8'),p_key,'sha256'),'hex')
$$;
revoke all on function publisher_private.scheduler_mac(text,text,bytea) from public,anon,authenticated,service_role;
create function publisher_private.equal_mac(a text,b text) returns boolean language plpgsql immutable set search_path='' as $$
declare x bytea;y bytea;diff integer:=0;i int;
begin
 if a is null or b is null or a !~ '^[a-f0-9]{64}$' or b !~ '^[a-f0-9]{64}$' then return false; end if;
 x:=decode(a,'hex');y:=decode(b,'hex');
 for i in 0..31 loop diff:=diff | (get_byte(x,i) # get_byte(y,i)); end loop;
 return diff=0;
end $$;
revoke all on function publisher_private.equal_mac(text,text) from public,anon,authenticated,service_role;

create function public.publisher_scheduler_status() returns boolean
language sql stable security definer set search_path='' as $$
 select publisher_private.is_owner() and coalesce((select enabled from publisher_private.scheduler_config where singleton),false)
$$;
revoke all on function public.publisher_scheduler_status() from public,anon,authenticated;
grant execute on function public.publisher_scheduler_status() to authenticated;

-- Service-role-only RPC. HMAC validation + atomic nonce consumption + one locked claim are in one transaction.
create function public.publisher_scheduler_claim(p_ts text,p_nonce text,p_signature text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare cfg publisher_private.scheduler_config%rowtype;j public.publisher_jobs%rowtype;claim_id uuid;result jsonb;
begin
 if p_ts is null or p_ts !~ '^[0-9]{10}$' or p_nonce is null or p_nonce !~ '^[a-f0-9]{32}$' or p_signature is null
    or p_signature !~ '^[a-f0-9]{64}$' then return jsonb_build_object('authorized',false); end if;
 if abs(extract(epoch from clock_timestamp())-p_ts::bigint)>120 then return jsonb_build_object('authorized',false); end if;
 select * into cfg from publisher_private.scheduler_config where singleton;
 if not found or not cfg.enabled or not publisher_private.equal_mac(p_signature,publisher_private.scheduler_mac(p_ts,p_nonce,cfg.signing_key))
 then return jsonb_build_object('authorized',false); end if;
 insert into publisher_private.scheduler_nonces(nonce) values(p_nonce) on conflict do nothing;
 if not found then return jsonb_build_object('authorized',false); end if;
 perform publisher_private.scheduler_housekeeping();
 for j in select * from public.publisher_jobs where state='scheduled' and run_at<=clock_timestamp() and deadline>clock_timestamp()
   order by run_at,id limit 5 for update skip locked loop
   if not publisher_private.valid_dispatch(j,clock_timestamp()) then
     update public.publisher_jobs set state='cancelled',completed_at=clock_timestamp(),outcome_code='gate_failed',note='Publication gate failed before dispatch'
       where id=j.id and state='scheduled';
     continue;
   end if;
   claim_id:=gen_random_uuid();
   update public.publisher_jobs set state='claimed',attempt_id=claim_id,claimed_at=clock_timestamp(),note='Claimed; final gate pending'
    where id=j.id and state='scheduled';
   if not found then continue; end if;
   select jsonb_build_object('job_id',j.id,'attempt_id',claim_id,'owner_id',j.owner_id,'version_id',v.id,
     'review_digest',v.review_digest,'caption',v.caption,'destination_urn',v.destination_urn,'visibility','PUBLIC',
     'deadline',j.deadline,'token_ciphertext',t.ciphertext,'token_nonce',t.nonce,'token_updated_at',t.updated_at)
    into result from public.publisher_versions v join publisher_private.linkedin_tokens t on t.account_id=v.account_id where v.id=j.version_id;
   if result is null then
     update public.publisher_jobs set state='failed',completed_at=clock_timestamp(),outcome_code='preflight_failed',note='Validated token envelope unavailable; no retry' where id=j.id and state='claimed';
     continue;
   end if;
   return jsonb_build_object('authorized',true,'job',result);
 end loop;
 return jsonb_build_object('authorized',true,'job',null);
end $$;
revoke all on function public.publisher_scheduler_claim(text,text,text) from public,anon,authenticated;
grant execute on function public.publisher_scheduler_claim(text,text,text) to service_role;

-- Recheck after decryption immediately before dispatch. Locks draft then job then account/token.
-- This state transition is the final point after which external outcome may be unknown.
create function public.publisher_scheduler_begin(p_job uuid,p_attempt uuid,p_digest text,p_token_updated_at timestamptz) returns boolean
language plpgsql security definer set search_path='' as $$
declare j public.publisher_jobs%rowtype;draft uuid;account uuid;token_time timestamptz;digest text;
begin
 select draft_id into draft from public.publisher_jobs where id=p_job;
 if not found then return false;end if;
 perform 1 from public.publisher_drafts where id=draft for update;
 select * into j from public.publisher_jobs where id=p_job for update;
 if not found or j.state<>'claimed' or j.attempt_id is distinct from p_attempt then return false; end if;
 select account_id,review_digest into account,digest from public.publisher_versions where id=j.version_id;
 perform 1 from public.publisher_accounts where id=account for share;
 select updated_at into token_time from publisher_private.linkedin_tokens where account_id=account for share;
 if not coalesce((select enabled from publisher_private.scheduler_config where singleton),false)
    or token_time is distinct from p_token_updated_at or digest is distinct from p_digest
    or not publisher_private.valid_dispatch(j,clock_timestamp()) then
   update public.publisher_jobs set state=case when deadline<=clock_timestamp() then 'expired' else 'cancelled' end,
      completed_at=clock_timestamp(),outcome_code='final_gate_failed',note='Final gate failed; no external dispatch'
     where id=p_job and state='claimed';
   return false;
 end if;
 update public.publisher_jobs set state='attempting',attempt_started_at=clock_timestamp(),note='External submission may be in flight'
  where id=p_job and state='claimed' and attempt_id=p_attempt;
 return found;
end $$;
revoke all on function public.publisher_scheduler_begin(uuid,uuid,text,timestamptz) from public,anon,authenticated;
grant execute on function public.publisher_scheduler_begin(uuid,uuid,text,timestamptz) to service_role;

-- No response body or token logged. The worker can only finalize its exact one-attempt ID.
create function public.publisher_scheduler_finish(p_job uuid,p_attempt uuid,p_result text,p_status integer,p_post_urn text,p_code text) returns boolean
language plpgsql security definer set search_path='' as $$
declare j public.publisher_jobs%rowtype;
begin
 select * into j from public.publisher_jobs where id=p_job for update;
 if not found or j.attempt_id is distinct from p_attempt then return false;end if;
 if j.state='claimed' and p_result='failed' and p_code='preflight_failed' and p_status is null and p_post_urn is null then
  update public.publisher_jobs set state='failed',completed_at=clock_timestamp(),outcome_code='preflight_failed',note='Preflight failed; no external dispatch' where id=p_job;
  return true;
 end if;
 if j.state<>'attempting' then return false;end if;
 if p_result='succeeded' then
  if p_status is distinct from 201 or p_post_urn is null or p_post_urn !~ '^urn:li:(share|ugcPost):[0-9]+$' or p_code is distinct from 'created' then return false;end if;
 elsif p_result='failed' then
  if p_post_urn is not null then return false;end if;
  if p_code='deadline_before_send' then if p_status is not null then return false;end if;
  elsif p_code='provider_rejected' then if p_status is null or p_status not in (400,401,403,404,405,413,422,429) then return false;end if;
  else return false;end if;
 elsif p_result='uncertain' then
  if p_post_urn is not null or p_code is null or p_code not in ('network_unknown','unexpected_status','missing_provider_id') or (p_status is not null and p_status not between 100 and 599) then return false;end if;
 else return false;
 end if;
 update public.publisher_jobs set state=p_result,provider_status=p_status,provider_post_urn=p_post_urn,outcome_code=p_code,completed_at=clock_timestamp(),
   note=case when p_result='succeeded' then 'LinkedIn confirmed creation'
             when p_result='failed' and p_code='deadline_before_send' then 'Publication window elapsed before request; no external dispatch'
             when p_result='failed' then 'LinkedIn rejected submission; no automatic retry'
             else 'Publication outcome uncertain; reconcile manually; never retry' end
  where id=p_job;
 return true;
end $$;
revoke all on function public.publisher_scheduler_finish(uuid,uuid,text,integer,text,text) from public,anon,authenticated;
grant execute on function public.publisher_scheduler_finish(uuid,uuid,text,integer,text,text) to service_role;

-- Cron is installed/activated separately after worker verification. No network call when no due job.
create function publisher_private.scheduler_tick() returns void language plpgsql security definer set search_path='' as $$
declare cfg publisher_private.scheduler_config%rowtype;ts text;nonce text;sig text;
begin
 perform publisher_private.scheduler_housekeeping();
 select * into cfg from publisher_private.scheduler_config where singleton;
 if not found or not cfg.enabled then return;end if;
 if not exists(select 1 from public.publisher_jobs where state='scheduled' and run_at<=clock_timestamp() and deadline>clock_timestamp()) then return;end if;
 ts:=floor(extract(epoch from clock_timestamp()))::bigint::text;
 nonce:=encode(extensions.gen_random_bytes(16),'hex');
 sig:=publisher_private.scheduler_mac(ts,nonce,cfg.signing_key);
 perform net.http_post(url:='https://siagiqpnozynunfeavcv.supabase.co/functions/v1/linkedin-text-worker',
   headers:=jsonb_build_object('Content-Type','application/json','X-Ramach-Timestamp',ts,'X-Ramach-Nonce',nonce,'X-Ramach-Signature',sig),
   body:='{}'::jsonb,timeout_milliseconds:=30000);
end $$;
revoke all on function publisher_private.scheduler_tick() from public,anon,authenticated,service_role;
commit;
