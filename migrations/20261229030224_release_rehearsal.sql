-- Amplify wraps this migration in a transaction. Bound any wait on auth."user".
set local lock_timeout = '2s';
set local statement_timeout = '10s';

-- One request, one statement, no shared fixture table. Each CTE represents
-- a point in the release. Both final reads use exactly the same ticket rows.
create function public.rr_rehearse(p_compatible boolean)
returns jsonb
language sql immutable strict security invoker
set search_path = ''
as $$
  with initial(seat, status) as (
    values ('A01', 'confirmed'), ('B12', 'confirmed'), ('D04', 'cancelled')
  ),
  migrated as (
    select seat, case when status = 'confirmed' then 'issued' else status end as status
    from initial
  ),
  deployed as (
    select seat, status from migrated
    union all
    select 'C15', 'issued'
  ),
  snapshots(stage, seat, status) as (
    select 'before', seat, status from initial
    union all
    select 'migrated', seat, status from migrated
    union all
    select 'rolledback', seat, status from deployed
  ),
  previous_reader as (
    select stage, seat from snapshots
    where status = 'confirmed' or (p_compatible and status = 'issued')
  )
  select jsonb_build_object(
    'before',     array(select seat from previous_reader where stage = 'before' order by seat collate "C"),
    'migrated',   array(select seat from previous_reader where stage = 'migrated' order by seat collate "C"),
    'deployed',   array(select seat from deployed where status = 'issued' order by seat collate "C"),
    'rolledback', array(select seat from previous_reader where stage = 'rolledback' order by seat collate "C"),
    'cancelled',  array(select seat from deployed where status = 'cancelled' order by seat collate "C")
  )
$$;

revoke execute on function public.rr_rehearse(boolean) from public;
grant execute on function public.rr_rehearse(boolean) to anon, authenticated;

-- The only input a client can write is a boolean. PostgreSQL chooses the
-- identifier, principal, time and result, including for direct REST inserts.
create table public.rr_reports (
  id uuid primary key default gen_random_uuid(),
  owner_id text not null default auth.uid() references auth."user"(id) on delete cascade,
  created_at timestamptz not null default now(),
  compatible boolean not null,
  result jsonb generated always as (public.rr_rehearse(compatible)) stored not null
);

create index rr_reports_owner_time_idx on public.rr_reports (owner_id, created_at desc, id desc);
alter table public.rr_reports enable row level security;
revoke all on public.rr_reports from public, anon, authenticated;
grant select (id, created_at, compatible, result) on public.rr_reports to anon, authenticated;
grant insert (compatible), delete on public.rr_reports to authenticated;

-- A link unlocks exactly one row during rr_read(). Outside that function
-- the setting is absent or empty. Neither role may select owner_id.
create policy rr_link on public.rr_reports for select to anon
  using (id = nullif((select current_setting('rr.report_id', true)), '')::uuid);
create policy rr_link_or_own on public.rr_reports for select to authenticated
  using (owner_id = (select auth.uid())
    or id = nullif((select current_setting('rr.report_id', true)), '')::uuid);
create policy rr_create_own on public.rr_reports for insert to authenticated
  with check (owner_id = (select auth.uid()));
create policy rr_delete_own on public.rr_reports for delete to authenticated
  using (owner_id = (select auth.uid()));

create function public.rr_save(p_compatible boolean)
returns jsonb
language sql volatile security invoker
set search_path = ''
as $$
  with saved as (
    insert into public.rr_reports (compatible) values (p_compatible)
    returning id, created_at, compatible, result
  )
  select to_jsonb(saved) from saved
$$;

create function public.rr_read(p_id uuid)
returns jsonb
language plpgsql volatile strict security invoker
set search_path = ''
-- SET makes the transaction-local set_config below function-scoped. On
-- return PostgreSQL restores the previous setting, even on pooled sessions.
set rr.report_id = ''
as $$
begin
  perform set_config('rr.report_id', p_id::text, true);
  return (
    select to_jsonb(shared)
    from (
      select id, created_at, compatible, result
      from public.rr_reports where id = p_id
    ) as shared
  );
end
$$;

create function public.rr_mine()
returns jsonb
language sql stable security invoker
set search_path = ''
set rr.report_id = ''
as $$
  -- With the link setting cleared, only the ownership policy can match.
  select coalesce(jsonb_agg(to_jsonb(r) order by r.created_at desc, r.id desc), '[]'::jsonb)
  from (
    select id, created_at, compatible, result from public.rr_reports
    where (select auth.uid()) is not null
    order by created_at desc, id desc limit 50
  ) as r
$$;

create function public.rr_revoke(p_id uuid)
returns boolean
language sql volatile security invoker
set search_path = ''
as $$
  with removed as (
    delete from public.rr_reports where id = p_id returning id
  )
  select exists(select 1 from removed)
$$;

revoke execute on function public.rr_read(uuid), public.rr_save(boolean),
  public.rr_mine(), public.rr_revoke(uuid) from public, anon, authenticated;
grant execute on function public.rr_read(uuid) to anon, authenticated;
grant execute on function public.rr_save(boolean), public.rr_mine(), public.rr_revoke(uuid)
  to authenticated;
