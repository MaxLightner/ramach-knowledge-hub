-- Additive independent video publisher. No changes to existing text scheduler. Private exact approval; activation separate.
begin;
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types) values('ramach-private-video','ramach-private-video',false,20971520,array['video/mp4']);
create policy publisher_private_video_deny_clients on storage.objects as restrictive for all to anon,authenticated using (bucket_id<>'ramach-private-video') with check (bucket_id<>'ramach-private-video');
create table publisher_private.video_config(singleton boolean primary key default true check(singleton),enabled boolean not null default false,signing_key bytea not null check(octet_length(signing_key)=32));
insert into publisher_private.video_config values(true,false,extensions.gen_random_bytes(32));
create table publisher_private.video_nonces(nonce text primary key,used_at timestamptz not null default now());
create table public.publisher_video_jobs(
 id uuid primary key default gen_random_uuid(),
 owner_id uuid not null references auth.users(id), account_id uuid not null references public.publisher_accounts(id),
 destination_urn text not null check(destination_urn ~ '^urn:li:person:[A-Za-z0-9_-]{1,200}$'),
 source_file text not null check(length(source_file) between 1 and 200), source_approval text not null unique check(length(source_approval) between 1 and 200),
 caption text not null check(length(trim(caption)) between 1 and 3000), title text not null check(length(trim(title)) between 1 and 160),
 sha256 text not null check(sha256 ~ '^[a-f0-9]{64}$'), byte_size integer not null check(byte_size between 75000 and 20971520),
 scheduled_at timestamptz not null, publish_before timestamptz not null,
 state text not null default 'awaiting_media' check(state in('awaiting_media','staging','queued','uploading','processing','ready','checking','attempting','succeeded','failed','uncertain','expired','cancelled')),
 approved_at timestamptz not null default now(), touched_at timestamptz not null default now(),
 attempt uuid, provider_video text check(provider_video is null or provider_video ~ '^urn:li:video:[A-Za-z0-9_-]{1,200}$'),
 provider_post text check(provider_post is null or provider_post ~ '^urn:li:(share|ugcPost):[0-9]+$'), outcome text,
 check(publish_before>scheduled_at and publish_before<=scheduled_at+interval '24 hours'),
 check((state='succeeded')=(provider_post is not null))
);
create table publisher_private.video_stage(job_id uuid primary key references public.publisher_video_jobs(id),cap_hash text not null check(cap_hash ~ '^[0-9a-f]{64}$'),expires_at timestamptz not null);
alter table publisher_private.video_config enable row level security;
alter table publisher_private.video_nonces enable row level security;
alter table publisher_private.video_stage enable row level security;
alter table public.publisher_video_jobs enable row level security;
revoke all on publisher_private.video_config,publisher_private.video_nonces,publisher_private.video_stage from public,anon,authenticated,service_role;
revoke all on public.publisher_video_jobs from public,anon,authenticated,service_role;
grant select on public.publisher_video_jobs to authenticated;
create policy video_owner_read on public.publisher_video_jobs for select to authenticated using(owner_id=auth.uid() and publisher_private.is_owner());
create index video_queue_state on public.publisher_video_jobs(state,scheduled_at);
create function publisher_private.video_valid(j public.publisher_video_jobs) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from publisher_private.workspace_owner o join auth.users u on u.id=o.owner_id join public.publisher_accounts a on a.owner_id=o.owner_id join publisher_private.linkedin_tokens t on t.account_id=a.id where o.owner_id=(j).owner_id and u.email_confirmed_at is not null and a.id=(j).account_id and a.platform='linkedin' and a.status='connected' and a.destination_urn=(j).destination_urn and 'w_member_social'=any(a.scopes) and a.token_expires_at>(j).publish_before);
$$;
-- trusted service only; exact direct chat approval evidence, never simulate an Auth session.
create function public.video_admin_authorize(p_owner uuid,p_account uuid,p_destination text,p_file text,p_approval text,p_caption text,p_title text,p_sha text,p_size integer,p_at timestamptz,p_before timestamptz,p_cap_hash text,p_confirmation text) returns uuid language plpgsql security definer set search_path='' as $$
declare j public.publisher_video_jobs;
begin
 if p_confirmation is distinct from 'VERIFIED_OWNER_DIRECT_CHAT_APPROVAL_OF_EXACT_LINKEDIN_VIDEO' or p_at<now()+interval '5 minutes' then raise exception 'authorization invalid'; end if;
 insert into public.publisher_video_jobs(owner_id,account_id,destination_urn,source_file,source_approval,caption,title,sha256,byte_size,scheduled_at,publish_before)
 values(p_owner,p_account,p_destination,p_file,p_approval,p_caption,p_title,p_sha,p_size,p_at,p_before) returning * into j;
 if not publisher_private.video_valid(j) then raise exception 'destination invalid'; end if;
 insert into publisher_private.video_stage(job_id,cap_hash,expires_at) values(j.id,p_cap_hash,now()+interval '60 minutes');
 return j.id;
