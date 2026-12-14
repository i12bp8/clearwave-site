// SPDX-License-Identifier: Apache-2.0
const links = [...document.querySelectorAll(".toc a")];
const article = document.querySelector(".prose");
const search = document.querySelector("#search");
const chapters = document.querySelector("#chapters");
const next = document.querySelector("#next-chapter");
const matches = document.querySelector("#matches");
const groups = [...document.querySelectorAll(".group")];
let group, hit;
const pages = links.map(link => {
  const section = document.querySelector(link.hash);
  if (link.parentElement.previousElementSibling?.classList.contains("group")) {
    group = link.parentElement.previousElementSibling.textContent;
  }
  chapters.add(new Option(link.textContent, link.hash));
  return { link, section, group, text: section.textContent.toLowerCase() };
});
// Group optional walkthroughs while leaving installation and safety guidance visible.
for (const section of document.querySelectorAll("#doc-start, #doc-build")) {
  const headings = [...section.querySelectorAll(":scope > h3")];
  const keep = section.id === "doc-start" ? 2 : 1;
  for (const heading of headings.slice(keep)) {
    const details = document.createElement("details");
    const summary = document.createElement("summary");
    summary.textContent = heading.textContent;
    heading.replaceWith(details);
    details.append(summary);
    while (details.nextElementSibling && !details.nextElementSibling.matches("h3")) {
      details.append(details.nextElementSibling);
    }
  }
}
document.documentElement.classList.add("enhanced");
chapters.hidden = false;
function show() {
  const i = Math.max(0, pages.findIndex(page => page.link.hash === location.hash));
  for (const [index, { link, section }] of pages.entries()) {
    section.hidden = i !== index;
    if (i === index) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  const current = pages[i];
  chapters.value = current.link.hash;
  document.querySelector("#guide-group").textContent = current.group;
  document.title = current.link.textContent + " · ClearWave Documentation";
  next.hidden = i === pages.length - 1;
  if (!next.hidden) {
    next.href = pages[i + 1].link.hash;
    next.textContent = "Next  /  " + pages[i + 1].link.textContent + "  →";
  }
  article.querySelector("[data-hit]")?.removeAttribute("data-hit");
  if (hit && current.section.contains(hit)) {
    const parent = hit.closest("details");
    if (parent) parent.open = true;
    hit.setAttribute("data-hit", "");
    hit.scrollIntoView({block:"start",behavior:"instant"});
  } else window.scrollTo({ top: 0, behavior: "instant" });
  hit = null;
}
function filter() {
  const query = search.value.toLowerCase().trim();
  let total = 0;
  for (const page of pages) {
    const {link, section} = page;
    link.querySelector("small")?.remove();
    page.hit = query && [...section.querySelectorAll("h2,h3,h4,summary,p,li,tr,pre")]
      .find(node => node.textContent.toLowerCase().includes(query));
    const found = !query || Boolean(page.hit);
    if (page.hit) {
      const excerpt = document.createElement("small");
      const content = page.hit.textContent.trim();
      const start = Math.max(0, content.toLowerCase().indexOf(query) - 25);
      excerpt.textContent = (start ? "…" : "") + content.slice(start,start+86) + (content.length > start+86 ? "…" : "");
      link.append(excerpt);
    }
    link.parentElement.hidden = !found;
    total += Number(found);
  }
  for (const g of groups) g.hidden = Boolean(query);
  matches.hidden = !query;
  matches.textContent = total ? total + (total === 1 ? " chapter" : " chapters") : "No chapters found";
  document.querySelector(".toc").classList.toggle("searching", Boolean(query));
}
function clearSearch() {
  search.value = "";
  filter();
}
search.addEventListener("input", filter);
search.addEventListener("keydown", event => {
  if (event.key === "Escape") clearSearch();
  if (event.key === "Enter") document.querySelector(".toc li:not([hidden]) a")?.click();
});
chapters.addEventListener("change", () => { location.hash = chapters.value; });
for (const link of links) link.addEventListener("click", () => {
  hit = pages.find(page => page.link === link).hit;
  clearSearch();
  if (link.hash === location.hash) show();
});
window.addEventListener("hashchange", () => {
  clearSearch();
  show();
  article.focus({preventScroll: true});
});
show();
