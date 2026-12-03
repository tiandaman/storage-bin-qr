// Applies one change from a device and settles clashes with changes from other devices.
//
// Rules
// - Each field is merged on its own, so edits to different fields never clash.
// - Same field changed on two devices: the newer edit wins and the replaced value is logged.
// - Quantity changed on two devices: both changes are combined (5 -> 4 and 5 -> 3 gives 2).
// - Delete vs edit: whichever happened later wins. An edit after a delete brings the row back.
// - New item or photo added to a deleted box: the box comes back so nothing is lost.
// - Same box code created on two devices: same name merges into one box, otherwise the
//   later one gets a free code such as B-03-2.
// - Every change has an id, so a resend after a lost response is never applied twice.
// Every applied change is also written to the history, with who made it.

export class OpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PURGE_DAYS = 30;

const uuid = (value) => {
  if (typeof value !== "string" || !UUID.test(value)) throw new OpError(400, "That change is missing an id.");
  return value.toLowerCase();
};
const text = (label, max) => (value) => {
  if (typeof value !== "string" || !value.trim() || value.length > max) throw new OpError(400, `${label} is required.`);
  return value.trim();
};
const optional = (max) => (value) => {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string" || value.length > max) throw new OpError(400, "That text is too long.");
  return value.trim() || null;
};
const quantity = (value) => {
  if (!Number.isInteger(value) || value < 0 || value > 1_000_000) throw new OpError(400, "Quantity must be a whole number.");
  return value;
};
const time = (value) => {
  if (value === null || value === undefined) return null;
  if (!Number.isFinite(value) || value < 0) throw new OpError(400, "That time isn't valid.");
  return value;
};

const BOX_FIELDS = { name: text("Name", 200), location: optional(200), notes: optional(2000) };
const ITEM_FIELDS = {
  name: text("Name", 200),
  quantity,
  notes: optional(2000),
  box_id: uuid,
  checked_out_to: optional(100),
  checked_out_at: time,
};
const LABELS = { name: "name", location: "place", notes: "notes", quantity: "quantity", box_id: "box", checked_out_to: "taken out by", checked_out_at: "taken out time" };

const same = (a, b) => (a ?? null) === (b ?? null);
const norm = (value) => String(value ?? "").trim().toLowerCase().replace(/\s+/g, " ");
const shown = (value) => (value === null || value === undefined || value === "" ? "empty" : `"${value}"`);
const ms = (date) => (date ? new Date(date).getTime() : 0);
const newest = (times) => Math.max(0, ...Object.values(times ?? {}).map(Number).filter(Number.isFinite));

