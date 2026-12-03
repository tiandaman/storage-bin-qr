import { useEffect, useRef, useState } from "preact/hooks";
import { useApp } from "../app";
import { boxUrl, go, parseItems, plural, qrSvg, shrinkImage, when } from "../lib";
import type { Box, HistoryEntry, Item, Photo } from "../types";
import { ConfirmSheet, Icon, Sheet, Tag } from "../ui";

function History({ entries, showSubject }: { entries: HistoryEntry[]; showSubject?: boolean }) {
  if (!entries.length) return <p class="muted">No changes recorded yet.</p>;
  return (
    <ul class="history">
      {entries.map((e, i) => (
        <li key={i}>
          {showSubject && e.entity === "item" ? `${e.subject}: ` : ""}{e.text}
          <span class="muted">{e.by}, {when(e.at)}</span>
        </li>
      ))}
    </ul>
  );
}

export function BoxScreen({ code }: { code: string }) {
  const { data, store, act } = useApp();
  const box = data.boxes.find((b) => b.code === code);
  const [name, setName] = useState("");
  const [quantity, setQuantity] = useState(1);
  const [editing, setEditing] = useState<Item | null>(null);
  const [viewing, setViewing] = useState<Photo | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [quickAdd, setQuickAdd] = useState(false);
  const [uploading, setUploading] = useState(false);
  const nameInput = useRef<HTMLInputElement>(null);

  const photos = box ? data.photos.filter((p) => p.box_id === box.id) : [];
  const paths = photos.map((p) => p.path).join("|");
  const [urls, setUrls] = useState<Record<string, string>>({});
  useEffect(() => {
    let current = true;
    store.photoUrls(paths ? paths.split("|") : []).then((u) => current && setUrls(u), () => {});
    return () => {
      current = false;
    };
  }, [paths, store]);

  if (!box) {
    return (
      <div class="empty">
        <Tag code={code} size="lg" />
        <h1>This label isn't set up yet</h1>
        <p class="muted">No box uses the code {code}. Create it now, or go back to your boxes.</p>
        <a class="btn" href={"#/new/" + encodeURIComponent(code)}><Icon name="plus" />Create box {code}</a>
        <a class="textbtn" href="#/">All boxes</a>
      </div>
    );
  }

  const items = data.items.filter((i) => i.box_id === box.id);
  const out = items.filter((i) => i.checked_out_to);
  const recent = (data.history ?? []).filter((e) => e.box_id === box.id || e.entity_id === box.id).slice(0, 8);

  const addItem = async (e: Event) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    let added = "";
    const ok = await act(
      async () => {
        added = await store.addItem(box.id, trimmed, Math.max(1, quantity || 1));
      },
      `Added ${trimmed}`,
      () => store.deleteItem(added),
    );
    if (ok) {
      setName("");
      setQuantity(1);
      nameInput.current?.focus();
    }
  };

  const addPhoto = async (e: Event) => {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    setUploading(true);
    await act(async () => store.addPhoto(box.id, await shrinkImage(file)), "Photo added");
    setUploading(false);
  };

  const deleteBox = async () => {
    setConfirmDelete(false);
    const snapshot = { box, items, photos };
    if (await act(() => store.deleteBox(box, photos), `${box.code} deleted`, () => store.restoreBox(snapshot.box, snapshot.items, snapshot.photos))) {
      go("/");
    }
  };

  return (
    <>
      <a class="backlink" href="#/"><Icon name="back" size={18} />All boxes</a>

      <header class="boxhead">
        <Tag code={box.code} size="lg" />
        <div class="boxhead-text">
          <h1>{box.name}</h1>
          <p class="muted where"><Icon name="pin" size={18} />{box.location ?? "No place set"}</p>
          {box.updated_by && box.updated_at && <p class="byline">Changed by {box.updated_by}, {when(box.updated_at)}</p>}
        </div>
        <a class="btn btn-quiet btn-small" href={"#/edit/" + encodeURIComponent(box.code)}>Edit</a>
      </header>
      {box.notes && <p class="boxnotes">{box.notes}</p>}

      <form class="additem" onSubmit={addItem}>
        <input ref={nameInput} placeholder="Add an item" aria-label="Item name" autocomplete="off" required
          value={name} onInput={(e) => setName(e.currentTarget.value)} />
        <input class="qtyinput" type="number" min={1} inputMode="numeric" aria-label="How many"
          value={quantity} onInput={(e) => setQuantity(parseInt(e.currentTarget.value, 10))} />
        <button class="btn">Add</button>
      </form>
      <button class="textbtn" onClick={() => setQuickAdd(true)}><Icon name="list" size={18} />Add several at once</button>

      <h2 class="place">
        {items.length ? plural(items.length, "item") : "Nothing in this box yet"}
        {out.length > 0 && `, ${out.length} taken out`}
      </h2>
      {items.length > 0 && (
        <div class="card">
          {items.map((item) => (
            <button class="row" key={item.id} onClick={() => setEditing(item)} aria-label={`Edit ${item.name}`}>
              <span class="row-main">
                <span class="row-title">{item.name}</span>
                {item.checked_out_to && <span><span class="outtag">Out with {item.checked_out_to}</span></span>}
                {item.notes && <span class="row-sub">{item.notes}</span>}
              </span>
              {item.quantity > 1 && <span class="count">×{item.quantity}</span>}
              <Icon name="chevron" size={18} />
            </button>
          ))}
        </div>
      )}

      <h2 class="place">Photos</h2>
      <div class="photos">
        {photos.map((photo) => (
          <button key={photo.id} class="photo" onClick={() => setViewing(photo)} aria-label="Open photo">
            {urls[photo.path] && <img src={urls[photo.path]} alt="Inside the box" />}
          </button>
        ))}
        <label class={"photo photo-add" + (uploading ? " busy" : "")}>
          <Icon name="camera" size={26} />
          {uploading ? "Saving" : "Add photo"}
          <input type="file" accept="image/*" capture="environment" hidden disabled={uploading} onChange={addPhoto} />
        </label>
      </div>

      <h2 class="place">Label</h2>
      <div class="card labelcard">
        <div class="qr" dangerouslySetInnerHTML={{ __html: qrSvg(boxUrl(box.code)) }} />
        <div>
          <p>Scan this with any phone camera to open {box.code}.</p>
          <a class="btn btn-quiet btn-small" href={"#/labels/" + encodeURIComponent(box.code)}><Icon name="print" size={18} />Print label</a>
        </div>
      </div>

      <h2 class="place">Recent changes</h2>
      <div class="card historycard"><History entries={recent} showSubject /></div>

      <button class="textbtn danger" onClick={() => setConfirmDelete(true)}>Delete this box</button>

      {editing && <ItemSheet item={items.find((i) => i.id === editing.id) ?? editing} box={box} onClose={() => setEditing(null)} />}
      {quickAdd && <QuickAddSheet box={box} onClose={() => setQuickAdd(false)} />}
      {viewing && (
        <Sheet title="Photo" onClose={() => setViewing(null)}>
          {urls[viewing.path] && <img class="bigphoto" src={urls[viewing.path]} alt="Inside the box" />}
          <div class="actions">
            <button class="btn btn-quiet" onClick={() => setViewing(null)}>Close</button>
            <button class="btn btn-danger" onClick={async () => {
              const photo = viewing;
              setViewing(null);
              await act(() => store.deletePhoto(photo), "Photo removed", () => store.restorePhoto(photo));
            }}>Remove photo</button>
          </div>
        </Sheet>
      )}
      {confirmDelete && (
        <ConfirmSheet
          title={`Delete ${box.code}?`}
          body={`"${box.name}" and its ${plural(items.length, "item")} will be removed. You can undo right after, and it's kept for 30 days in case another device still changes it.`}
          action="Delete box"
          onConfirm={deleteBox}
          onCancel={() => setConfirmDelete(false)}
        />
      )}
    </>
  );
}

