-- 20261130042104 create_chess_games
create table public.chess_games (
  user_id uuid not null references auth.users(id) on delete cascade,
  source text not null check (source in ('chesscom', 'pgn', 'dabliu')),
  source_game_id text not null check (length(source_game_id) between 1 and 500),
  pgn text not null check (octet_length(pgn) between 1 and 100000),
  played_at timestamptz,
  analysis jsonb,
  analysis_version integer,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, source, source_game_id)
);
create index chess_games_user_played_at_idx on public.chess_games (user_id, played_at desc);
alter table public.chess_games enable row level security;
revoke all on public.chess_games from anon, authenticated;
create policy chess_games_owner_select on public.chess_games for select to authenticated using ((select auth.uid()) = user_id);
create policy chess_games_owner_insert on public.chess_games for insert to authenticated with check ((select auth.uid()) = user_id);
create policy chess_games_owner_update on public.chess_games for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy chess_games_owner_delete on public.chess_games for delete to authenticated using ((select auth.uid()) = user_id);

-- 20261130130537 chess_sync_user_games
grant select, insert, update, delete on public.chess_games to authenticated;

create table public.chess_sync_state (
  user_id uuid not null references auth.users(id) on delete cascade,
  username text not null check (username = lower(username) and length(username) between 1 and 50),
  last_game_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (user_id, username)
);
alter table public.chess_sync_state enable row level security;
revoke all on public.chess_sync_state from anon, authenticated;
grant select, insert, update on public.chess_sync_state to authenticated;
create policy chess_sync_owner_select on public.chess_sync_state for select to authenticated using ((select auth.uid()) = user_id);
create policy chess_sync_owner_insert on public.chess_sync_state for insert to authenticated with check ((select auth.uid()) = user_id);
create policy chess_sync_owner_update on public.chess_sync_state for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

create function public.save_chess_games(games jsonb)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if (select auth.uid()) is null then
    raise exception 'Authentication required';
  end if;
  if jsonb_typeof(games) <> 'array' or jsonb_array_length(games) > 100 then
    raise exception 'Invalid batch';
  end if;
  insert into public.chess_games as existing
    (user_id, source, source_game_id, pgn, played_at, analysis, analysis_version, updated_at)
  select (select auth.uid()), entry.source, entry.source_game_id, entry.pgn,
    entry.played_at, entry.analysis, entry.analysis_version, now()
  from jsonb_to_recordset(games) as entry(
    source text, source_game_id text, pgn text, played_at timestamptz, analysis jsonb, analysis_version integer
  )
  on conflict (user_id, source, source_game_id) do update set
    pgn = excluded.pgn,
    played_at = coalesce(excluded.played_at, existing.played_at),
    analysis = case
      when excluded.analysis is null then existing.analysis
      when existing.analysis is null then excluded.analysis
      when coalesce(excluded.analysis_version, 0) > coalesce(existing.analysis_version, 0) then excluded.analysis
      when coalesce(excluded.analysis_version, 0) = coalesce(existing.analysis_version, 0)
        and coalesce(excluded.analysis->>'analyzedAt', '') > coalesce(existing.analysis->>'analyzedAt', '') then excluded.analysis
      else existing.analysis end,
    analysis_version = greatest(existing.analysis_version, excluded.analysis_version),
    updated_at = now();
end;
$$;
revoke all on function public.save_chess_games(jsonb) from public, anon;
grant execute on function public.save_chess_games(jsonb) to authenticated;

-- 20261130130600 advance_chess_sync_safely
create function public.advance_chess_sync(account text, latest timestamptz)
returns void language plpgsql security invoker set search_path = '' as $$
begin
  if (select auth.uid()) is null then raise exception 'Authentication required'; end if;
  insert into public.chess_sync_state as current_state (user_id, username, last_game_at)
  values ((select auth.uid()), lower(account), latest)
  on conflict (user_id, username) do update set
    last_game_at = greatest(current_state.last_game_at, excluded.last_game_at),
    updated_at = now();
end; $$;
revoke all on function public.advance_chess_sync(text, timestamptz) from public, anon;
grant execute on function public.advance_chess_sync(text, timestamptz) to authenticated;