/** Runs one change in its own transaction. Changes run one at a time. */
export async function applyChange(pool, op, extra = {}) {
  const opId = uuid(op?.opId);
  const now = Date.now();
  const at = Number.isFinite(op.at) ? Math.min(op.at, now) : now; // a fast device clock can't win every clash
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("select pg_advisory_xact_lock(4242)");
    const seen = await client.query("select result from applied_ops where op_id = $1", [opId]);
    if (seen.rows[0]) {
      await client.query("commit");
      return { ...seen.rows[0].result, repeat: true };
    }
    const result = { ok: true, notices: [] };
    const ctx = { db: client, at, result, extra, by: extra.by ?? "Someone" };
    const handler = HANDLERS[op.type];
    if (!handler) throw new OpError(400, "Unknown change.");
    await handler(ctx, op);
    await client.query("insert into applied_ops (op_id, result) values ($1, $2)", [opId, result]);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function note(ctx, kind, message) {
  ctx.result.notices.push(message);
  await ctx.db.query("insert into sync_log (kind, message) values ($1, $2)", [kind, message]);
}

async function record(ctx, entity, entityId, boxId, subject, line) {
  await ctx.db.query(
    "insert into history (at, entity, entity_id, box_id, subject, by_name, text) values ($1, $2, $3, $4, $5, $6, $7)",
    [ctx.at, entity, entityId, boxId, subject, ctx.by, line],
  );
}

async function touch(ctx, table, rowId) {
  await ctx.db.query(`update ${table} set updated_by = $2, updated_at = $3 where id = $1`, [rowId, ctx.by, ctx.at]);
}

async function resolveBox(db, boxId) {
  const alias = await db.query("select box_id from box_aliases where alias_id = $1", [boxId]);
  return alias.rows[0]?.box_id ?? boxId;
}

async function lockBox(db, boxId) {
  const { rows } = await db.query("select * from boxes where id = $1 for update", [await resolveBox(db, boxId)]);
  return rows[0] ?? null;
}

async function codeOf(db, boxId) {
  const { rows } = await db.query("select code from boxes where id = $1", [boxId]);
  return rows[0]?.code ?? "another box";
}

async function freeCode(db, code, exceptId = null) {
  for (let n = 1; n <= 500; n++) {
    const candidate = n === 1 ? code : `${code.slice(0, 34)}-${n}`;
    const taken = await db.query(
      "select 1 from boxes where lower(code) = lower($1) and deleted_at is null and id is distinct from $2",
      [candidate, exceptId],
    );
    if (!taken.rowCount) return candidate;
  }
  throw new OpError(409, "No free box code was found.");
}

/** Brings back a deleted box. With contents, it also brings back what was deleted with it. */
async function restoreBox(ctx, box, { contents, reason }) {
  const code = await freeCode(ctx.db, box.code, box.id);
  await ctx.db.query("update boxes set deleted_at = null, code = $2 where id = $1", [box.id, code]);
  if (contents) {
    await ctx.db.query("update items set deleted_at = null where box_id = $1 and deleted_at = $2", [box.id, box.deleted_at]);
    await ctx.db.query("update photos set deleted_at = null where box_id = $1 and deleted_at = $2", [box.id, box.deleted_at]);
  }
  const renamed = code === box.code ? "" : ` Its code ${box.code} was taken, so it's now ${code}.`;
  if (reason) await note(ctx, "restored", `${box.code} "${box.name}" was deleted on another device, but ${reason}, so it was brought back.${renamed}`);
  else if (renamed) await note(ctx, "renamed", `${box.code} "${box.name}" was brought back.${renamed}`);
  await record(ctx, "box", box.id, box.id, code, "Brought back");
  box.deleted_at = null;
  box.code = code;
  return box;
}

/** Three-way merge of edited fields against what the device saw when it made the edit. */
async function mergeFields(ctx, row, changes, fields, what) {
  const times = { ...(row.field_times ?? {}) };
  const sets = {};
  for (const [field, change] of Object.entries(changes ?? {})) {
    const validate = fields[field];
    if (!validate || !change || typeof change !== "object") continue;
    const to = validate(change.to);
    const from = "from" in change ? change.from : row[field];
    const current = row[field];
    const label = `${LABELS[field]} of ${what}`;
    if (same(current, to)) {
      times[field] = Math.max(Number(times[field] ?? 0), ctx.at);
    } else if (same(current, from)) {
      sets[field] = to;
      times[field] = ctx.at;
    } else if (field === "quantity" && Number.isInteger(from)) {
      const merged = Math.max(0, current + (to - from));
      sets[field] = merged;
      times[field] = Math.max(Number(times[field] ?? 0), ctx.at);
      await note(ctx, "merged", `The ${label} was changed on two devices (${from}→${current} and ${from}→${to}), so both changes were combined: ${merged}.`);
    } else if (ctx.at >= Number(times[field] ?? 0)) {
      sets[field] = to;
      times[field] = ctx.at;
      if (field !== "checked_out_at") await note(ctx, "conflict", `The ${label} was changed on two devices. Kept the newer ${shown(to)} and replaced ${shown(current)}.`);
    } else if (field !== "checked_out_at") {
      await note(ctx, "conflict", `The ${label} was changed on two devices. Kept the newer ${shown(current)}; the older ${shown(to)} was not used.`);
    }
  }
  return { sets, times };
}

async function writeFields(ctx, table, rowId, sets, times) {
  const columns = Object.keys(sets);
  const values = [rowId, times, ...columns.map((c) => sets[c])];
  const assignments = ["field_times = $2", ...columns.map((c, i) => `${c} = $${i + 3}`)];
  await ctx.db.query(`update ${table} set ${assignments.join(", ")} where id = $1`, values);
  if (columns.length) await touch(ctx, table, rowId);
}

/** Plain-language lines for the history, from what actually changed. */
async function describe(ctx, row, sets) {
  const lines = [];
  if ("name" in sets) lines.push(`Renamed from "${row.name}" to "${sets.name}"`);
  if ("location" in sets) lines.push(`Place changed from ${row.location ?? "none"} to ${sets.location ?? "none"}`);
  if ("notes" in sets) lines.push(sets.notes ? "Notes changed" : "Notes removed");
  if ("quantity" in sets) lines.push(`Count changed from ${row.quantity} to ${sets.quantity}`);
  if ("box_id" in sets) lines.push(`Moved from ${await codeOf(ctx.db, row.box_id)} to ${await codeOf(ctx.db, sets.box_id)}`);
  if ("checked_out_to" in sets) lines.push(sets.checked_out_to ? `Taken out by ${sets.checked_out_to}` : "Put back in its box");
  return lines;
}

const HANDLERS = {
  async "box.create"(ctx, op) {
    const box = op.box ?? {};
    const boxId = uuid(box.id);
    const code = text("Code", 40)(box.code);
    const values = { name: BOX_FIELDS.name(box.name), location: BOX_FIELDS.location(box.location), notes: BOX_FIELDS.notes(box.notes) };
    const known = await ctx.db.query("select code from boxes where id = $1 union all select b.code from box_aliases a join boxes b on b.id = a.box_id where a.alias_id = $1", [boxId]);
    if (known.rows[0]) {
      ctx.result.code = known.rows[0].code;
      return;
    }
    const twin = (await ctx.db.query("select * from boxes where lower(code) = lower($1) and deleted_at is null for update", [code])).rows[0];
    if (twin && norm(twin.name) === norm(values.name)) {
      // The same physical box was set up on two devices: keep one box.
      await ctx.db.query("insert into box_aliases (alias_id, box_id) values ($1, $2)", [boxId, twin.id]);
      const fill = {};
      if (!twin.location && values.location) fill.location = values.location;
      if (!twin.notes && values.notes) fill.notes = values.notes;
      if (Object.keys(fill).length) await writeFields(ctx, "boxes", twin.id, fill, { ...twin.field_times, ...Object.fromEntries(Object.keys(fill).map((k) => [k, ctx.at])) });
      ctx.result.code = twin.code;
      ctx.result.remap = { from: boxId, to: twin.id };
      await note(ctx, "merged", `${twin.code} "${twin.name}" was set up on two devices, so they were combined into one box.`);
      return;
    }
    const finalCode = await freeCode(ctx.db, code);
    const times = { name: ctx.at, location: ctx.at, notes: ctx.at };
    await ctx.db.query(
      "insert into boxes (id, code, name, location, notes, field_times, updated_by, updated_at) values ($1, $2, $3, $4, $5, $6, $7, $8)",
      [boxId, finalCode, values.name, values.location, values.notes, times, ctx.by, ctx.at],
    );
    await record(ctx, "box", boxId, boxId, finalCode, "Created");
    ctx.result.code = finalCode;
    if (finalCode !== code) {
      await note(ctx, "renamed", `Code ${code} was already used by "${twin.name}", so the new box "${values.name}" is ${finalCode}. Print its label again.`);
    }
  },

  async "box.update"(ctx, op) {
    let box = await lockBox(ctx.db, uuid(op.id));
    if (!box) return note(ctx, "skipped", "An edit to a box that no longer exists was skipped.");
    if (box.deleted_at) {
      if (ctx.at <= ms(box.deleted_at)) {
        return note(ctx, "skipped", `${box.code} "${box.name}" was deleted on another device after this edit, so the edit was not used.`);
      }
      box = await restoreBox(ctx, box, { contents: true, reason: "it was edited afterwards" });
    }
    const { sets, times } = await mergeFields(ctx, box, op.changes, BOX_FIELDS, box.code);
    await writeFields(ctx, "boxes", box.id, sets, times);
    for (const line of await describe(ctx, box, sets)) await record(ctx, "box", box.id, box.id, box.code, line);
  },

  async "box.delete"(ctx, op) {
    const box = await lockBox(ctx.db, uuid(op.id));
    if (!box || box.deleted_at) return;
    // Compare device times only: the PC's receive time says nothing about when a change was made.
    const activity = await ctx.db.query(
      `select coalesce((select jsonb_agg(field_times) from items where box_id = $1 and deleted_at is null), '[]')
           || coalesce((select jsonb_agg(field_times) from photos where box_id = $1 and deleted_at is null), '[]') as times`,
      [box.id],
    );
    const latest = Math.max(newest(box.field_times), ...activity.rows[0].times.map(newest));
    if (latest > ctx.at) {
      return note(ctx, "kept", `${box.code} "${box.name}" was not deleted because it was changed on another device after the delete.`);
    }
    const when = new Date(ctx.at);
    await ctx.db.query("update items set deleted_at = $2 where box_id = $1 and deleted_at is null", [box.id, when]);
    await ctx.db.query("update photos set deleted_at = $2 where box_id = $1 and deleted_at is null", [box.id, when]);
    await ctx.db.query("update boxes set deleted_at = $2 where id = $1", [box.id, when]);
    await touch(ctx, "boxes", box.id);
    await record(ctx, "box", box.id, box.id, box.code, "Deleted");
  },

  /** Undo of a delete. */
  async "box.restore"(ctx, op) {
    const box = await lockBox(ctx.db, uuid(op.id));
    if (!box || !box.deleted_at) return;
    if (ctx.at <= ms(box.deleted_at)) return;
    await restoreBox(ctx, box, { contents: true });
    await touch(ctx, "boxes", box.id);
  },

  async "item.create"(ctx, op) {
    const item = op.item ?? {};
    const itemId = uuid(item.id);
    const values = { name: ITEM_FIELDS.name(item.name), quantity: quantity(item.quantity), notes: ITEM_FIELDS.notes(item.notes) };
    if ((await ctx.db.query("select 1 from items where id = $1", [itemId])).rowCount) return;
    let box = await lockBox(ctx.db, uuid(item.box_id));
    if (!box) return note(ctx, "skipped", `"${values.name}" couldn't be added because its box no longer exists.`);
    if (box.deleted_at) box = await restoreBox(ctx, box, { contents: false, reason: `"${values.name}" was added to it` });
    const twin = await ctx.db.query(
      "select quantity from items where box_id = $1 and deleted_at is null and lower(trim(name)) = $2 limit 1",
      [box.id, norm(values.name)],
    );
    await ctx.db.query(
      `insert into items (id, box_id, name, quantity, notes, field_times, updated_by, updated_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [itemId, box.id, values.name, values.quantity, values.notes, { name: ctx.at, quantity: ctx.at, notes: ctx.at, box_id: ctx.at }, ctx.by, ctx.at],
    );
    await record(ctx, "item", itemId, box.id, values.name, values.quantity === 1 ? `Added to ${box.code}` : `Added ${values.quantity} to ${box.code}`);
    if (twin.rowCount) {
      await note(ctx, "duplicate", `${box.code} now lists "${values.name}" twice. Both were kept; delete one if they're the same thing.`);
    }
  },

  async "item.update"(ctx, op) {
    const item = (await ctx.db.query("select * from items where id = $1 for update", [uuid(op.id)])).rows[0];
    if (!item) return note(ctx, "skipped", "An edit to an item that no longer exists was skipped.");
    let home = await lockBox(ctx.db, item.box_id);
    if (item.deleted_at) {
      if (ctx.at <= ms(item.deleted_at)) {
        return note(ctx, "skipped", `"${item.name}" was deleted on another device after this edit, so the edit was not used.`);
      }
      if (home?.deleted_at) home = await restoreBox(ctx, home, { contents: false, reason: `"${item.name}" was edited afterwards` });
      await ctx.db.query("update items set deleted_at = null where id = $1", [item.id]);
      await note(ctx, "restored", `"${item.name}" was deleted on another device, but was edited afterwards, so it was brought back.`);
      await record(ctx, "item", item.id, item.box_id, item.name, "Brought back");
    }
    const changes = { ...(op.changes ?? {}) };
    if (changes.box_id) {
      const target = await lockBox(ctx.db, uuid(changes.box_id.to));
      if (!target) {
        delete changes.box_id;
        await note(ctx, "skipped", `"${item.name}" stayed where it was because the box it was moved to no longer exists.`);
      } else {
        if (target.deleted_at) await restoreBox(ctx, target, { contents: false, reason: `"${item.name}" was moved into it` });
        changes.box_id = { ...changes.box_id, to: target.id };
        if (changes.box_id.from) changes.box_id.from = await resolveBox(ctx.db, changes.box_id.from);
      }
    }
    const { sets, times } = await mergeFields(ctx, item, changes, ITEM_FIELDS, `"${item.name}"`);
    await writeFields(ctx, "items", item.id, sets, times);
    const boxId = sets.box_id ?? item.box_id;
    for (const line of await describe(ctx, item, sets)) await record(ctx, "item", item.id, boxId, sets.name ?? item.name, line);
  },

  async "item.delete"(ctx, op) {
    const item = (await ctx.db.query("select * from items where id = $1 for update", [uuid(op.id)])).rows[0];
    if (!item || item.deleted_at) return;
    if (newest(item.field_times) > ctx.at) {
      return note(ctx, "kept", `"${item.name}" was not deleted because it was changed on another device after the delete.`);
    }
    await ctx.db.query("update items set deleted_at = $2 where id = $1", [item.id, new Date(ctx.at)]);
    await touch(ctx, "items", item.id);
    await record(ctx, "item", item.id, item.box_id, item.name, "Deleted");
  },

  /** Undo of a delete. */
  async "item.restore"(ctx, op) {
    const item = (await ctx.db.query("select * from items where id = $1 for update", [uuid(op.id)])).rows[0];
    if (!item || !item.deleted_at || ctx.at <= ms(item.deleted_at)) return;
    const home = await lockBox(ctx.db, item.box_id);
    if (home?.deleted_at) await restoreBox(ctx, home, { contents: false, reason: `"${item.name}" was brought back` });
    await ctx.db.query("update items set deleted_at = null where id = $1", [item.id]);
    await touch(ctx, "items", item.id);
    await record(ctx, "item", item.id, item.box_id, item.name, "Brought back");
  },

  async "photo.create"(ctx, op) {
    const photo = op.photo ?? {};
    const photoId = uuid(photo.id);
    if ((await ctx.db.query("select 1 from photos where id = $1", [photoId])).rowCount) return;
    let box = await lockBox(ctx.db, uuid(photo.box_id));
    if (!box) return note(ctx, "skipped", "A photo couldn't be added because its box no longer exists.");
    if (box.deleted_at) box = await restoreBox(ctx, box, { contents: false, reason: "a photo was added to it" });
    await ctx.extra.savePhoto(`${photoId}.jpg`);
    await ctx.db.query(
      "insert into photos (id, box_id, path, field_times) values ($1, $2, $3, $4)",
      [photoId, box.id, `${photoId}.jpg`, { added: ctx.at }],
    );
    await record(ctx, "box", box.id, box.id, box.code, "Photo added");
  },

  async "photo.delete"(ctx, op) {
    const { rows } = await ctx.db.query(
      "update photos set deleted_at = $2 where id = $1 and deleted_at is null returning box_id",
      [uuid(op.id), new Date(ctx.at)],
    );
    if (rows[0]) await record(ctx, "box", rows[0].box_id, rows[0].box_id, await codeOf(ctx.db, rows[0].box_id), "Photo removed");
  },

  /** Undo of a photo removal. */
  async "photo.restore"(ctx, op) {
    const { rows } = await ctx.db.query(
      "update photos set deleted_at = null where id = $1 and deleted_at is not null returning box_id",
      [uuid(op.id)],
    );
    if (rows[0]) await record(ctx, "box", rows[0].box_id, rows[0].box_id, await codeOf(ctx.db, rows[0].box_id), "Photo brought back");
  },
};

/** Removes rows deleted more than 30 days ago, plus old records. Returns photo files to delete. */
export async function purge(pool) {
  const cutoff = `now() - interval '${PURGE_DAYS} days'`;
  const photos = await pool.query(
    `delete from photos where deleted_at < ${cutoff}
        or box_id in (select id from boxes where deleted_at < ${cutoff})
     returning path`,
  );
  await pool.query(`delete from items where deleted_at < ${cutoff}`);
  await pool.query(`delete from boxes where deleted_at < ${cutoff}`);
  await pool.query("delete from box_aliases where box_id not in (select id from boxes)");
  await pool.query("delete from applied_ops where applied_at < now() - interval '120 days'");
  await pool.query("delete from sync_log where at < now() - interval '180 days'");
  await pool.query("delete from history where at < extract(epoch from now() - interval '2 years') * 1000");
  return photos.rows.map((r) => r.path);
}
