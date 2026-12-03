-- Storage Bin QR: local database. Safe to run repeatedly.

create table if not exists users (
  id uuid primary key default gen_random_uuid(),
  email text unique not null,
  password_hash text,
  created_at timestamptz not null default now()
);

create table if not exists sessions (
  token_hash text primary key,
  user_id uuid not null references users(id) on delete cascade,
  expires_at timestamptz not null
);
create index if not exists sessions_user_id_idx on sessions(user_id);

create table if not exists reset_tokens (
  token_hash text primary key,
  user_id uuid not null references users(id) on delete cascade,
  expires_at timestamptz not null
);
create index if not exists reset_tokens_user_id_idx on reset_tokens(user_id);

create table if not exists boxes (
  id uuid primary key default gen_random_uuid(),
  code text unique not null,            -- short label, e.g. B-01 (used in the QR link)
  name text not null,
  location text,
  notes text,
  created_at timestamptz not null default now()
);

create table if not exists items (
  id uuid primary key default gen_random_uuid(),
  box_id uuid not null references boxes(id) on delete cascade,
  name text not null,
  quantity int not null default 1,
  notes text,
  created_at timestamptz not null default now()
);
create index if not exists items_box_id_idx on items(box_id);

create table if not exists photos (
  id uuid primary key default gen_random_uuid(),
  box_id uuid not null references boxes(id) on delete cascade,
  path text not null,                    -- file name in the local photos folder
  created_at timestamptz not null default now()
);
create index if not exists photos_box_id_idx on photos(box_id);

-- ---- Offline sync and conflict handling ----
-- Deleted rows are kept for 30 days so a later edit from another device can bring them back.
alter table boxes add column if not exists deleted_at timestamptz;
alter table boxes add column if not exists field_times jsonb not null default '{}';
alter table items add column if not exists deleted_at timestamptz;
alter table items add column if not exists field_times jsonb not null default '{}';
alter table photos add column if not exists deleted_at timestamptz;
alter table photos add column if not exists field_times jsonb not null default '{}';

-- Codes only need to be unique among boxes that still exist.
alter table boxes drop constraint if exists boxes_code_key;
create unique index if not exists boxes_live_code_idx on boxes (lower(code)) where deleted_at is null;

-- Every change carries an id so a resend after a lost response is never applied twice.
create table if not exists applied_ops (
  op_id uuid primary key,
  result jsonb not null default '{}',
  applied_at timestamptz not null default now()
);

-- When two devices create the same box offline, the second id points to the first box.
create table if not exists box_aliases (
  alias_id uuid primary key,
  box_id uuid not null
);

-- ---- Who changed what, and items taken out of their box ----
alter table users add column if not exists name text;
alter table boxes add column if not exists updated_by text;
alter table boxes add column if not exists updated_at double precision;
alter table items add column if not exists updated_by text;
alter table items add column if not exists updated_at double precision;
alter table items add column if not exists checked_out_to text;
alter table items add column if not exists checked_out_at double precision;

create table if not exists history (
  id bigserial primary key,
  at double precision not null,          -- when the change was made on the device, in ms
  entity text not null,                  -- 'box' or 'item'
  entity_id uuid not null,
  box_id uuid,
  subject text not null,                 -- box code or item name at the time
  by_name text not null,
  text text not null
);
create index if not exists history_entity_idx on history(entity_id);

create table if not exists sync_log (
  id bigserial primary key,
  at timestamptz not null default now(),
  kind text not null,
  message text not null
);