function QuickAddSheet({ box, onClose }: { box: Box; onClose: () => void }) {
  const { store, act } = useApp();
  const [text, setText] = useState("");
  const parsed = parseItems(text);

  const add = async (e: Event) => {
    e.preventDefault();
    if (!parsed.length) return;
    const added: string[] = [];
    const ok = await act(
      async () => {
        for (const item of parsed) added.push(await store.addItem(box.id, item.name, item.quantity));
      },
      `Added ${plural(parsed.length, "item")} to ${box.code}`,
      async () => {
        for (const id of added) await store.deleteItem(id);
      },
    );
    if (ok) onClose();
  };

  return (
    <Sheet title={`Add to ${box.code}`} onClose={onClose}>
      <form onSubmit={add}>
        <label for="q-text">One item per line. Put the count first or last.</label>
        <textarea id="q-text" rows={6} placeholder={"3 hammers\nduct tape\nextension cord x2"} value={text}
          onInput={(e) => setText(e.currentTarget.value)} />
        <p class="help">Tip: tap the microphone on the keyboard and say the list.</p>
        {parsed.length > 0 && (
          <div class="card quickpreview">
            {parsed.map((item, i) => (
              <div class="row" key={i}>
                <span class="row-main"><span class="row-title">{item.name}</span></span>
                {item.quantity > 1 && <span class="count">×{item.quantity}</span>}
              </div>
            ))}
          </div>
        )}
        <div class="actions">
          <button class="btn" disabled={!parsed.length}>{parsed.length ? `Add ${plural(parsed.length, "item")}` : "Add"}</button>
          <button type="button" class="btn btn-quiet" onClick={onClose}>Cancel</button>
        </div>
      </form>
    </Sheet>
  );
}