end $$;
create function public.video_stage_claim(p_job uuid,p_hash text,p_size integer,p_sha text) returns boolean language plpgsql security definer set search_path='' as $$
declare j public.publisher_video_jobs;
begin
 select * into j from public.publisher_video_jobs where id=p_job and state='awaiting_media' for update;
 if not found or j.byte_size<>p_size or j.sha256<>p_sha or not publisher_private.video_valid(j) then return false; end if;
 delete from publisher_private.video_stage where job_id=p_job and cap_hash=p_hash and expires_at>now();
 if not found then return false; end if;
 update public.publisher_video_jobs set state='staging',touched_at=now() where id=p_job;return true;
end $$;
create function public.video_stage_finish(p_job uuid,p_ok boolean) returns boolean language plpgsql security definer set search_path='' as $$
begin
 update public.publisher_video_jobs set state=case when p_ok then 'queued' else 'failed' end,touched_at=now(),outcome=case when p_ok then null else 'storage_failed' end where id=p_job and state='staging';return found;
end $$;
create function public.video_worker_claim(p_ts text,p_nonce text,p_sig text) returns jsonb language plpgsql security definer set search_path='' as $$
declare k bytea;j public.publisher_video_jobs; t publisher_private.linkedin_tokens;prev text;
begin
 select signing_key into k from publisher_private.video_config where enabled;
 if k is null or p_ts !~ '^[0-9]{10}$' or p_nonce !~ '^[a-f0-9]{32}$' or p_sig !~ '^[a-f0-9]{64}$' or abs(extract(epoch from now())-p_ts::bigint)>120 then return jsonb_build_object('denied',true);end if;
 if encode(extensions.hmac(convert_to(p_ts||'.'||p_nonce,'UTF8'),k,'sha256'),'hex')<>p_sig then return jsonb_build_object('denied',true);end if;
 insert into publisher_private.video_nonces(nonce) values(p_nonce) on conflict do nothing;
 if not found then return jsonb_build_object('denied',true);end if;
 delete from publisher_private.video_nonces where used_at<now()-interval '10 minutes';
 update public.publisher_video_jobs set state='uncertain',outcome='worker_lost_after_post_attempt',touched_at=now() where state='attempting' and touched_at<now()-interval '3 minutes';
 update public.publisher_video_jobs set state='failed',outcome='worker_lost_before_post',touched_at=now() where state in('staging','uploading','checking') and touched_at<now()-interval '5 minutes';
 update public.publisher_video_jobs set state='expired',outcome='window_expired',touched_at=now() where state in('awaiting_media','queued','processing','ready') and publish_before<=now();
 select * into j from public.publisher_video_jobs v where ((v.state='queued' and v.scheduled_at<now()+interval '2 hours') or (v.state='processing' and v.touched_at<now()-interval '45 seconds') or (v.state='ready' and v.scheduled_at<=now())) and v.publish_before>now() order by v.scheduled_at limit 1 for update skip locked;
 if not found then return jsonb_build_object('idle',true);end if;
 if not publisher_private.video_valid(j) then update public.publisher_video_jobs set state='failed',outcome='authorization_or_token_invalid',touched_at=now() where id=j.id;return jsonb_build_object('idle',true);end if;
 prev:=j.state;
 update public.publisher_video_jobs set state=case when prev='queued' then 'uploading' else 'checking' end,attempt=gen_random_uuid(),touched_at=now() where id=j.id returning * into j;
 select * into t from publisher_private.linkedin_tokens where account_id=j.account_id;
 return jsonb_build_object('job_id',j.id,'attempt',j.attempt,'action',case when prev='queued' then 'upload' else 'check' end,'owner_id',j.owner_id,'destination_urn',j.destination_urn,'caption',j.caption,'title',j.title,'sha256',j.sha256,'byte_size',j.byte_size,'provider_video',j.provider_video,'scheduled_at',j.scheduled_at,'publish_before',j.publish_before,'token_ciphertext',t.ciphertext,'token_nonce',t.nonce,'token_updated_at',t.updated_at);
