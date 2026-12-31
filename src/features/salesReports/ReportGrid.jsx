import React, { useEffect, useMemo, useRef } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { isTotalled } from "../../../shared/salesReportTable.js";
import { isRight, isStrong, showCell, showNumber } from "./format.js";

const WIDTH = { money: 104, rate: 92, qty: 88, int: 78, percent: 88, serial: 56, date: 88, month: 96, right: 80, text: 96 };
const BRIEF = [["baseQty", "Qty", "qty"], ["baseFree", "Free", "qty"], ["taxable", "Taxable", "money"], ["net", "Net (incl. GST)", "money"]];
// Wide enough for the heading and for the total, which is the longest figure.
// A statement has no footer: its own figures decide, and its names are short enough for a narrower column.
const statementWidth = (column, rows) => Math.max(rows.reduce((longest, row) => Math.max(longest, row[column.key] === null || row[column.key] === undefined ? 0 : showCell(column, row[column.key]).length), 0) * 8 + 22, column.side && column.wide ? 210 : 0);
const widthOf = (column, custom, total) => custom[column.key] || Math.max(isTotalled(column) ? showCell(column, total).length * 7.4 + 20 : 0, column.wide ? 270 : column.medium ? 150 : WIDTH[column.type] || 96, Math.round(column.label.length * 7.4) + 26);

