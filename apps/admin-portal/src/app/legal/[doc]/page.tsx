/**
 * Public page for one legal document, e.g. /legal/terms-rider?lang=en. Linked from the app stores,
 * from sign-up in the apps and from receipts. French by default (Quebec), English with ?lang=en.
 */
import Link from "next/link";
import { notFound } from "next/navigation";
import { LEGAL_DOCS, legalDoc, legalText } from "@transpo/client";
import { LegalMarkdown } from "../markdown";

export function generateStaticParams() {
  return LEGAL_DOCS.map((d) => ({ doc: d.id }));
}

export default async function LegalDocumentPage({ params, searchParams }: {
  params: Promise<{ doc: string }>; searchParams: Promise<{ lang?: string }>;
}) {
  const { doc: id } = await params;
  const lang = (await searchParams).lang === "en" ? "en" : "fr";
  const doc = legalDoc(id);
  if (!doc) notFound();
  return (
    <div className="legal-page" lang={lang}>
      <p className="sub">
        <Link href={`/legal?lang=${lang}`}>{lang === "fr" ? "‹ Tous les documents" : "‹ All documents"}</Link>
        {" · "}
        {lang === "fr" ? <Link href={`/legal/${doc.id}?lang=en`}>English</Link> : <Link href={`/legal/${doc.id}`}>Français</Link>}
      </p>
      <LegalMarkdown body={legalText(doc.id, lang)} />
    </div>
  );
}
