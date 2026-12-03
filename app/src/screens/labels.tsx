import { useState } from "preact/hooks";
import { useApp } from "../app";
import { buildLabelPdf, pageCount } from "../labelPdf";
import { boxUrl, plural, qrSvg } from "../lib";
import { Icon, Tag } from "../ui";

const MAX_PER_BOX = 20;
const isTouchDevice = () => navigator.maxTouchPoints > 1;

function Stepper({ title, help, value, onChange }: { title: string; help: string; value: number; onChange: (n: number) => void }) {
  return (
    <div class="stepper">
      <div class="stepper-text">
        <span class="row-title">{title}</span>
        <span class="muted">{help}</span>
      </div>
      <div class="stepper-controls">
        <button type="button" class="stepbtn" aria-label={`Fewer ${title}`} disabled={value <= 0} onClick={() => onChange(value - 1)}>−</button>
        <output aria-live="polite">{value}</output>
        <button type="button" class="stepbtn" aria-label={`More ${title}`} disabled={value >= MAX_PER_BOX} onClick={() => onChange(value + 1)}>+</button>
      </div>
    </div>
  );
}

export function LabelsScreen({ only }: { only: string }) {
  const { data, toast } = useApp();
  const [picked, setPicked] = useState<Set<string>>(
    () => new Set(data.boxes.filter((b) => !only || b.code === only).map((b) => b.id)),
  );
  const [qrCount, setQrCount] = useState(1);
  const [sideCount, setSideCount] = useState(2);
  const toggle = (id: string) => {
    const next = new Set(picked);
    if (!next.delete(id)) next.add(id);
    setPicked(next);
  };
  const chosen = data.boxes.filter((b) => picked.has(b.id));
  const counts = { qr: qrCount, side: sideCount };
  const total = chosen.length * (qrCount + sideCount);
  const pages = pageCount(chosen.length, counts);

  // On iPhone the share sheet's Print action reaches AirPrint, including from the Home Screen.
  const print = async () => {
    try {
      const pdf = buildLabelPdf(chosen.map((b) => ({ code: b.code, name: b.name, url: boxUrl(b.code) })), counts);
      const blob = new Blob([pdf as BlobPart], { type: "application/pdf" });
      const file = new File([blob], "storage-bin-labels.pdf", { type: "application/pdf" });
      if (isTouchDevice() && navigator.canShare?.({ files: [file] })) {
        try {
          await navigator.share({ files: [file] });
        } catch (err) {
          if ((err as Error).name !== "AbortError") throw err;
        }
        return;
      }
      const url = URL.createObjectURL(blob);
      if (!window.open(url, "_blank")) location.href = url;
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch {
      toast("Couldn't open the print sheet. Try again.");
    }
  };

  if (!data.boxes.length) {
    return <p class="status">Labels appear here once you've added a box. <a href="#/new">Add a box</a></p>;
  }

  const sample = chosen[0];
  return (
    <>
      <h1>Print labels</h1>
      <p class="muted">Pick your boxes, then choose how many labels each box needs.</p>
      <div class="listhead">
        <span>
          <button class="textbtn" onClick={() => setPicked(new Set(data.boxes.map((b) => b.id)))}>All</button>
          <button class="textbtn" onClick={() => setPicked(new Set())}>None</button>
        </span>
      </div>
      <div class="card">
        {data.boxes.map((box) => (
          <label class="row" key={box.id}>
            <input type="checkbox" checked={picked.has(box.id)} onChange={() => toggle(box.id)} />
            <Tag code={box.code} />
            <span class="row-main"><span class="row-title">{box.name}</span></span>
          </label>
        ))}
      </div>

      <h2 class="place">How many per box?</h2>
      <div class="card">
        <Stepper title="QR labels" help="Large, with QR code and box name" value={qrCount} onChange={setQrCount} />
        <Stepper title="Side and top labels" help="Big box code and name, no QR" value={sideCount} onChange={setSideCount} />
      </div>

      <button class="btn btn-block printbtn" disabled={!total} onClick={print}>
        <Icon name="print" />Print {plural(total, "label")}{total > 0 && ` · ${plural(pages, "page")}`}
      </button>
      {total > 0 && <p class="muted printhint">On iPhone, choose Print in the share menu. Use Letter paper at 100%.</p>}

      {sample && total > 0 && (
        <>
          <h2 class="place">Preview{chosen.length > 1 ? ` of ${sample.code}` : ""}</h2>
          <div class="labelpreview">
            {qrCount > 0 && (
              <div class="biglabel">
                <div class="biglabel-band">
                  <div class="biglabel-code">{sample.code}</div>
                  <div class="biglabel-name">{sample.name}</div>
                </div>
                <div class="qr" dangerouslySetInnerHTML={{ __html: qrSvg(boxUrl(sample.code)) }} />
              </div>
            )}
            {sideCount > 0 && (
              <div class="biglabel">
                <div class="biglabel-band"><div class="biglabel-code biglabel-code-lg">{sample.code}</div></div>
                <div class="biglabel-foot">{sample.name}</div>
              </div>
            )}
          </div>
        </>
      )}
    </>
  );
}
