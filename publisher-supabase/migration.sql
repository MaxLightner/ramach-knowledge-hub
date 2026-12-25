-- Ramach Publisher: private, owner-only foundation. No owner is enrolled by this migration.
-- No worker, cron, or external publisher is enabled.
begin;
create schema publisher_private;
revoke all on schema publisher_private from public, anon, authenticated;
grant usage on schema publisher_private to authenticated;

create table publisher_private.workspace_owner (
  singleton boolean primary key default true check (singleton),
  owner_id uuid unique not null references auth.users(id) on delete restrict
);
create table publisher_private.linkedin_states (
  state_hash text primary key check (state_hash ~ '^[a-f0-9]{64}$'),
  owner_id uuid unique not null references publisher_private.workspace_owner(owner_id) on delete cascade,
  expires_at timestamptz not null
);
alter table publisher_private.workspace_owner enable row level security;
alter table publisher_private.linkedin_states enable row level security;
revoke all on all tables in schema publisher_private from public, anon, authenticated, service_role;

create function publisher_private.is_owner() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(select 1 from publisher_private.workspace_owner as o where o.owner_id=(select auth.uid()));
$$;
revoke all on function publisher_private.is_owner() from public, anon, authenticated;
grant execute on function publisher_private.is_owner() to authenticated;

create table public.publisher_accounts (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete restrict,
  platform text not null check(platform='linkedin'),
  destination_urn text not null check(destination_urn ~ '^urn:li:person:[A-Za-z0-9_-]{1,200}$'),
  display_name text not null check(char_length(display_name) between 1 and 160),
  scopes text[] not null,
  status text not null check(status in ('connected','disconnected')),
  token_expires_at timestamptz not null,
  connected_at timestamptz not null default now(),
  unique(owner_id,platform,destination_urn)
);
create table publisher_private.linkedin_tokens (
  account_id uuid primary key references public.publisher_accounts(id) on delete cascade,
  ciphertext text not null check(char_length(ciphertext) between 24 and 32768),
  nonce text not null check(char_length(nonce)=16),
  key_version integer not null check(key_version=1),
  updated_at timestamptz not null default now()
);
alter table publisher_private.linkedin_tokens enable row level security;
revoke all on publisher_private.linkedin_tokens from public, anon, authenticated, service_role;

-- Media metadata may only be inserted after a future trusted server verifies private bytes.
-- The MVP does not create a public storage bucket or an upload endpoint.
create table public.publisher_media (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete restrict,
  object_path text not null check(char_length(object_path) between 1 and 512),
  sha256 text not null check(sha256 ~ '^[a-f0-9]{64}$'),
  mime_type text not null check(mime_type in ('video/mp4','image/jpeg','image/png')),
  byte_size bigint not null check(byte_size>0),
  verified_at timestamptz not null,
  unique(owner_id,object_path,sha256)
);
create table public.publisher_drafts (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users(id) on delete restrict,
  title text not null check(char_length(trim(title)) between 1 and 160),
  created_at timestamptz not null default now()
);
create table public.publisher_versions (
  id uuid primary key default gen_random_uuid(),
  draft_id uuid not null references public.publisher_drafts(id) on delete restrict,
  owner_id uuid not null default auth.uid() references auth.users(id) on delete restrict,
  version integer not null check(version>0),
  account_id uuid not null references public.publisher_accounts(id) on delete restrict,
  platform text not null default 'linkedin' check(platform='linkedin'),
  destination_urn text not null,
  caption text not null check(char_length(trim(caption)) between 1 and 3000),
  media_id uuid references public.publisher_media(id) on delete restrict,
  media_object_path text,
  media_sha256 text check(media_sha256 is null or media_sha256 ~ '^[a-f0-9]{64}$'),
  scheduled_at timestamptz not null,
  publish_before timestamptz not null,
  review_digest text not null check(review_digest ~ '^[a-f0-9]{64}$'),
  created_at timestamptz not null default now(),
  unique(draft_id,version),
  check(publish_before>scheduled_at and publish_before<=scheduled_at+interval '24 hours'),
  check((media_id is null and media_object_path is null and media_sha256 is null) or
        (media_id is not null and media_object_path is not null and media_sha256 is not null))
);
create table public.publisher_approvals (
  id uuid primary key default gen_random_uuid(),
  version_id uuid not null unique references public.publisher_versions(id) on delete restrict,
  owner_id uuid not null default auth.uid() references auth.users(id) on delete restrict,
  review_digest text not null check(review_digest ~ '^[a-f0-9]{64}$'),
  approved_at timestamptz not null default now()
);
create table public.publisher_jobs (
  id uuid primary key default gen_random_uuid(),
  draft_id uuid not null references public.publisher_drafts(id) on delete restrict,
  version_id uuid not null unique references public.publisher_versions(id) on delete restrict,
  approval_id uuid not null unique references public.publisher_approvals(id) on delete restrict,
  owner_id uuid not null references auth.users(id) on delete restrict,
  run_at timestamptz not null,
  deadline timestamptz not null,
  state text not null default 'held' check(state in ('held','cancelled')),
  note text not null default 'Executor disabled; no publication',
  created_at timestamptz not null default now()
);
create table public.publisher_revocations (
  id uuid primary key default gen_random_uuid(),
  approval_id uuid not null unique references public.publisher_approvals(id) on delete restrict,
  owner_id uuid not null default auth.uid() references auth.users(id) on delete restrict,
  reason text not null default '' check(char_length(reason)<=500),
  revoked_at timestamptz not null default now()
);