function ItemSheet({ item, box, onClose }: { item: Item; box: Box; onClose: () => void }) {
  const { data, store, act } = useApp();
  const [name, setName] = useState(item.name);
  const [quantity, setQuantity] = useState(item.quantity);
  const [notes, setNotes] = useState(item.notes ?? "");
  const [moveTo, setMoveTo] = useState("");
  const [taker, setTaker] = useState(data.me?.name ?? "");
  const others = data.boxes.filter((b) => b.id !== box.id);
  const history = (data.history ?? []).filter((e) => e.entity_id === item.id).slice(0, 10);

  const save = async (e: Event) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    const target = others.find((b) => b.id === moveTo);
    const before = { name: item.name, quantity: item.quantity, notes: item.notes, box_id: item.box_id };
    const saved = await act(
      () => store.updateItem(item.id, {
        name: trimmed,
        quantity: Math.max(1, quantity || 1),
        notes: notes.trim() || null,
        ...(target ? { box_id: target.id } : {}),
      }),
      target ? `Moved to ${target.code}` : "Saved",
      () => store.updateItem(item.id, before),
    );
    if (saved) onClose();
  };

  const takeOut = async () => {
    const who = taker.trim() || data.me?.name || "Someone";
    if (await act(
      () => store.updateItem(item.id, { checked_out_to: who, checked_out_at: Date.now() }),
      `${item.name} marked as out with ${who}`,
      () => store.updateItem(item.id, { checked_out_to: null, checked_out_at: null }),
    )) onClose();
  };

  const putBack = async () => {
    const before = { checked_out_to: item.checked_out_to ?? null, checked_out_at: item.checked_out_at ?? null };
    if (await act(
      () => store.updateItem(item.id, { checked_out_to: null, checked_out_at: null }),
      `${item.name} is back in ${box.code}`,
      () => store.updateItem(item.id, before),
    )) onClose();
  };

  const remove = async () => {
    const snapshot = { ...item };
    if (await act(() => store.deleteItem(item.id), `${item.name} deleted`, () => store.restoreItem(snapshot))) onClose();
  };

  return (
    <Sheet title={item.name} onClose={onClose}>
      {item.checked_out_to ? (
        <div class="outbox">
          <p>Taken out by <strong>{item.checked_out_to}</strong>{item.checked_out_at ? `, ${when(item.checked_out_at)}` : ""}.</p>
          <button type="button" class="btn btn-small" onClick={putBack}>Put back in {box.code}</button>
        </div>
      ) : (
        <div class="pair takeout">
          <div class="grow">
            <label for="i-taker">Taking it out? Who has it</label>
            <input id="i-taker" value={taker} onInput={(e) => setTaker(e.currentTarget.value)} />
          </div>
          <button type="button" class="btn btn-quiet takeout-btn" onClick={takeOut}>Take out</button>
        </div>
      )}
      <form onSubmit={save}>
        <div class="pair">
          <div class="grow">
            <label for="i-name">Name</label>
            <input id="i-name" required value={name} onInput={(e) => setName(e.currentTarget.value)} />
          </div>
          <div>
            <label for="i-qty">How many</label>
            <input id="i-qty" class="qtyinput" type="number" min={1} inputMode="numeric" value={quantity}
              onInput={(e) => setQuantity(parseInt(e.currentTarget.value, 10))} />
          </div>
        </div>
        <label for="i-notes">Notes</label>
        <input id="i-notes" value={notes} placeholder="Optional" onInput={(e) => setNotes(e.currentTarget.value)} />
        {others.length > 0 && (
          <>
            <label for="i-move">Box</label>
            <select id="i-move" value={moveTo} onChange={(e) => setMoveTo(e.currentTarget.value)}>
              <option value="">Keep in {box.code}, {box.name}</option>
              {others.map((b) => <option key={b.id} value={b.id}>Move to {b.code}, {b.name}</option>)}
            </select>
          </>
        )}
        <div class="actions">
          <button class="btn">Save</button>
          <button type="button" class="btn btn-quiet" onClick={onClose}>Cancel</button>
          <button type="button" class="btn btn-danger push" onClick={remove}>Delete</button>
        </div>
      </form>
      <h2 class="place">History</h2>
      {item.updated_by && item.updated_at && <p class="byline">Last changed by {item.updated_by}, {when(item.updated_at)}</p>}
      <History entries={history} />
    </Sheet>
  );
}
