/** Renders the docs/legal Markdown (headings, paragraphs, lists, tables, the draft warning) as HTML. */
import { Fragment, type ReactNode } from "react";

function inline(text: string): ReactNode {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g).filter(Boolean).map((p, i) =>
    p.startsWith("**") ? <strong key={i}>{p.slice(2, -2)}</strong>
      : p.startsWith("`") ? <code key={i}>{p.slice(1, -1)}</code>
        : p.startsWith("*") && p.length > 2 ? <em key={i}>{p.slice(1, -1)}</em>
          : <Fragment key={i}>{p}</Fragment>);
}

const cells = (line: string) => line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());

export function LegalMarkdown({ body }: { body: string }) {
  const lines = body.split("\n");
  const out: ReactNode[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    if (line.startsWith("# ")) { out.push(<h1 key={i}>{line.slice(2)}</h1>); continue; }
    if (line.startsWith("## ")) { out.push(<h2 key={i}>{line.slice(3)}</h2>); continue; }
    if (line.startsWith("> ")) { out.push(<p key={i} className="legal-draft">{inline(line.slice(2))}</p>); continue; }
    if (line.trim().startsWith("|")) {
      const head = cells(line);
      let j = i + 1;
      if (lines[j]?.includes("---")) j++;
      const rows: string[][] = [];
      while (lines[j]?.trim().startsWith("|")) rows.push(cells(lines[j++]));
      i = j - 1;
      out.push(
        <table key={i}>
          <thead><tr>{head.map((h, k) => <th key={k}>{inline(h)}</th>)}</tr></thead>
          <tbody>{rows.map((r, n) => <tr key={n}>{r.map((c, k) => <td key={k}>{inline(c)}</td>)}</tr>)}</tbody>
        </table>,
      );
      continue;
    }
    // Lists: consecutive "- " or "1. " lines, with two-space indents for nesting.
    if (/^\s*(-|\d+\.)\s/.test(line)) {
      const items: { depth: number; ordered: boolean; text: string }[] = [];
      let j = i;
      while (j < lines.length && /^\s*(-|\d+\.)\s/.test(lines[j])) {
        const m = lines[j].match(/^(\s*)(-|\d+\.)\s+(.*)$/)!;
        items.push({ depth: Math.floor(m[1].length / 2), ordered: m[2] !== "-", text: m[3] });
        j++;
      }
      i = j - 1;
      const top = items[0].ordered ? "ol" : "ul";
      const List = top;
      out.push(
        <List key={i}>
          {items.map((it, n) => (
            <li key={n} style={it.depth ? { marginLeft: `${it.depth * 1.5}rem`, listStyle: "circle" } : undefined}>{inline(it.text)}</li>
          ))}
        </List>,
      );
      continue;
    }
    out.push(<p key={i}>{inline(line)}</p>);
  }
  return <article className="legal">{out}</article>;
}
