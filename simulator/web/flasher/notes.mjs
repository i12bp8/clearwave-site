// SPDX-License-Identifier: Apache-2.0
// Release notes from GitHub, shown as plain text: headings, list items and
// paragraphs only. Nothing in the notes is ever parsed as HTML.

const inline = line => line
  .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")   // [text](link) → text
  .replace(/[*_`]/g, "")
  .trim();

export function renderNotes(text) {
  const nodes = [];
  let list = null;
  for (const raw of String(text ?? "").split(/\r?\n/)) {
    const line = raw.replace(/^>\s?/, "").trim();
    if (!line || /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]$/.test(line) || /^\|?\s*-{3,}/.test(line)) {
      list = null;
      continue;
    }
    const heading = line.match(/^#{1,6}\s+(.*)$/);
    const item = line.match(/^[-*]\s+(.*)$/);
    if (heading) {
      list = null;
      const h = document.createElement("h4");
      h.textContent = inline(heading[1]);
      nodes.push(h);
    } else if (item) {
      if (!list) { list = document.createElement("ul"); nodes.push(list); }
      const li = document.createElement("li");
      li.textContent = inline(item[1]);
      list.append(li);
    } else if (!line.startsWith("|")) {
      list = null;
      const p = document.createElement("p");
      p.textContent = inline(line);
      nodes.push(p);
    }
  }
  return nodes;
}

export function releaseDate(iso) {
  const date = new Date(iso);
  return isNaN(date) ? "" : date.toLocaleDateString("en", { year: "numeric", month: "short", day: "numeric" });
}
