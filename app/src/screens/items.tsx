import { useMemo, useState } from "preact/hooks";
import { useApp } from "../app";
import { matches, plural, searchWords } from "../lib";
import type { Box, Item } from "../types";
import { Icon } from "../ui";
import { ItemRow } from "./rows";

type Sort = "name" | "box" | "place" | "quantity";

const text = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: "base", numeric: true });
const SORTS: Record<Sort, (a: Item, b: Item, box: (i: Item) => Box) => number> = {
  name: (a, b) => text(a.name, b.name),
  box: (a, b, box) => text(box(a).code, box(b).code) || text(a.name, b.name),
  place: (a, b, box) => text(box(a).location ?? "￿", box(b).location ?? "￿") || text(box(a).code, box(b).code) || text(a.name, b.name),
  quantity: (a, b) => b.quantity - a.quantity || text(a.name, b.name),
};

export function ItemsScreen({ outOnly = false }: { outOnly?: boolean }) {
  const { data } = useApp();
  const [term, setTerm] = useState("");
  const [sort, setSort] = useState<Sort>("name");
  const [onlyOut, setOnlyOut] = useState(outOnly);
  const boxes = useMemo(() => new Map(data.boxes.map((b) => [b.id, b])), [data]);
  const outCount = data.items.filter((i) => i.checked_out_to).length;

  const items = useMemo(() => {
    const words = searchWords(term);
    const box = (item: Item) => boxes.get(item.box_id)!;
    return data.items
      .filter((i) => {
        if (onlyOut && !i.checked_out_to) return false;
        const b = box(i);
        return matches(words, i.name, i.notes, i.checked_out_to, b.code, b.name, b.location);
      })
      .sort((a, b) => SORTS[sort](a, b, box));
  }, [data, boxes, term, sort, onlyOut]);

  if (!data.items.length) {
    return <p class="status">Items appear here once you add them to a box. <a href="#/">Go to boxes</a></p>;
  }
  const pieces = items.reduce((sum, item) => sum + item.quantity, 0);

  return (
    <>
      <h1>All items</h1>
      <p class="muted pagesub">{plural(items.length, "item")}, {plural(pieces, "piece")}</p>
      <div class="toolbar">
        <div class="searchbar">
          <Icon name="search" />
          <input type="search" placeholder="Filter items" aria-label="Filter items" autocomplete="off"
            value={term} onInput={(e) => setTerm(e.currentTarget.value)} />
        </div>
        <select aria-label="Sort items" value={sort} onChange={(e) => setSort(e.currentTarget.value as Sort)}>
          <option value="name">A to Z</option>
          <option value="box">By box</option>
          <option value="place">By place</option>
          <option value="quantity">Most first</option>
        </select>
      </div>
      <div class="chips">
        <button class="chip" aria-pressed={!onlyOut} onClick={() => setOnlyOut(false)}>All</button>
        <button class="chip" aria-pressed={onlyOut} onClick={() => setOnlyOut(true)}>Taken out ({outCount})</button>
      </div>
      {onlyOut && !items.length && !term.trim() ? (
        <p class="status">Nothing is taken out right now.</p>
      ) : items.length ? (
        <div class="card listcard">
          {items.map((item) => <ItemRow key={item.id} item={item} box={boxes.get(item.box_id)!} term={term.trim()} />)}
        </div>
      ) : (
        <p class="status">Nothing matches "{term.trim()}". Try a shorter word.</p>
      )}
    </>
  );
}