-- 20261130131454 chess_guard_account_switch
create function public.save_chess_games_for_user(games jsonb, expected_user uuid)
returns void language plpgsql security invoker set search_path = '' as $$
begin
  if (select auth.uid()) is distinct from expected_user or expected_user is null then
    raise exception 'Account changed';
  end if;
  perform public.save_chess_games(games);
end; $$;
revoke all on function public.save_chess_games_for_user(jsonb, uuid) from public, anon;
grant execute on function public.save_chess_games_for_user(jsonb, uuid) to authenticated;

create function public.advance_chess_sync_for_user(account text, latest timestamptz, expected_user uuid)
returns void language plpgsql security invoker set search_path = '' as $$
begin
  if (select auth.uid()) is distinct from expected_user or expected_user is null then
    raise exception 'Account changed';
  end if;
  perform public.advance_chess_sync(account, latest);
end; $$;
revoke all on function public.advance_chess_sync_for_user(text, timestamptz, uuid) from public, anon;
grant execute on function public.advance_chess_sync_for_user(text, timestamptz, uuid) to authenticated;

-- 20261130180618 chess_quick_analysis
create table public.chess_quick_analyses (
 user_id uuid not null references auth.users(id) on delete cascade,
 source text not null, source_game_id text not null,
 data jsonb not null, updated_at timestamptz not null default now(),
 primary key(user_id,source,source_game_id),
 foreign key(user_id,source,source_game_id) references public.chess_games(user_id,source,source_game_id) on delete cascade
);
alter table public.chess_quick_analyses enable row level security;
revoke all on public.chess_quick_analyses from anon, authenticated;
grant select,insert,update on public.chess_quick_analyses to authenticated;
create policy quick_owner_select on public.chess_quick_analyses for select to authenticated using ((select auth.uid())=user_id);
create policy quick_owner_insert on public.chess_quick_analyses for insert to authenticated with check ((select auth.uid())=user_id);
create policy quick_owner_update on public.chess_quick_analyses for update to authenticated using ((select auth.uid())=user_id) with check ((select auth.uid())=user_id);
create function public.save_chess_quick_analyses(items jsonb, expected_user uuid)
returns void language plpgsql security invoker set search_path='' as $$
begin
 if (select auth.uid()) is distinct from expected_user or expected_user is null then raise exception 'Account changed'; end if;
 if jsonb_typeof(items)<>'array' or jsonb_array_length(items)>100 then raise exception 'Invalid batch'; end if;
 insert into public.chess_quick_analyses as old(user_id,source,source_game_id,data)
 select expected_user,r.source,r.source_game_id,r.data from jsonb_to_recordset(items) as r(source text,source_game_id text,data jsonb)
 on conflict(user_id,source,source_game_id) do update set data=excluded.data,updated_at=now()
 where coalesce(excluded.data->>'analyzedAt','') >= coalesce(old.data->>'analyzedAt','');
end $$;
revoke all on function public.save_chess_quick_analyses(jsonb,uuid) from public,anon;
grant execute on function public.save_chess_quick_analyses(jsonb,uuid) to authenticated;

-- 20261130181042 chess_quick_single_request
create or replace function public.save_chess_quick_analyses(items jsonb, expected_user uuid)
returns void language plpgsql security invoker set search_path='' as $$
begin
 if (select auth.uid()) is distinct from expected_user or expected_user is null then raise exception 'Account changed'; end if;
 if jsonb_typeof(items)<>'array' or jsonb_array_length(items)>100 then raise exception 'Invalid batch'; end if;
 perform public.save_chess_games(coalesce((select jsonb_agg(item->'game') from jsonb_array_elements(items) as item),'[]'::jsonb));
 insert into public.chess_quick_analyses as old(user_id,source,source_game_id,data)
 select expected_user,r.source,r.source_game_id,r.data from jsonb_to_recordset(items) as r(source text,source_game_id text,data jsonb)
 on conflict(user_id,source,source_game_id) do update set data=excluded.data,updated_at=now()
 where coalesce(excluded.data->>'analyzedAt','') >= coalesce(old.data->>'analyzedAt','');
end $$;
