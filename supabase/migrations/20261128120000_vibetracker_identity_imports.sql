-- Usage history a viber imported from somewhere else (a public Viberank profile, a ccusage
-- export), kept apart from uploads. Applied to the shared C0X project; this file is the source.
--
-- One row per (identity, source, day, model) holds the amount the source states for that model
-- on that day. What the profile counts is worked out when it is read: only the part of a day the
-- viber's own uploaded coding rows do not already cover. So a later upload with real logs
-- shrinks an import by itself, and nothing is counted twice.
--
-- Only the web server touches this table (service role). Visitors never read it directly: the
-- profile shows what the owner's visibility settings allow, after cost is stripped.

create table if not exists public.vibetracker_identity_imports (
  identity_id   uuid        not null references public.vibetracker_identities(id) on delete cascade,
  source        text        not null check (source in ('viberank', 'ccusage')),
  ref           text        check (ref is null or char_length(ref) between 1 and 64),
  day           date        not null,
  model         text        not null check (char_length(model) between 1 and 96),
  stated_usd    numeric(14, 4) not null check (stated_usd >= 0),
  stated_tokens bigint      check (stated_tokens is null or stated_tokens >= 0),
  imported_at   timestamptz not null default now(),
  primary key (identity_id, source, day, model)
);

alter table public.vibetracker_identity_imports enable row level security;
-- No policy: anon and authenticated get nothing. The service role bypasses row level security.
revoke all on public.vibetracker_identity_imports from anon, authenticated;
grant select, insert, delete on public.vibetracker_identity_imports to service_role;

-- Replace one identity's history from one source in a single transaction. Rows arrive as a JSON
-- array of {day, model, stated_usd, stated_tokens}. Returns the number of rows written.
create or replace function public.vibetracker_replace_identity_import(
  p_identity_id uuid,
  p_source text,
  p_ref text,
  p_rows jsonb
) returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  written integer;
begin
  if p_source not in ('viberank', 'ccusage') then
    raise exception 'unknown import source %', p_source using errcode = '22023';
  end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 40000 then
    raise exception 'rows must be an array of at most 40000 entries' using errcode = '22023';
  end if;
  delete from public.vibetracker_identity_imports
    where identity_id = p_identity_id and source = p_source;
  insert into public.vibetracker_identity_imports (identity_id, source, ref, day, model, stated_usd, stated_tokens)
    select p_identity_id, p_source, p_ref, r.day, r.model, r.stated_usd, r.stated_tokens
    from jsonb_to_recordset(p_rows) as r(day date, model text, stated_usd numeric, stated_tokens bigint);
  get diagnostics written = row_count;
  return written;
end;
$$;

revoke all on function public.vibetracker_replace_identity_import(uuid, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.vibetracker_replace_identity_import(uuid, text, text, jsonb) to service_role;