export default function ReportGrid({ data, columns, view, onSort, widths, onWidths, searching, onToggle, focusGroup }) {
  const grid = useRef(null);
  const drag = useRef(null);
  const sizes = columns.map((column) => {
    if (!data.statement || widths[column.key]) return Math.ceil(widthOf(column, widths, data.totals[column.key]));
    if (column.type === "money") return Math.ceil(Math.max(88, statementWidth(column, data.rows), Math.round(column.label.length * 7.4) + 26));
    return Math.ceil(column.side && column.wide ? Math.min(300, statementWidth(column, data.rows)) : widthOf(column, widths));
  });
  const full = sizes.reduce((sum, width) => sum + width, 0);
  // Everything up to the identifying column stays in view while scrolling sideways.
  const pinned = columns.findIndex((column) => column.pin);
  const place = (index) => (index <= pinned ? { left: sizes.slice(0, index).reduce((sum, width) => sum + width, 0) } : undefined);
  const pinClass = (index) => (index <= pinned ? ` is-pinned${index === pinned ? " is-last-pinned" : ""}` : "");
  const sections = useMemo(() => {
    if (!data.groupKey) return [{ rows: data.rows }];
    const groups = new Map(data.groups.map((group) => [group.key, { group, rows: [] }]));
    data.rows.forEach((row) => groups.get(row[data.groupKey]).rows.push(row));
    return [...groups.values()];
  }, [data]);

  const resize = (event, column, width) => {
    event.preventDefault(); event.stopPropagation(); event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { key: column.key, from: event.clientX, width };
  };
  const move = (event) => { if (drag.current) onWidths({ ...widths, [drag.current.key]: Math.max(48, Math.round(drag.current.width + event.clientX - drag.current.from)) }); };
  // Opening or closing a group can lead to another page: bring the group into sight there.
  useEffect(() => {
    const at = data.groups?.findIndex((group) => group.key === focusGroup); const line = at >= 0 && grid.current.querySelectorAll(".sr-group")[at];
    if (line) grid.current.scrollTop = Math.max(0, line.offsetTop - 60);
  }, []);
  // The heading of a closed group runs over the columns before the first figure; the subtotals follow on the same line.
  const firstFigure = columns.findIndex(isTotalled); const span = pinned >= 0 ? pinned + 1 : Math.min(3, firstFigure < 0 ? columns.length : firstFigure);
  // The columns of words are empty on that line; they show the main subtotals without scrolling sideways.
  const blank = Math.max(0, firstFigure - span);
  const main = (group) => BRIEF.filter(([key]) => group.totals[key] !== undefined).map(([key, label, type]) => <span key={key}>{label} <b>{showCell({ type }, group.totals[key])}</b></span>);
  const heading = (group) => (
    <button type="button" aria-expanded={!group.collapsed} title={group.label} onClick={() => onToggle(group.key)}>
      {group.collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}<span>{group.label}</span>
      <small>{showNumber(group.count)} {group.count === 1 ? "row" : "rows"}{group.startsHere ? "" : " · continued from the previous page"}{group.endsHere ? "" : " · continues on the next page"}</small>
    </button>
  );
  const labelAt = Math.max(pinned, 1);
  const totals = (values, label, className) => (
    <tr className={className}>
      {columns.map((column, index) => (
        <td key={column.key} style={place(index)} className={`${isRight(column) ? "is-right" : ""}${pinClass(index)}`}>
          {index === labelAt ? <span title={label}>{label}</span> : isTotalled(column) ? showCell(column, values[column.key]) : ""}
        </td>
      ))}
    </tr>
  );

  return (
    <div className="sr-grid" ref={grid} tabIndex={0} role="region" aria-label="Report rows">
      <table style={{ minWidth: full }}>
        <colgroup>{columns.map((column, index) => <col key={column.key} style={{ width: sizes[index] }} />)}</colgroup>
        <thead>
          <tr>
            {columns.map((column, index) => {
              const sorted = view.sortKey === column.key;
              return (
                <th key={column.key} style={place(index)} className={`${isRight(column) ? "is-right" : ""}${pinClass(index)}`} aria-sort={sorted ? (view.sortDirection > 0 ? "ascending" : "descending") : "none"}>
                  <button type="button" title={data.statement ? column.label : `Sort by ${column.label}`} disabled={data.statement} onClick={() => onSort(column.key)}>{column.label}{sorted && <i>{view.sortDirection > 0 ? "▲" : "▼"}</i>}</button>
                  <span className="sr-resize" onPointerDown={(event) => resize(event, column, sizes[index])} onPointerMove={move} onPointerUp={() => { drag.current = null; }} />
                </th>
              );
            })}
          </tr>
        </thead>
        {sections.map(({ group, rows }) => {
          const inline = group?.collapsed && span > 0;
          return (
            <tbody key={group?.key ?? "rows"}>
              {inline && (
                <tr className="sr-group is-closed">
                  <td colSpan={span} className="is-pinned is-last-pinned" style={{ left: 0 }}>{heading(group)}</td>
                  {blank > 0 && <td colSpan={blank} className="sr-brief">{main(group)}</td>}
                  {columns.slice(span + blank).map((column) => <td key={column.key} className={isRight(column) ? "is-right" : ""}>{isTotalled(column) ? showCell(column, group.totals[column.key]) : ""}</td>)}
                </tr>
              )}
              {group && !inline && <tr className="sr-group"><td colSpan={columns.length}>{heading(group)}</td></tr>}
              {rows.map((row) => (
                <tr key={row.sr ?? row.SrNo} className={`sr-row${data.statement && row.kind ? ` is-${row.kind}` : ""}`}>
                  {columns.map((column, index) => {
                    const text = showCell(column, row[column.key]);
                    return <td key={column.key} style={place(index)} title={text} className={`${isRight(column) ? "is-right" : ""}${typeof row[column.key] === "number" && row[column.key] < 0 ? " is-negative" : ""}${data.statement && isStrong(row, column) ? " is-strong" : ""}${pinClass(index)}`}>{text}</td>;
                  })}
                </tr>
              ))}
              {group && !inline && group.endsHere && totals(group.totals, `Subtotal: ${group.label}`, "sr-subtotal")}
            </tbody>
          );
        })}
        {!data.statement && <tfoot>{totals(data.totals, searching ? `TOTAL of ${showNumber(data.count)} found` : "TOTAL", "sr-total")}</tfoot>}
      </table>
    </div>
  );
}
