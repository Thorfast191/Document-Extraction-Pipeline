import type { Line } from "./layout.js";

export interface TableRegion {
  tableId: string;
  startLineIndex: number;
  endLineIndex: number;
  columnBoundaries: number[];
}

const GAP_THRESHOLD_PX = 18;
const MIN_ROWS = 3;
const MIN_COLS = 2;
const COLUMN_ALIGN_TOLERANCE_PX = 25;

/**
 * Heuristic table detection: a run of >= MIN_ROWS consecutive lines whose
 * items split into the same number of column groups (by horizontal gap),
 * with column start positions aligned across the run, is treated as a
 * table. This is deliberately simple for a Phase 3 prototype — it is
 * expected to miss single-column line-item lists and tables with
 * irregular spacing; see docs/PLAN.md and the Gate 3 report for known
 * failure modes per fixture.
 */
export function detectTables(lines: Line[]): TableRegion[] {
  const columnStartsPerLine = lines.map((line) => columnStarts(line));

  const regions: TableRegion[] = [];
  let runStart: number | null = null;
  let runColumns: number[] = [];

  const flush = (endExclusive: number) => {
    if (runStart !== null && endExclusive - runStart >= MIN_ROWS) {
      regions.push({
        tableId: `table-${runStart}`,
        startLineIndex: runStart,
        endLineIndex: endExclusive - 1,
        columnBoundaries: runColumns,
      });
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const cols = columnStartsPerLine[i]!;
    if (runStart === null) {
      if (cols.length >= MIN_COLS) {
        runStart = i;
        runColumns = cols;
      }
      continue;
    }
    if (columnsAlign(runColumns, cols)) {
      continue;
    }
    flush(i);
    if (cols.length >= MIN_COLS) {
      runStart = i;
      runColumns = cols;
    } else {
      runStart = null;
      runColumns = [];
    }
  }
  flush(lines.length);

  return regions;
}

function columnStarts(line: Line): number[] {
  if (line.items.length === 0) return [];
  const starts = [line.items[0]!.bbox.x];
  for (let i = 1; i < line.items.length; i++) {
    const prevEnd = line.items[i - 1]!.bbox.x + line.items[i - 1]!.bbox.width;
    const gap = line.items[i]!.bbox.x - prevEnd;
    if (gap > GAP_THRESHOLD_PX) {
      starts.push(line.items[i]!.bbox.x);
    }
  }
  return starts;
}

function columnsAlign(a: number[], b: number[]): boolean {
  if (a.length !== b.length || a.length < MIN_COLS) return false;
  return a.every((x, i) => Math.abs(x - b[i]!) <= COLUMN_ALIGN_TOLERANCE_PX);
}
