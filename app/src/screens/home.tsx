import { useMemo, useState } from "preact/hooks";
import { useApp } from "../app";
import { groupByPlace, matches, placePath, plural, searchWords } from "../lib";
import { Icon, Tag } from "../ui";
import { BoxRow, ItemRow, PlaceRow } from "./rows";

const SEARCH_KEY = "storage-bins-search";
function savedSearch(): string {
  try {
    return sessionStorage.getItem(SEARCH_KEY) ?? "";
  } catch {
    return "";
  }
}

export function HomeScreen() {
  const { data } = useApp();
  const [term, setTermState] = useState(savedSearch);
  const setTerm = (value: string) => {
    setTermState(value);
    try {
      sessionStorage.setItem(SEARCH_KEY, value);
    } catch {
      /* private browsing: search just isn't remembered */
    }
  };
  const query = term.trim();

  if (!data.boxes.length) {
    return (
      <div class="empty">
        <Tag code="B-01" size="lg" />
        <h1>Start with your first box</h1>
        <p class="muted">Name it, list what's inside, then print its label and stick it on.</p>
        <a class="btn" href="#/new"><Icon name="plus" />Add a box</a>
      </div>
    );
  }

  return (
    <>
      <div class="searchbar">
        <Icon name="search" />
        <input type="search" placeholder="Search items, boxes, places, notes" aria-label="Search everything" autocomplete="off"
          value={term} onInput={(e) => setTerm(e.currentTarget.value)} />
      </div>
      {query ? <Results term={query} /> : <AllBoxes />}
    </>
  );
}

function AllBoxes() {
  const { data } = useApp();
  const places = useMemo(() => groupByPlace(data), [data]);
  const pieces = data.items.reduce((sum, item) => sum + item.quantity, 0);
  const out = data.items.filter((i) => i.checked_out_to).length;

  return (
    <>
      {out > 0 && (
        <a class="note outnote" href="#/items/out">
          {plural(out, "item is", "items are")} taken out of their boxes. See who has them
        </a>
      )}
      <div class="stats">
        <a href="#/"><strong>{data.boxes.length}</strong>{data.boxes.length === 1 ? "Box" : "Boxes"}</a>
        <a href="#/places"><strong>{places.filter((p) => p.name).length}</strong>{places.filter((p) => p.name).length === 1 ? "Place" : "Places"}</a>
        <a href="#/items"><strong>{data.items.length}</strong>{data.items.length === 1 ? "Item" : "Items"}</a>
        <a href="#/items"><strong>{pieces}</strong>{pieces === 1 ? "Piece" : "Pieces"}</a>
      </div>
      <div class="listhead">
        <h2 class="listtitle">Your boxes</h2>
        <a class="btn btn-small" href="#/new"><Icon name="plus" size={18} />New box</a>
      </div>
      {places.map((place) => (
        <section key={place.name ?? ""}>
          <h2 class="place">
            {place.name
              ? <a class="placelink" href={"#" + placePath(place.name)}><Icon name="pin" size={18} />{place.name}</a>
              : "No place set"}
          </h2>
          <div class="card">{place.boxes.map((box) => <BoxRow key={box.id} box={box} />)}</div>
        </section>
      ))}
    </>
  );
}

function Results({ term }: { term: string }) {
  const { data } = useApp();
  const results = useMemo(() => {
    const words = searchWords(term);
    const boxById = new Map(data.boxes.map((b) => [b.id, b]));
    return {
      boxById,
      places: groupByPlace(data).filter((p) => p.name && matches(words, p.name)),
      boxes: data.boxes.filter((b) => matches(words, b.code, b.name, b.location, b.notes)),
      items: data.items.filter((i) => {
        const b = boxById.get(i.box_id)!;
        return matches(words, i.name, i.notes, b.code, b.name, b.location);
      }),
    };
  }, [data, term]);
  const { boxById, places, boxes, items } = results;

  if (!items.length && !boxes.length && !places.length) {
    return <p class="status">Nothing matches "{term}". Try a shorter word.</p>;
  }
  return (
    <>
      <p class="muted pagesub">{plural(places.length + boxes.length + items.length, "result")}</p>
      {places.length > 0 && (
        <section>
          <h2 class="place">Places</h2>
          <div class="card">{places.map((place) => <PlaceRow key={place.name} place={place} term={term} />)}</div>
        </section>
      )}
      {boxes.length > 0 && (
        <section>
          <h2 class="place">Boxes</h2>
          <div class="card">{boxes.map((box) => <BoxRow key={box.id} box={box} term={term} />)}</div>
        </section>
      )}
      {items.length > 0 && (
        <section>
          <h2 class="place">Items</h2>
          <div class="card">
            {items.map((item) => <ItemRow key={item.id} item={item} box={boxById.get(item.box_id)!} term={term} />)}
          </div>
        </section>
      )}
    </>
  );
}
