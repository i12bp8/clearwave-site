#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Render the repository documents as one static documentation page.

The site must not keep a second copy of the documentation. This renderer reads
the tracked Markdown files and emits a single page with an in-page contents
list, so the site and the repository cannot drift apart. It supports the small
Markdown subset the project actually uses and escapes every byte of input.
"""

import argparse
import html
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

# (slug, title, source)
DOCUMENTS = (
    ("start", "Getting started", "docs/quick-start.md"),
    ("lab", "Check and install", "docs/lab.md"),
    ("chirp", "Program with CHIRP", "docs/chirp.md"),
    ("front-panel", "Keys and shortcuts", "docs/front-panel.md"),
    ("scan", "Find a signal", "docs/scanning.md"),
    ("apps", "Add FM Radio", "docs/install-apps.md"),
    ("build", "Build an app", "docs/apps.md"),
    ("transmit", "Transmitting safely", "docs/transmit.md"),
    ("credits", "Credits and sources", "docs/credits.md"),
)

INLINE_CODE = re.compile(r"`([^`]+)`")
LINK = re.compile(r"\[([^\]]+)\]\(([^)\s]+)\)")
BOLD = re.compile(r"\*\*([^*]+)\*\*")
HEADING = re.compile(r"^(#{1,6})\s+(.*)$")
ORDERED = re.compile(r"^(\d+)\.\s+(.*)$")
BULLET = re.compile(r"^[-*]\s+(.*)$")
TABLE_RULE = re.compile(r"^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$")


def inline(text, anchors):
    """Escape and decorate inline Markdown. Code spans are protected first."""
    parts, placeholders = [], []

    def stash(match):
        placeholders.append(f"<code>{html.escape(match.group(1))}</code>")
        return f"\x00{len(placeholders) - 1}\x00"

    text = INLINE_CODE.sub(stash, text)
    out = html.escape(text, quote=False)

    def link(match):
        label, target = match.group(1), match.group(2)
        label = html.escape(label)
        if target in ("index.html#top", "flasher.html"):
            return f'<a href="{target}">{label}</a>'
        target_path = target.partition("#")[0]
        if target_path.endswith(".md") and not target.startswith("https://"):
            slug = Path(target_path).stem
            anchor = anchors.get(slug)
            if anchor:
                return f'<a href="#doc-{anchor}">{label}</a>'
            return f"<span>{label}</span>"
        if target.startswith("https://i12bp8.github.io/clearwave-site/"):
            target = "/" + target.removeprefix("https://i12bp8.github.io/clearwave-site/")
            return f'<a href="{html.escape(target, quote=True)}">{label}</a>'
        if target.startswith(("http://", "https://")):
            href = html.escape(target, quote=True)
            return f'<a href="{href}" rel="noreferrer">{label}</a>'
        return label

    out = LINK.sub(link, out)
    out = BOLD.sub(lambda m: f"<strong>{m.group(1)}</strong>", out)
    for index, code in enumerate(placeholders):
        out = out.replace(f"\x00{index}\x00", code)
    return out


def slugify(text):
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")


def split_row(line):
    cells = line.strip().strip("|").split("|")
    return [cell.strip() for cell in cells]


def render_blocks(lines, anchors, heading_offset=0):
    """Render the supported block subset. Indentation-insensitive on purpose."""
    out, index = [], 0
    while index < len(lines):
        line = lines[index]
        stripped = line.strip()

        if not stripped:
            index += 1
            continue

        fence = stripped.startswith("```")
        if fence:
            code = []
            index += 1
            while index < len(lines) and not lines[index].strip().startswith("```"):
                code.append(lines[index])
                index += 1
            index += 1
            out.append(f"<pre><code>{html.escape(chr(10).join(code))}</code></pre>")
            continue

        heading = HEADING.match(stripped)
        if heading:
            level = min(6, len(heading.group(1)) + heading_offset)
            text = inline(heading.group(2), anchors)
            out.append(f"<h{level}>{text}</h{level}>")
            index += 1
            continue

        if stripped.startswith("|") and index + 1 < len(lines) and TABLE_RULE.match(lines[index + 1].strip()):
            header = split_row(stripped)
            index += 2
            rows = []
            while index < len(lines) and lines[index].strip().startswith("|"):
                rows.append(split_row(lines[index].strip()))
                index += 1
            head = "".join(f"<th>{inline(cell, anchors)}</th>" for cell in header)
            body = "".join(
                "<tr>" + "".join(f"<td>{inline(cell, anchors)}</td>" for cell in row) + "</tr>"
                for row in rows
            )
            out.append(f"<div class=\"table-wrap\"><table><thead><tr>{head}</tr></thead><tbody>{body}</tbody></table></div>")
            continue

        if stripped == "---":
            out.append("<hr>")
            index += 1
            continue

        if stripped.startswith(">"):
            quote = []
            while index < len(lines) and lines[index].strip().startswith(">"):
                quote.append(lines[index].strip().lstrip(">").strip())
                index += 1
            if quote and quote[0] in ("[!WARNING]", "[!CAUTION]"):
                quote[0] = "**" + quote[0][2:-1].title() + "** ·"
            out.append(f"<blockquote><p>{inline(' '.join(quote), anchors)}</p></blockquote>")
            continue

        bullet = BULLET.match(stripped)
        ordered = ORDERED.match(stripped)
        if bullet or ordered:
            tag = "ol" if ordered else "ul"
            pattern = ORDERED if ordered else BULLET
            items = []
            while index < len(lines):
                current = lines[index].strip()
                match = pattern.match(current)
                if not match:
                    if current and not current.startswith(("#", "|", "```")) and items:
                        items[-1] += " " + current
                        index += 1
                        continue
                    break
                items.append(match.groups()[-1])
                index += 1
            body = "".join(f"<li>{inline(item, anchors)}</li>" for item in items)
            out.append(f"<{tag}>{body}</{tag}>")
            continue

        paragraph = []
        while index < len(lines):
            current = lines[index].strip()
            if not current or HEADING.match(current) or current.startswith(("|", "```", ">", "---")):
                break
            if BULLET.match(current) or ORDERED.match(current):
                break
            paragraph.append(current)
            index += 1
        if paragraph:
            out.append(f"<p>{inline(' '.join(paragraph), anchors)}</p>")
        else:
            index += 1
    return "\n".join(out)


def build(output):
    anchors = {slugify(title): slug for slug, title, _ in DOCUMENTS}
    anchors.update({slug: slug for slug, _, _ in DOCUMENTS})
    for source in DOCUMENTS:
        anchors[Path(source[2]).stem] = source[0]

    sections, contents = [], []
    for slug, title, source in DOCUMENTS:
        path = ROOT / source
        if not path.exists():
            raise SystemExit(f"Missing document: {source}")
        lines = path.read_text(encoding="utf-8").splitlines()
        # The first heading becomes the section title, so drop it.
        if lines and HEADING.match(lines[0].strip()):
            lines = lines[1:]
        body = render_blocks(lines, anchors, heading_offset=1)
        sections.append(
            f'<section id="doc-{slug}" aria-labelledby="h-{slug}">\n'
            f'<h2 id="h-{slug}">{html.escape(title)}</h2>\n'

            f"{body}\n</section>"
        )
        group = {"start": "Get started", "front-panel": "On the radio", "apps": "Apps", "transmit": "Reference"}.get(slug)
        if group:
            contents.append(f'<li class="group">{group}</li>')
        contents.append(f'<li><a href="#doc-{slug}">{html.escape(title)}</a></li>')

    page = TEMPLATE.format(contents="\n".join(contents), body="\n".join(sections))
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(page, encoding="utf-8")
    print(f"Rendered {len(DOCUMENTS)} documents into {output}")


TEMPLATE = """<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex, nofollow">
  <meta name="description" content="Check UV-K5(8) V3 compatibility, prepare backups, connect to ClearWave Radio Lab and build a receiver app.">
  <title>ClearWave Documentation · Quansheng UV-K5(8) V3</title>
  <script type="module" src="guide.mjs"></script>
  <link rel="stylesheet" href="sim.css">
  <link rel="icon" type="image/svg+xml" href="favicon.svg">