-- Explicit object grants AND RLS: anonymous callers get no draft/account/media/job access.
alter table public.publisher_accounts enable row level security;
alter table public.publisher_media enable row level security;
alter table public.publisher_drafts enable row level security;
alter table public.publisher_versions enable row level security;
alter table public.publisher_approvals enable row level security;
alter table public.publisher_jobs enable row level security;
alter table public.publisher_revocations enable row level security;
revoke all on public.publisher_accounts, public.publisher_media, public.publisher_drafts,
  public.publisher_versions, public.publisher_approvals, public.publisher_jobs, public.publisher_revocations
  from public, anon, authenticated;
grant select on public.publisher_accounts, public.publisher_media, public.publisher_drafts,
  public.publisher_versions, public.publisher_approvals, public.publisher_jobs, public.publisher_revocations to authenticated;
grant insert(title) on public.publisher_drafts to authenticated;
grant update(title) on public.publisher_drafts to authenticated;
grant insert(draft_id,account_id,caption,media_id,scheduled_at,publish_before) on public.publisher_versions to authenticated;
grant insert(version_id,review_digest) on public.publisher_approvals to authenticated;
grant insert(approval_id,reason) on public.publisher_revocations to authenticated;

-- All exposed tables have owner-bound read policies, indexed owner_id.
do $$
declare t text;
begin
  foreach t in array array['publisher_accounts','publisher_media','publisher_drafts','publisher_versions','publisher_approvals','publisher_jobs','publisher_revocations'] loop
    execute format('create policy owner_read on public.%I for select to authenticated using ((select publisher_private.is_owner()) and owner_id=(select auth.uid()))',t);
    execute format('create index %I on public.%I(owner_id)',t||'_owner_idx',t);
  end loop;
end $$;
create policy owner_create_draft on public.publisher_drafts for insert to authenticated
  with check((select publisher_private.is_owner()) and owner_id=(select auth.uid()));
create policy owner_rename_draft on public.publisher_drafts for update to authenticated
  using((select publisher_private.is_owner()) and owner_id=(select auth.uid()))
  with check((select publisher_private.is_owner()) and owner_id=(select auth.uid()));
create policy owner_create_version on public.publisher_versions for insert to authenticated
  with check((select publisher_private.is_owner()) and owner_id=(select auth.uid()));
create policy owner_approve_version on public.publisher_approvals for insert to authenticated
  with check((select publisher_private.is_owner()) and owner_id=(select auth.uid()));
create policy owner_revoke_approval on public.publisher_revocations for insert to authenticated
  with check((select publisher_private.is_owner()) and owner_id=(select auth.uid()));

create index publisher_versions_account_idx on public.publisher_versions(account_id);
create index publisher_versions_media_idx on public.publisher_versions(media_id);
create index publisher_jobs_draft_idx on public.publisher_jobs(draft_id);
create index publisher_jobs_due_idx on public.publisher_jobs(run_at) where state='held';

