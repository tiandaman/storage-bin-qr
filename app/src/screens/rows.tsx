import { useApp } from "../app";
import { boxPath, placePath, plural, type PlaceGroup } from "../lib";
import type { Box, Item } from "../types";
import { Highlight, Icon, Tag } from "../ui";

export function BoxRow({ box, term = "" }: { box: Box; term?: string }) {
  const { data } = useApp();
  const count = data.items.filter((i) => i.box_id === box.id).length;
  return (
    <a class="row" href={"#" + boxPath(box.code)}>
      <Tag code={box.code} />
      <span class="row-main">
        <span class="row-title"><Highlight text={box.name} term={term} /></span>
        {term && box.location && <span class="row-sub"><Highlight text={box.location} term={term} /></span>}
      </span>
      <span class="row-meta">{plural(count, "item")}</span>
      <Icon name="chevron" size={18} />
    </a>
  );
}

export function ItemRow({ item, box, term = "" }: { item: Item; box: Box; term?: string }) {
  return (
    <a class="row" href={"#" + boxPath(box.code)}>
      <Tag code={box.code} />
      <span class="row-main">
        <span class="row-title">
          <Highlight text={item.name} term={term} />
          {item.quantity > 1 && <span class="qty"> ×{item.quantity}</span>}
        </span>
        {item.checked_out_to && <span><span class="outtag">Out with {item.checked_out_to}</span></span>}
        {item.notes && <span class="row-sub"><Highlight text={item.notes} term={term} /></span>}
        <span class="row-sub">
          <Highlight text={box.name + (box.location ? `, ${box.location}` : "")} term={term} />
        </span>
      </span>
      <Icon name="chevron" size={18} />
    </a>
  );
}

export function PlaceRow({ place, term = "" }: { place: PlaceGroup; term?: string }) {
  return (
    <a class="row" href={"#" + placePath(place.name)}>
      <span class="rowicon"><Icon name="pin" /></span>
      <span class="row-main">
        <span class="row-title">{place.name ? <Highlight text={place.name} term={term} /> : "No place set"}</span>
        <span class="row-sub">{plural(place.boxes.length, "box", "boxes")}, {plural(place.itemCount, "item")}</span>
      </span>
      <Icon name="chevron" size={18} />
    </a>
  );
}
