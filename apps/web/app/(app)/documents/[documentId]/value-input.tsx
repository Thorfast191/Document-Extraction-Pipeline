"use client";

import { useEffect, useId, useState } from "react";
import type { ValueDetail } from "../../../../lib/documents";

/** Below this, a person should look at the value even when every check passed. */
const SURE = 0.9;

function warning(value: ValueDetail, checkFailed: boolean): string | null {
  if (value.corrected) return null;
  if (value.value === null) return value.neverWrong ? "Missing" : null;
  if (!value.grounded) return "Not found word for word";
  if (checkFailed || (value.confidence !== null && value.confidence < SURE)) return "Please check";
  return null;
}

export function ValueInput({
  value,
  editable,
  checkFailed,
  compact = false,
  rowNumber,
  onSelect,
  onSave,
}: {
  value: ValueDetail;
  editable: boolean;
  checkFailed: boolean;
  compact?: boolean;
  rowNumber?: number;
  onSelect: (value: ValueDetail) => void;
  onSave: (value: ValueDetail, text: string) => Promise<boolean>;
}) {
  const id = useId();
  const stored = value.value ?? "";
  const [text, setText] = useState(stored);
  useEffect(() => setText(stored), [stored]);

  const note = value.corrected ? "Corrected" : warning(value, checkFailed);
  const uncertain = !value.corrected && note !== null;

  return (
    <div className={`value${uncertain ? " uncertain" : ""}${compact ? " compact" : ""}`}>
      {compact ? (
        <label htmlFor={id} className="visually-hidden">
          {value.label}, line {rowNumber}
        </label>
      ) : (
        <label htmlFor={id}>{value.label}</label>
      )}
      <input
        id={id}
        data-value-input
        value={text}
        readOnly={!editable}
        maxLength={2000}
        placeholder={editable ? "Not on this invoice" : ""}
        aria-describedby={note ? `${id}-note` : undefined}
        onFocus={() => onSelect(value)}
        onChange={(e) => setText(e.target.value)}
        onBlur={async () => {
          if (editable && text.trim() !== stored && !(await onSave(value, text))) setText(stored);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") setText(stored);
          if (e.key !== "Enter" || e.ctrlKey || e.metaKey) return;
          e.preventDefault();
          const inputs = [...document.querySelectorAll<HTMLInputElement>("[data-value-input]")];
          const next = inputs[inputs.indexOf(e.currentTarget) + (e.shiftKey ? -1 : 1)];
          if (next) next.focus();
          else e.currentTarget.blur();
        }}
      />
      {note && (
        <span id={`${id}-note`} className={compact ? "visually-hidden" : "note"}>
          {note}
        </span>
      )}
    </div>
  );
}
