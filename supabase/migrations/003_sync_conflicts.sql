-- Storage Bin QR: migration 003, settling clashes between devices that sync offline changes.
-- Paste into Supabase > SQL Editor > New query, then Run. Safe to run more than once.
-- Run it BEFORE publishing the app version that needs it; until then that version keeps
-- changes queued on the phone and says the database needs this update.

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
