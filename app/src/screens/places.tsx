import { useMemo } from "preact/hooks";
import { useApp } from "../app";
import { groupByPlace, plural } from "../lib";
import { Icon } from "../ui";
import { BoxRow, ItemRow, PlaceRow } from "./rows";

export function PlacesScreen() {
  const { data } = useApp();
  const places = useMemo(() => groupByPlace(data), [data]);

  if (!places.length) {
    return <p class="status">Places appear here once you've added a box. <a href="#/new">Add a box</a></p>;
  }
  return (
    <>
      <h1>Places</h1>
      <p class="muted pagesub">{plural(places.filter((p) => p.name).length, "place")}, {plural(data.boxes.length, "box", "boxes")}</p>
      <div class="card">
        {places.map((place) => <PlaceRow key={place.name ?? ""} place={place} />)}
      </div>
    </>
  );
}

export function PlaceScreen({ place }: { place: string }) {
  const { data } = useApp();
  const group = useMemo(() => groupByPlace(data).find((g) => (g.name ?? "") === place), [data, place]);

  if (!group) {
    return (
      <div class="status">
        <p>Nothing is stored in this place anymore.</p>
        <a class="btn" href="#/places">All places</a>
      </div>
    );
  }
  const boxById = new Map(group.boxes.map((b) => [b.id, b]));
  const items = data.items.filter((i) => boxById.has(i.box_id));

  return (
    <>
      <a class="backlink" href="#/places"><Icon name="back" size={18} />All places</a>
      <h1>{group.name ?? "No place set"}</h1>
      <p class="muted pagesub">{plural(group.boxes.length, "box", "boxes")}, {plural(items.length, "item")}</p>
      <h2 class="place">Boxes</h2>
      <div class="card">{group.boxes.map((box) => <BoxRow key={box.id} box={box} />)}</div>
      {items.length > 0 && (
        <>
          <h2 class="place">Everything here</h2>
          <div class="card">
            {items.map((item) => <ItemRow key={item.id} item={item} box={boxById.get(item.box_id)!} />)}
          </div>
        </>
      )}
    </>
  );
}
