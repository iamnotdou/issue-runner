/** A terminal line with a style hint — the detail pane colours by `kind`. */
export type DocLine = { text: string; kind: "heading" | "text" | "code" | "quote" | "meta" | "blank" };

const inline = (s: string): string =>
  s
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "[image: $1]")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/<\/?(details|summary|sub|sup|br|p|b|i|em|strong|kbd)[^>]*>/gi, "")
    .replace(/&nbsp;/g, " ");

/** Word-wraps to `width`, hard-breaking words longer than a line. */
export const wrap = (text: string, width: number): string[] => {
  if (width <= 0) return [text];
  const out: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    let w = word;
    while (w.length > width) {
      if (line) {
        out.push(line);
        line = "";
      }
      out.push(w.slice(0, width));
      w = w.slice(width);
    }
    if (!line) line = w;
    else if (line.length + 1 + w.length <= width) line += ` ${w}`;
    else {
      out.push(line);
      line = w;
    }
  }
  if (line) out.push(line);
  return out.length > 0 ? out : [""];
};

/** Simplified markdown → wrapped, styled lines (enough to read an issue in a pane). */
export const markdownLines = (md: string, width: number): DocLine[] => {
  const out: DocLine[] = [];
  let inCode = false;
  const text = md.replace(/<!--[\s\S]*?-->/g, "").replace(/\r/g, "");
  for (const raw of text.split("\n")) {
    if (/^\s*```/.test(raw)) {
      inCode = !inCode;
      continue;
    }
    if (inCode) {
      const t = raw.replace(/\t/g, "  ");
      for (let i = 0; i < Math.max(1, t.length); i += width) out.push({ text: t.slice(i, i + width), kind: "code" });
      continue;
    }
    const line = raw.trimEnd();
    if (!line.trim()) {
      if (out.length > 0 && out[out.length - 1]?.kind !== "blank") out.push({ text: "", kind: "blank" });
      continue;
    }
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    if (heading) {
      if (out.length > 0 && out[out.length - 1]?.kind !== "blank") out.push({ text: "", kind: "blank" });
      for (const l of wrap(inline(heading[1] ?? ""), width)) out.push({ text: l, kind: "heading" });
      continue;
    }
    const quote = /^>\s?(.*)$/.exec(line);
    if (quote) {
      for (const l of wrap(inline(quote[1] ?? ""), width - 2)) out.push({ text: `│ ${l}`, kind: "quote" });
      continue;
    }
    const bullet = /^(\s*)([-*+]|\d+[.)])\s+(?:\[([ xX])\]\s+)?(.*)$/.exec(line);
    if (bullet) {
      const indent = " ".repeat(Math.min(6, (bullet[1] ?? "").length));
      const box = bullet[3] === undefined ? "" : bullet[3].trim() ? "☑ " : "☐ ";
      const mark = /\d/.test(bullet[2] ?? "") ? `${bullet[2]} ` : "• ";
      const lead = `${indent}${mark}${box}`;
      for (const [i, l] of wrap(inline(bullet[4] ?? ""), width - lead.length).entries()) {
        out.push({ text: (i === 0 ? lead : " ".repeat(lead.length)) + l, kind: "text" });
      }
      continue;
    }
    if (/^\s*\|/.test(line)) {
      if (/^\s*\|[\s:|-]+\|\s*$/.test(line)) continue;
      out.push({ text: line.trim().slice(0, width), kind: "code" });
      continue;
    }
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      out.push({ text: "─".repeat(Math.min(width, 24)), kind: "meta" });
      continue;
    }
    for (const l of wrap(inline(line), width)) out.push({ text: l, kind: "text" });
  }
  while (out[out.length - 1]?.kind === "blank") out.pop();
  return out;
};
