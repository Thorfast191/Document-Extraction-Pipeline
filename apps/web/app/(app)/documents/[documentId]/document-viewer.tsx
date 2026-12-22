"use client";

import { useEffect, useState } from "react";
import type { DocumentDetail, ValueDetail } from "../../../../lib/documents";

/** Shows the page image and outlines where the selected value was read from. */
export function DocumentViewer({
  pages,
  selected,
  fileName,
}: {
  pages: DocumentDetail["pages"];
  selected: ValueDetail | null;
  fileName: string;
}) {
  const [pageId, setPageId] = useState(pages[0]?.id);
  useEffect(() => {
    if (selected?.pageId) setPageId(selected.pageId);
  }, [selected]);

  const page = pages.find((p) => p.id === pageId) ?? pages[0];
  if (!page) return <div className="viewer empty">The document will appear here once it has been read.</div>;
  const box = selected?.pageId === page.id ? selected.box : null;
  const pad = page.width * 0.004;

  return (
    <div className="viewer">
      {pages.length > 1 && (
        <div className="tabs" role="group" aria-label="Pages">
          {pages.map((p) => (
            <button key={p.id} type="button" aria-pressed={p.id === page.id} onClick={() => setPageId(p.id)}>
              Page {p.pageNumber}
            </button>
          ))}
        </div>
      )}
      {page.hasImage ? (
        <svg viewBox={`0 0 ${page.width} ${page.height}`} role="img" aria-label={`${fileName}, page ${page.pageNumber}`}>
          <image href={`/api/pages/${page.id}/image`} width={page.width} height={page.height} />
          {box && (
            <rect
              data-testid="highlight"
              className="highlight"
              x={box.x - pad}
              y={box.y - pad}
              width={box.width + pad * 2}
              height={box.height + pad * 2}
            />
          )}
        </svg>
      ) : (
        <p>There is no picture of this page.</p>
      )}
      {selected && !selected.box && (
        <p className="hint">
          {selected.value === null
            ? `${selected.label} was not found on this invoice.`
            : `${selected.label} was not found word for word on the page, so it cannot be highlighted.`}
        </p>
      )}
    </div>
  );
}