</head>
<body>
  <a class="skip" href="#main">Skip to content</a>
  <header class="site-header">
    <a class="wordmark" href="index.html" aria-label="ClearWave home"><svg class="mark" viewBox="0 0 80 32" aria-hidden="true" focusable="false"><path d="M2.00 16.00 L2.63 15.99 L3.27 15.97 L3.90 15.91 L4.53 15.82 L5.17 15.69 L5.80 15.53 L6.43 15.32 L7.07 15.08 L7.70 14.81 L8.33 14.52 L8.97 14.20 L9.60 13.88 L10.23 13.55 L10.87 13.23 L11.50 12.92 L12.13 12.65 L12.77 12.41 L13.40 12.22 L14.03 12.09 L14.67 12.02 L15.30 12.03 L15.93 12.12 L16.57 12.29 L17.20 12.56 L17.83 12.91 L18.47 13.36 L19.10 13.90 L19.73 14.52 L20.37 15.22 L21.00 16.00 L21.63 16.84 L22.27 17.73 L22.90 18.66 L23.53 19.62 L24.17 20.59 L24.80 21.56 L25.43 22.51 L26.07 23.42 L26.70 24.28 L27.33 25.07 L27.97 25.78 L28.60 26.40 L29.23 26.90 L29.87 27.29 L30.50 27.54 L31.13 27.66 L31.77 27.64 L32.40 27.47 L33.03 27.15 L33.67 26.69 L34.30 26.08 L34.93 25.35 L35.57 24.48 L36.20 23.50 L36.83 22.42 L37.47 21.24 L38.10 20.00 L38.73 18.70 L39.37 17.36 L40.00 16.00 L40.63 14.64 L41.27 13.30 L41.90 12.00 L42.53 10.76 L43.17 9.58 L43.80 8.50 L44.43 7.52 L45.07 6.65 L45.70 5.92 L46.33 5.31 L46.97 4.85 L47.60 4.53 L48.23 4.36 L48.87 4.34 L49.50 4.46 L50.13 4.71 L50.77 5.10 L51.40 5.60 L52.03 6.22 L52.67 6.93 L53.30 7.72 L53.93 8.58 L54.57 9.49 L55.20 10.44 L55.83 11.41 L56.47 12.38 L57.10 13.34 L57.73 14.27 L58.37 15.16 L59.00 16.00 L59.63 16.78 L60.27 17.48 L60.90 18.10 L61.53 18.64 L62.17 19.09 L62.80 19.44 L63.43 19.71 L64.07 19.88 L64.70 19.97 L65.33 19.98 L65.97 19.91 L66.60 19.78 L67.23 19.59 L67.87 19.35 L68.50 19.08 L69.13 18.77 L69.77 18.45 L70.40 18.12 L71.03 17.80 L71.67 17.48 L72.30 17.19 L72.93 16.92 L73.57 16.68 L74.20 16.47 L74.83 16.31 L75.47 16.18 L76.10 16.09 L76.73 16.03 L77.37 16.01 L78.00 16.00"/></svg>ClearWave</a>
    <nav aria-label="Sections">
      <a href="index.html#top">Simulator</a>
      <a href="docs.html" aria-current="page">Guide</a>
      <a href="/lab">Lab</a>
    </nav>
  </header>

  <main id="main" class="docs-layout">
    <aside class="toc" aria-labelledby="toc-title">
      <h2 id="toc-title">ClearWave guide</h2>
      <input type="search" aria-label="Search guide" placeholder="Search the guide" id="search">
      <select aria-label="Go to chapter" id="chapters" hidden></select>
      <p id="matches" role="status" hidden></p>
      <ol>
{contents}
      </ol>

    </aside>
    <article class="prose" tabindex="-1">
      <p class="eyebrow" id="guide-group">Radio guide</p>
{body}
      <a id="next-chapter" hidden></a>
    </article>
  </main>

  <footer>
    <p>ClearWave · Apache-2.0 · Independent of Quansheng</p>
    <p><a href="index.html">Back to the simulator</a></p>
  </footer>
</body>
</html>
"""


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="Destination HTML file")
    args = parser.parse_args()
    build(args.output.resolve())


if __name__ == "__main__":
    main()