-- Triggers enforce immutable exact content, server-owned version/digest/time, and latest-version approval.
-- The functions are private and invoke the owner check first. Direct client UPDATE/DELETE is ungranted.
create function publisher_private.prepare_version() returns trigger language plpgsql security definer set search_path='' as $$
declare a public.publisher_accounts%rowtype; m public.publisher_media%rowtype;
begin
  if not publisher_private.is_owner() then raise exception 'Owner authorization required' using errcode='42501'; end if;
  new.owner_id := auth.uid();
  perform 1 from public.publisher_drafts d where d.id=new.draft_id and d.owner_id=new.owner_id for update;
  if not found then raise exception 'Draft unavailable' using errcode='42501'; end if;
  select * into a from public.publisher_accounts where id=new.account_id and owner_id=new.owner_id and platform='linkedin';
  if not found then raise exception 'Destination unavailable' using errcode='42501'; end if;
  if new.scheduled_at<=clock_timestamp() or new.publish_before<=new.scheduled_at then raise exception 'A future publication window is required'; end if;
  new.platform := a.platform; new.destination_urn := a.destination_urn;
  new.version := (select coalesce(max(v.version),0)+1 from public.publisher_versions v where v.draft_id=new.draft_id);
  if new.media_id is not null then
    select * into m from public.publisher_media where id=new.media_id and owner_id=new.owner_id;
    if not found then raise exception 'Verified private media unavailable' using errcode='42501'; end if;
    new.media_object_path:=m.object_path; new.media_sha256:=m.sha256;
  else
    new.media_object_path:=null; new.media_sha256:=null;
  end if;
  new.created_at:=clock_timestamp();
  new.review_digest:=encode(sha256(convert_to(jsonb_build_object(
    'draft_id',new.draft_id,'version',new.version,'platform',new.platform,
    'account_id',new.account_id,'destination_urn',new.destination_urn,'caption',new.caption,
    'media_id',new.media_id,'media_path',new.media_object_path,'media_sha256',new.media_sha256,
    'scheduled_at_utc',to_char(new.scheduled_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'publish_before_utc',to_char(new.publish_before at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
  )::text,'UTF8')),'hex');
  update public.publisher_jobs set state='cancelled',note='Superseded by a newer version' where draft_id=new.draft_id and state='held';
  return new;
end $$;
revoke all on function publisher_private.prepare_version() from public, anon, authenticated, service_role;
create trigger publisher_version_before_insert before insert on public.publisher_versions for each row execute function publisher_private.prepare_version();

create function publisher_private.check_approval() returns trigger language plpgsql security definer set search_path='' as $$
declare v public.publisher_versions%rowtype; a public.publisher_accounts%rowtype;
begin
  if not publisher_private.is_owner() then raise exception 'Owner authorization required' using errcode='42501'; end if;
  new.owner_id:=auth.uid();
  select * into v from public.publisher_versions where id=new.version_id and owner_id=new.owner_id;
  if not found then raise exception 'Version unavailable' using errcode='42501'; end if;
  perform 1 from public.publisher_drafts where id=v.draft_id and owner_id=new.owner_id for update;
  if not found then raise exception 'Draft unavailable' using errcode='42501'; end if;
  if exists(select 1 from public.publisher_versions x where x.draft_id=v.draft_id and x.version>v.version)
     or v.review_digest is distinct from new.review_digest then raise exception 'Only the exact latest version can be approved'; end if;
  if v.scheduled_at<=clock_timestamp() then raise exception 'The scheduled window has already started'; end if;
  select * into a from public.publisher_accounts where id=v.account_id and owner_id=new.owner_id for update;
  if not found or a.status<>'connected' or a.destination_urn<>v.destination_urn or a.token_expires_at<v.publish_before
     or not ('w_member_social'=any(a.scopes)) or not exists(select 1 from publisher_private.linkedin_tokens t where t.account_id=v.account_id)
     then raise exception 'A verified, authorized destination valid through the publication window is required'; end if;
  new.approved_at:=clock_timestamp();
  return new;
end $$;
revoke all on function publisher_private.check_approval() from public, anon, authenticated, service_role;
create trigger publisher_approval_before_insert before insert on public.publisher_approvals for each row execute function publisher_private.check_approval();

create function publisher_private.hold_job() returns trigger language plpgsql security definer set search_path='' as $$
begin
  if not publisher_private.is_owner() or new.owner_id is distinct from auth.uid() then raise exception 'Owner authorization required' using errcode='42501'; end if;
  insert into public.publisher_jobs(draft_id,version_id,approval_id,owner_id,run_at,deadline,state)
    select v.draft_id,v.id,new.id,new.owner_id,v.scheduled_at,v.publish_before,'held' from public.publisher_versions v where v.id=new.version_id and v.owner_id=new.owner_id;
  return new;
end $$;
revoke all on function publisher_private.hold_job() from public, anon, authenticated, service_role;
create trigger publisher_approval_after_insert after insert on public.publisher_approvals for each row execute function publisher_private.hold_job();

create function publisher_private.revoke_approval() returns trigger language plpgsql security definer set search_path='' as $$
begin
  if not publisher_private.is_owner() then raise exception 'Owner authorization required' using errcode='42501'; end if;
  new.owner_id:=auth.uid();
  if not exists(select 1 from public.publisher_approvals a where a.id=new.approval_id and a.owner_id=new.owner_id) then raise exception 'Approval unavailable' using errcode='42501'; end if;
  new.revoked_at:=clock_timestamp();
  update public.publisher_jobs set state='cancelled',note='Approval revoked by owner' where approval_id=new.approval_id and owner_id=new.owner_id and state='held';
  return new;
end $$;
revoke all on function publisher_private.revoke_approval() from public, anon, authenticated, service_role;
create trigger publisher_revocation_before_insert before insert on public.publisher_revocations for each row execute function publisher_private.revoke_approval();

-- This safe authenticated RPC allows a client to distinguish authentication from owner authorization.
create function public.publisher_owner_status() returns boolean language sql stable security invoker set search_path='' as $$
  select publisher_private.is_owner();
$$;
revoke all on function public.publisher_owner_status() from public, anon, authenticated;
grant execute on function public.publisher_owner_status() to authenticated;

-- Service-only RPCs; browser callers never receive access to OAuth states or token ciphertext.
create function public.publisher_issue_linkedin_state(p_owner uuid,p_state_hash text) returns boolean
language plpgsql security definer set search_path='' as $$
begin
  if p_state_hash is null or p_state_hash !~ '^[a-f0-9]{64}$' or not exists (select 1 from publisher_private.workspace_owner where owner_id=p_owner) then return false; end if;
  perform 1 from publisher_private.workspace_owner where owner_id=p_owner for update;
  delete from publisher_private.linkedin_states where expires_at<clock_timestamp() or owner_id=p_owner;
  insert into publisher_private.linkedin_states(state_hash,owner_id,expires_at) values(p_state_hash,p_owner,clock_timestamp()+interval '10 minutes');
  return true;
end $$;
create function public.publisher_consume_linkedin_state(p_state_hash text) returns uuid
language plpgsql security definer set search_path='' as $$
declare result uuid;
begin
  delete from publisher_private.linkedin_states s where s.state_hash=p_state_hash and s.expires_at>clock_timestamp()
     and exists(select 1 from publisher_private.workspace_owner o where o.owner_id=s.owner_id)
     returning s.owner_id into result;
  return result;
end $$;
create function public.publisher_store_linkedin_connection(p_owner uuid,p_sub text,p_display_name text,p_scopes text[],p_expires_at timestamptz,p_ciphertext text,p_nonce text)
returns uuid language plpgsql security definer set search_path='' as $$
declare account uuid;
begin
  if not exists(select 1 from publisher_private.workspace_owner where owner_id=p_owner)
     or p_sub is null or p_sub !~ '^[A-Za-z0-9_-]{1,200}$'
     or p_scopes is null or not (p_scopes @> array['openid','profile','w_member_social']::text[])
     or p_expires_at is null or p_expires_at<=clock_timestamp()
     or p_ciphertext is null or p_nonce is null
     then raise exception 'Connection validation failed' using errcode='42501'; end if;
  insert into public.publisher_accounts(owner_id,platform,destination_urn,display_name,scopes,status,token_expires_at,connected_at)
  values(p_owner,'linkedin','urn:li:person:'||p_sub,left(coalesce(nullif(trim(p_display_name),''),'LinkedIn member'),160),p_scopes,'connected',p_expires_at,clock_timestamp())
  on conflict(owner_id,platform,destination_urn) do update set display_name=excluded.display_name,scopes=excluded.scopes,status='connected',token_expires_at=excluded.token_expires_at,connected_at=excluded.connected_at
  returning id into account;
  insert into publisher_private.linkedin_tokens(account_id,ciphertext,nonce,key_version,updated_at)
  values(account,p_ciphertext,p_nonce,1,clock_timestamp())
  on conflict(account_id) do update set ciphertext=excluded.ciphertext,nonce=excluded.nonce,key_version=1,updated_at=excluded.updated_at;
  return account;
end $$;
revoke all on function public.publisher_issue_linkedin_state(uuid,text) from public, anon, authenticated;
revoke all on function public.publisher_consume_linkedin_state(text) from public, anon, authenticated;
revoke all on function public.publisher_store_linkedin_connection(uuid,text,text,text[],timestamptz,text,text) from public, anon, authenticated;
grant execute on function public.publisher_issue_linkedin_state(uuid,text) to service_role;
grant execute on function public.publisher_consume_linkedin_state(text) to service_role;
grant execute on function public.publisher_store_linkedin_connection(uuid,text,text,text[],timestamptz,text,text) to service_role;
commit;
