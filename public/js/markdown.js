import { esc } from "./core.js";

function safeUrl(u) {
  return /^(https?:\/\/|\/|#)/i.test(u) ? u : null;
}

function inline(text) {
  let s = esc(text);
  const codes = [];
  s = s.replace(/`([^`]+)`/g, (_, c) => {
    codes.push(c);
    return "\u0000" + (codes.length - 1) + "\u0000";
  });
  s = s.replace(/[*][*]([^*]+)[*][*]/g, "<strong>$1</strong>");
  s = s.replace(/__([^_]+)__/g, "<strong>$1</strong>");
  s = s.replace(/(^|[^*])[*]([^*\n]+)[*]/g, "$1<em>$2</em>");
  s = s.replace(/~~([^~]+)~~/g, "<del>$1</del>");
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, t, u) => {
    const url = safeUrl(u);
    return url ? `<a href="${url}" target="_blank" rel="noopener noreferrer">${t}</a>` : t;
  });
  s = s.replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, (m, pre, u) => `${pre}<a href="${u}" target="_blank" rel="noopener noreferrer">${u}</a>`);
  s = s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[Number(i)]}</code>`);
  return s;
}

export function renderMarkdown(md) {
  const lines = String(md || "").replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  const toc = [];
  const usedIds = new Set();
  const slug = (t) => {
    let id = "h-" + (t.replace(/[^\u4e00-\u9fffa-zA-Z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "x");
    let n = 2;
    while (usedIds.has(id)) id = id + "-" + n++;
    usedIds.add(id);
    return id;
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }

    const f = line.match(/^\s*(```|~~~)\s*(\S*)/);
    if (f) {
      const close = f[1];
      const buf = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(close)) { buf.push(lines[i]); i++; }
      i++;
      out.push(`<pre><code${f[2] ? ` class="lang-${esc(f[2])}"` : ""}>${esc(buf.join("\n"))}</code></pre>`);
      continue;
    }

    const h = line.match(/^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (h) {
      const level = h[1].length;
      const text = h[2].replace(/[*_`]/g, "").trim();
      const id = slug(text);
      toc.push({ id, text, level });
      out.push(`<h${level} id="${id}">${inline(h[2])}<a class="anchor" data-action="doc:anchor" data-id="${id}" aria-hidden="true">#</a></h${level}>`);
      i++;
      continue;
    }

    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push("<hr>"); i++; continue; }

    if (/^\s*\|/.test(line) && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|?\s*$/.test(lines[i + 1]) && lines[i + 1].includes("-")) {
      const cells = (l) => l.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
      const header = cells(line);
      i += 2;
      const rows = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) { rows.push(cells(lines[i])); i++; }
      out.push(
        "<table><thead><tr>" + header.map((c) => `<th>${inline(c)}</th>`).join("") + "</tr></thead><tbody>"
        + rows.map((r) => "<tr>" + header.map((_, k) => `<td>${inline(r[k] || "")}</td>`).join("") + "</tr>").join("")
        + "</tbody></table>"
      );
      continue;
    }

    if (/^\s{0,3}>/.test(line)) {
      const buf = [];
      while (i < lines.length && /^\s{0,3}>/.test(lines[i])) { buf.push(lines[i].replace(/^\s{0,3}>\s?/, "")); i++; }
      out.push("<blockquote>" + renderMarkdown(buf.join("\n")).html + "</blockquote>");
      continue;
    }

    const li = line.match(/^(\s*)([-*+•]|\d+[.、)])\s+(.*)$/);
    if (li) {
      const ordered = /\d/.test(li[2]);
      const baseIndent = li[1].length;
      const items = [];
      while (i < lines.length) {
        const m = lines[i].match(/^(\s*)([-*+•]|\d+[.、)])\s+(.*)$/);
        if (!m || m[1].length < baseIndent) break;
        if (m[1].length > baseIndent + 1 && items.length) {
          items[items.length - 1] += " " + m[3];
          i++;
          continue;
        }
        const item = [m[3]];
        i++;
        while (i < lines.length && lines[i].trim()
          && !/^(\s*)([-*+•]|\d+[.、)])\s+/.test(lines[i])
          && !/^\s{0,3}#{1,6}\s/.test(lines[i])) {
          item.push(lines[i].trim());
          i++;
        }
        items.push(item.join(" "));
      }
      const tag = ordered ? "ol" : "ul";
      out.push(`<${tag}>` + items.map((t) => `<li>${inline(t)}</li>`).join("") + `</${tag}>`);
      continue;
    }

    const buf = [];
    while (i < lines.length && lines[i].trim()
      && !/^\s{0,3}(#{1,6}\s|>|```|~~~)/.test(lines[i])
      && !/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(lines[i])
      && !/^\s*\|/.test(lines[i])
      && !/^\s*([-*+•]|\d+[.、)])\s+/.test(lines[i])) {
      buf.push(lines[i].trim());
      i++;
    }
    if (buf.length) out.push(`<p>${inline(buf.join(" "))}</p>`);
  }
  return { html: out.join("\n"), toc };
}

export function inlineMd(text) {
  return inline(text);
}
