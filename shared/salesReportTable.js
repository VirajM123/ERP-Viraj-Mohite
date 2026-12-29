// Search, sort, page and total report rows. Totals are added as whole paise (or
// ten-thousandths of a unit), never as fractions, so no paisa can drift.
const SCALE = { money: 100, qty: 10000, int: 1 };

export const toUnits = (type, value) => {
  const number = Number(value);
  if (!Number.isFinite(number) || !number) return 0;
  const units = Math.round((Math.abs(number) + Number.EPSILON) * SCALE[type]);
  return number < 0 ? -units : units;
};
export const fromUnits = (type, units) => (units || 0) / SCALE[type];
export const isTotalled = (column) => Boolean(SCALE[column.type]) && column.total !== false;

export const totalRows = (rows, columns) => {
  const counted = columns.filter(isTotalled);
  const units = counted.map(() => 0);
  for (const row of rows) counted.forEach((column, index) => { units[index] += toUnits(column.type, row[column.key]); });
  return Object.fromEntries(counted.map((column, index) => [column.key, fromUnits(column.type, units[index])]));
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
// A date or month can be found the way the screen writes it, as well as the way it is saved.
const searchable = (column, value) => {
  if (typeof value === "number") return `${value} ${value.toFixed(2)}`;
  const text = String(value ?? "");
  if (column.type === "date" && text) return `${text} ${text.slice(0, 10).split("-").reverse().join("/")} ${text.slice(0, 10).split("-").reverse().join("-")}`;
  if (column.type === "month" && text) return `${text} ${MONTHS[Number(text.slice(5)) - 1]} ${text.slice(0, 4)}`;
  return text;
};
// One shared collator: creating one per comparison takes seconds on 50,000 lines.
const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
export const compareText = (left, right) => collator.compare(String(left ?? ""), String(right ?? ""));
const compare = (left, right) => (typeof left === "number" && typeof right === "number"
  ? left - right
  : compareText(left, right));

/**
 * groupKey: rows carrying this field are kept together, in the order in which the
 * groups first appear. Each group on the page brings the total of the whole group.
 * A closed group takes one place on the page instead of one per row, so a page never
 * holds more than pageSize lines however many groups are open or closed.
 * collapseAll: groups start closed. toggled: the groups that are the other way round.
 * focusGroup: open the page on which this group starts.
 */
export const viewTable = ({ rows, columns, search = "", sortKey = "", sortDirection = 1, page = 1, pageSize = 50, groupKey = "", collapseAll = false, toggled = [], focusGroup = "" }) => {
  let shown = rows;
  const text = String(search).trim().toLowerCase();
  if (text) {
    const plain = /^-?[\d,.]+$/.test(text) ? text.replaceAll(",", "") : text;
    shown = rows.filter((row) => columns.some((column) => {
      const value = searchable(column, row[column.key]).toLowerCase();
      return value.includes(text) || value.includes(plain);
    }));
  }
  const direction = (a, b) => compare(a[sortKey], b[sortKey]) * sortDirection;
  const sorted = sortKey && columns.some((column) => column.key === sortKey);
  const sections = [];
  if (groupKey) {
    const members = new Map(); const changed = new Set(toggled);
    for (const row of shown) { const list = members.get(row[groupKey]); if (list) list.push(row); else members.set(row[groupKey], [row]); }
    let at = 0;
    for (const [key, list] of members) {
      if (sorted) list.sort(direction);
      const collapsed = collapseAll !== changed.has(key);
      sections.push({ key, list, collapsed, from: at, to: at += collapsed ? 1 : list.length });
    }
  } else if (sorted) shown = [...shown].sort(direction); // Stable: equal rows keep the report's own order.
  const places = groupKey ? sections.at(-1)?.to || 0 : shown.length;
  const size = pageSize > 0 ? pageSize : Math.max(1, places);
  const pages = Math.max(1, Math.ceil(places / size));
  const focus = focusGroup && sections.find((section) => section.key === focusGroup);
  const current = Math.min(Math.max(1, focus ? Math.floor(focus.from / size) + 1 : page), pages);
  const start = (current - 1) * size; const end = start + size;
  const result = { count: shown.length, unfilteredCount: rows.length, page: current, pages, pageSize: size, start, totals: totalRows(shown, columns) };
  if (!groupKey) return { ...result, rows: shown.slice(start, end), groups: [], groupCount: 0, groupStart: 0, closedCount: 0 };
  const visible = sections.filter((section) => section.from < end && section.to > start);
  return {
    ...result, rows: visible.flatMap((section) => (section.collapsed ? [] : section.list.slice(Math.max(0, start - section.from), end - section.from))),
    groups: visible.map(({ key, list, collapsed, from, to }) => ({ key, label: list[0].groupLabel || key, count: list.length, totals: totalRows(list, columns), collapsed, startsHere: from >= start, endsHere: to <= end })),
    groupCount: sections.length, groupStart: visible.length ? sections.indexOf(visible[0]) : 0, closedCount: sections.filter((section) => section.collapsed).length,
  };
};
