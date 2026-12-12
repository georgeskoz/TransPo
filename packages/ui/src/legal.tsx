/**
 * Legal documents in the apps: a small renderer for the Markdown in docs/legal (headings, paragraphs,
 * lists, tables, the draft warning) and the list of links shown in the Account tab.
 * Import from '@transpo/ui/src/legal'.
 */
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { UI_STRINGS, legalDoc, legalText, requiredLegalDocs, type LegalDocId, type LegalRole } from '@transpo/client';
import { Banner, Button, Card, Label, Screen, colors, space } from './index';
import { LanguagePill, TopBar } from './auth-shell';

/** Inline **bold** and `code`. */
function Inline({ text, style }: { text: string; style?: object }) {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g).filter(Boolean);
  return (
    <Text style={[st.p, style]}>
      {parts.map((p, i) =>
        p.startsWith('**') ? <Text key={i} style={st.bold}>{p.slice(2, -2)}</Text>
          : p.startsWith('`') ? <Text key={i} style={st.code}>{p.slice(1, -1)}</Text>
            : p.startsWith('*') && p.length > 2 ? <Text key={i} style={st.italic}>{p.slice(1, -1)}</Text>
              : p)}
    </Text>
  );
}

const cells = (line: string) => line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());

/** Renders one of the docs/legal Markdown texts. */
export function LegalMarkdown({ body }: { body: string }) {
  const lines = body.split('\n');
  const out: React.ReactNode[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const key = `l${i}`;
    if (!line.trim()) continue;
    if (line.startsWith('# ')) { out.push(<Text key={key} style={st.h1} accessibilityRole="header">{line.slice(2)}</Text>); continue; }
    if (line.startsWith('## ')) { out.push(<Text key={key} style={st.h2} accessibilityRole="header">{line.slice(3)}</Text>); continue; }
    if (line.startsWith('> ')) {
      out.push(<View key={key} style={st.draft}><Inline text={line.slice(2)} /></View>);
      continue;
    }
    if (line.trim().startsWith('|')) {
      // Table: each body row becomes a block, first cell bold, the others labelled with their column.
      const head = cells(line);
      let j = i + 1;
      if (lines[j]?.includes('---')) j++;
      const rows: string[][] = [];
      while (lines[j]?.trim().startsWith('|')) rows.push(cells(lines[j++]));
      i = j - 1;
      out.push(
        <View key={key} style={{ gap: space(2), marginBottom: space(3) }}>
          {rows.map((r, n) => (
            <View key={n} style={st.row}>
              <Inline text={r[0]} style={st.bold} />
              {r.slice(1).map((c, k) => <Inline key={k} text={`**${head[k + 1]} :** ${c}`} style={{ marginBottom: 2 }} />)}
            </View>
          ))}
        </View>,
      );
      continue;
    }
    const bullet = line.match(/^(\s*)(-|\d+\.)\s+(.*)$/);
    if (bullet) {
      const depth = Math.floor(bullet[1].length / 2);
      out.push(
        <View key={key} style={[st.li, { marginLeft: depth * space(4) }]}>
          <Text style={st.p}>{bullet[2] === '-' ? '•' : bullet[2]}</Text>
          <View style={{ flex: 1 }}><Inline text={bullet[3]} /></View>
        </View>,
      );
      continue;
    }
    out.push(<Inline key={key} text={line} style={{ marginBottom: space(2) }} />);
  }
  return <View>{out}</View>;
}

/** A document in the reader's language. */
export function LegalDocumentView({ id, locale }: { id: LegalDocId; locale: 'fr' | 'en' }) {
  return <LegalMarkdown body={legalText(id, locale)} />;
}

/** Account tab: links to the documents that apply to this person. */
export function LegalLinks({ role, market, locale, onOpen }: {
  role: LegalRole; market?: string | null; locale: 'fr' | 'en'; onOpen: (id: LegalDocId) => void;
}) {
  return (
    <Card>
      <Label>{locale === 'fr' ? 'Documents juridiques' : 'Legal documents'}</Label>
      {requiredLegalDocs(role, market).map((d) => (
        <Pressable key={d.id} onPress={() => onOpen(d.id)} accessibilityRole="link" style={st.link}>
          <Text style={st.linkText}>{d.title[locale]}</Text>
          <Text style={st.muted}>{locale === 'fr' ? `Version du ${d.version}` : `Version ${d.version}`}</Text>
        </Pressable>
      ))}
      <Text style={[st.muted, { marginTop: space(3) }]}>{UI_STRINGS[locale].builtBy}</Text>
    </Card>
  );
}

const st = StyleSheet.create({
  h1: { fontSize: 24, fontWeight: '800', color: colors.ink, marginBottom: space(2) },
  h2: { fontSize: 18, fontWeight: '700', color: colors.ink, marginTop: space(4), marginBottom: space(2) },
  p: { fontSize: 15, lineHeight: 22, color: colors.ink },
  bold: { fontWeight: '700' },
  italic: { fontStyle: 'italic' },
  code: { fontFamily: 'Courier', backgroundColor: colors.line },
  draft: { backgroundColor: colors.warnSoft, borderRadius: 10, padding: space(3), marginBottom: space(3) },
  row: { borderWidth: 1, borderColor: colors.line, borderRadius: 10, padding: space(3), backgroundColor: colors.card },
  li: { flexDirection: 'row', gap: space(2), marginBottom: space(1) },
  link: { paddingVertical: space(2), borderBottomWidth: 1, borderBottomColor: colors.line },
  linkText: { fontSize: 16, color: colors.brand, fontWeight: '600' },
  muted: { fontSize: 13, color: colors.muted },
});

/** Full-screen reader used by the /legal/[doc] route of both apps (works signed out, from sign-up). */
export function LegalScreen({ id, locale, setLocale, onBack, insetTop = 0 }: {
  id: string | undefined; locale: 'fr' | 'en'; setLocale: (l: 'fr' | 'en') => void; onBack: () => void; insetTop?: number;
}) {
  const doc = id ? legalDoc(id) : undefined;
  const fr = locale === 'fr';
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <TopBar insetTop={insetTop} backLabel={fr ? 'Retour' : 'Back'} onBack={onBack} title={doc?.title[locale]}
        right={<LanguagePill light value={locale} onChange={setLocale} />} />
      <Screen>
        {doc ? <LegalDocumentView id={doc.id} locale={locale} /> : <Banner tone="danger" text={fr ? 'Document introuvable.' : 'Document not found.'} />}
        {/* At the end of a long text, no need to scroll back up to leave. */}
        <Button title={fr ? 'Retour' : 'Back'} variant="secondary" onPress={onBack} />
      </Screen>
    </View>
  );
}
