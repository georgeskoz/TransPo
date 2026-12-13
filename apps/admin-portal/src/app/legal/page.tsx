/** Public index of the legal documents: /legal (French) or /legal?lang=en. */
import Link from "next/link";
import { pageLang } from "../lang-cookie";
import { ShowLang } from "../i18n";
import { LEGAL_DOCS } from "@transpo/client";

const groups = {
  fr: { title: "Documents juridiques", lead: "Projets à faire réviser par un avocat du Québec. Ces documents ne constituent pas un avis juridique.", other: "English", qc: "Québec (Pro Taxi)", ca: "Ontario et reste du Canada", all: "Partout", version: "Version du" },
  en: { title: "Legal documents", lead: "Drafts to be reviewed by a Quebec lawyer. These documents are not legal advice.", other: "Français", qc: "Quebec (Pro Taxi)", ca: "Ontario and rest of Canada", all: "Everywhere", version: "Version" },
};

export default async function LegalIndexPage({ searchParams }: { searchParams: Promise<{ lang?: string }> }) {
  const lang = await pageLang((await searchParams).lang);
  const g = groups[lang];
  const q = `?lang=${lang}`;
  return (
    <div className="legal-page" lang={lang}>
      <ShowLang lang={lang} />
      <h1>{g.title}</h1>
      <p className="sub">{g.lead} · <Link href={lang === "en" ? "/legal?lang=fr" : "/legal?lang=en"}>{g.other}</Link></p>
      <table>
        <tbody>
          {LEGAL_DOCS.map((d) => (
            <tr key={d.id}>
              <td><Link href={`/legal/${d.id}${q}`}>{d.title[lang]}</Link></td>
              <td>{d.markets === "qc" ? g.qc : d.markets === "other" ? g.ca : g.all}</td>
              <td>{g.version} {d.version}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