end $$;
create function public.video_worker_uploaded(p_job uuid,p_attempt uuid,p_video text) returns boolean language plpgsql security definer set search_path='' as $$
begin
 update public.publisher_video_jobs set state='processing',provider_video=p_video,touched_at=now() where id=p_job and attempt=p_attempt and state='uploading';return found;
end $$;
create function public.video_worker_checked(p_job uuid,p_attempt uuid,p_available boolean) returns boolean language plpgsql security definer set search_path='' as $$
begin
 update public.publisher_video_jobs set state=case when p_available then 'ready' else 'processing' end,touched_at=now() where id=p_job and attempt=p_attempt and state='checking';return found;
end $$;
create function public.video_worker_begin(p_job uuid,p_attempt uuid,p_video text,p_token_updated timestamptz) returns boolean language plpgsql security definer set search_path='' as $$
declare j public.publisher_video_jobs;
begin
 if not (select enabled from publisher_private.video_config) then return false;end if;
 select * into j from public.publisher_video_jobs where id=p_job and attempt=p_attempt and state='checking' for update;
 if not found or j.provider_video is distinct from p_video or now()<j.scheduled_at or now()>=j.publish_before or not publisher_private.video_valid(j) then return false;end if;
 perform 1 from public.publisher_accounts a join publisher_private.linkedin_tokens t on t.account_id=a.id where a.id=j.account_id and t.updated_at=p_token_updated for update of a,t;
 if not found or not publisher_private.video_valid(j) then return false;end if;
 update public.publisher_video_jobs set state='attempting',touched_at=now() where id=j.id;return true;
end $$;
create function public.video_worker_finish(p_job uuid,p_attempt uuid,p_state text,p_post text,p_code text) returns boolean language plpgsql security definer set search_path='' as $$
begin
 if p_state not in('failed','uncertain','succeeded') or p_code !~ '^[a-z0-9_]{1,80}$' or (p_state='succeeded' and coalesce(p_post,'') !~ '^urn:li:(share|ugcPost):[0-9]+$') then return false;end if;
 update public.publisher_video_jobs set state=p_state,provider_post=case when p_state='succeeded' then p_post else null end,outcome=p_code,touched_at=now() where id=p_job and attempt=p_attempt and (state='attempting' or (state in('uploading','checking') and p_state='failed'));return found;
end $$;
create function public.video_owner_cancel(p_job uuid) returns boolean language plpgsql security definer set search_path='' as $$
begin
 if not publisher_private.is_owner() or not exists(select 1 from auth.sessions s where s.user_id=auth.uid() and s.id::text=auth.jwt()->>'session_id') then raise exception 'not authorized';end if;
 update public.publisher_video_jobs set state='cancelled',touched_at=now(),outcome='owner_cancelled' where id=p_job and owner_id=auth.uid() and state in('awaiting_media','staging','queued','uploading','processing','ready','checking');return found;
end $$;
create function publisher_private.video_tick() returns void language plpgsql security definer set search_path='' as $$
declare k bytea;ts text;n text;sig text;
begin
 select signing_key into k from publisher_private.video_config where enabled;
 if k is null or not exists(select 1 from public.publisher_video_jobs where state in('processing','uploading','checking','attempting','staging') or (state in('queued','ready','awaiting_media') and scheduled_at<=now()+interval '2 hours')) then return;end if;
 ts:=floor(extract(epoch from clock_timestamp()))::bigint::text;n:=encode(extensions.gen_random_bytes(16),'hex');sig:=encode(extensions.hmac(convert_to(ts||'.'||n,'UTF8'),k,'sha256'),'hex');
 perform net.http_post(url:='https://siagiqpnozynunfeavcv.supabase.co/functions/v1/linkedin-video-worker',headers:=jsonb_build_object('Content-Type','application/json','X-Ramach-Timestamp',ts,'X-Ramach-Nonce',n,'X-Ramach-Signature',sig),body:='{}'::jsonb,timeout_milliseconds:=120000);
end $$;
revoke all on function publisher_private.video_valid(public.publisher_video_jobs),publisher_private.video_tick() from public,anon,authenticated,service_role;
do $$declare f record;begin for f in select p.oid::regprocedure sig,p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'video_%' loop execute format('revoke all on function %s from public,anon,authenticated,service_role',f.sig);execute format('grant execute on function %s to %I',f.sig,case when f.proname='video_owner_cancel' then 'authenticated' else 'service_role' end);end loop;end $$;
commit;