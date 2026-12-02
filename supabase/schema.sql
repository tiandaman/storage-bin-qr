-- Storage Bin QR: database setup
-- Paste into Supabase > SQL Editor > New query, then Run.

create table boxes (
  id uuid primary key default gen_random_uuid(),
  code text unique not null,            -- short label, e.g. B-01 (used in the QR link)
  name text not null,
  location text,
  notes text,
  created_at timestamptz default now()
);

create table items (
  id uuid primary key default gen_random_uuid(),
  box_id uuid not null references boxes(id) on delete cascade,
  name text not null,
  quantity int not null default 1,
  notes text,
  created_at timestamptz default now()
);

create index items_box_id_idx on items(box_id);

-- Only signed-in users can read or change anything.
alter table boxes enable row level security;
alter table items enable row level security;

create policy "signed-in full access" on boxes
  for all to authenticated using (true) with check (true);
create policy "signed-in full access" on items
  for all to authenticated using (true) with check (true);

-- ---- Photos (added in migration 002) ----
create table photos (
  id uuid primary key default gen_random_uuid(),
  box_id uuid not null references boxes(id) on delete cascade,
  path text not null,                    -- file path in the box-photos bucket
  created_at timestamptz default now()
);
alter table photos enable row level security;
create policy "signed-in full access" on photos
  for all to authenticated using (true) with check (true);

insert into storage.buckets (id, name, public) values ('box-photos', 'box-photos', false);
create policy "signed-in read box photos" on storage.objects
  for select to authenticated using (bucket_id = 'box-photos');
create policy "signed-in add box photos" on storage.objects
  for insert to authenticated with check (bucket_id = 'box-photos');
create policy "signed-in remove box photos" on storage.objects
  for delete to authenticated using (bucket_id = 'box-photos');

-- ---- Sync between devices (migration 003) ----
-- Same as supabase/migrations/003_sync_conflicts.sql.

-- rev: goes up by one on every update, so a device only overwrites what it actually read.
-- edited: when each field was last changed, so the latest change wins.
alter table boxes add column if not exists rev int not null default 0;
alter table boxes add column if not exists edited jsonb not null default '{}';
alter table items add column if not exists rev int not null default 0;
alter table items add column if not exists edited jsonb not null default '{}';

-- A box can only be deleted once it's empty. The app deletes what the deleting phone
-- saw in it first, so things another phone added meanwhile aren't swept away with it.
alter table items drop constraint if exists items_box_id_fkey;
alter table items add constraint items_box_id_fkey
  foreign key (box_id) references boxes(id) on delete restrict;
alter table photos drop constraint if exists photos_box_id_fkey;
alter table photos add constraint photos_box_id_fkey
  foreign key (box_id) references boxes(id) on delete restrict;

-- What's left of deleted boxes and items, so a later change from another phone can bring them back.
create table if not exists tombstones (
  id uuid primary key,
  tbl text not null,
  row jsonb not null,
  deleted_at timestamptz not null
);
create index if not exists tombstones_deleted_at_idx on tombstones(deleted_at);
alter table tombstones enable row level security;
drop policy if exists "signed-in full access" on tombstones;
create policy "signed-in full access" on tombstones
  for all to authenticated using (true) with check (true);
