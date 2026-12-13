import Link from "next/link";
import { LINKS, type Content } from "./content";
import { MeterDemo, ParcelQuote } from "./demo";

/** The whole one-page site, rendered once in French (/) and once in English (/en). */
export function Site({ t }: { t: Content }) {
  const q = `?lang=${t.lang}`;
  const legal = (id: string) => `${LINKS.admin}/legal/${id}${q}`;
  const mail = LINKS.contactEmail ? `mailto:${LINKS.contactEmail}` : null;
  return (
    <div lang={t.htmlLang}>
      <header className="nav">
        <div className="wrap nav-row">
          <Link href={t.lang === "en" ? "/en" : "/"} className="logo" aria-label="TransPo">
            <img src="/transpo-mark.png" alt="" width={34} height={34} />
            <span>TransPo</span>
          </Link>
          <nav>
            <a href="#riders">{t.nav.riders}</a>
            <a href="#parcels">{t.nav.parcels}</a>
            <a href="#drivers">{t.nav.drivers}</a>
            <a href="#companies">{t.nav.companies}</a>
          </nav>
          <div className="nav-actions">
            <a href="#apps" className="btn taxi small nav-cta">{t.hero.ctaRide}</a>
            <Link href={t.nav.switchHref} className="lang" hrefLang={t.lang === "fr" ? "en-CA" : "fr-CA"}>{t.nav.switchTo}</Link>
          </div>
        </div>
      </header>

      <section className="hero">
        <div className="wrap hero-grid">
          <div>
            <p className="badge">{t.hero.badge}</p>
            <h1>{t.hero.title}</h1>
            <p className="lead">{t.hero.lead}</p>
            <div className="cta">
              <a href="#apps" className="btn taxi">{t.hero.ctaRide}</a>
              <a href="#drivers" className="btn ghost">{t.hero.ctaDriver}</a>
            </div>
            <dl className="stats">
              {t.stats.map(([n, l]) => <div key={l}><dt>{n}</dt><dd>{l}</dd></div>)}
            </dl>
          </div>
          <div className="operator-card" aria-label="Pro Taxi">
            <div className="taxi-sign">PRO TAXI</div>
            <p className="operator-sub">{t.hero.operator}</p>
            <p className="powered"><img src="/transpo-mark.png" alt="" width={18} height={18} />{t.hero.powered}</p>
          </div>
        </div>
      </section>

      <section id="demo" className="section demo">
        <div className="wrap">
          <p className="kicker">{t.meter.kicker}</p>
          <h2>{t.meter.title}</h2>
          <p className="lead dark">{t.meter.lead}</p>
          <div className="demo-grid">
            <MeterDemo t={t} />
            <ParcelQuote t={t} />
          </div>
        </div>
      </section>

      <section id="riders" className="section">
        <div className="wrap">
          <p className="kicker">{t.riders.kicker}</p>
          <h2>{t.riders.title}</h2>
          <div className="cards three">
            {t.riders.points.map(([h, p]) => (
              <div className="card" key={h}><h3>{h}</h3><p>{p}</p></div>
            ))}
          </div>
        </div>
      </section>

      <section id="parcels" className="section alt">
        <div className="wrap">
          <p className="kicker green">{t.parcels.kicker}</p>
          <h2>{t.parcels.title}</h2>
          <div className="cards">
            {t.parcels.points.map(([h, p]) => (
              <div className="card" key={h}><h3>{h}</h3><p>{p}</p></div>
            ))}
          </div>
        </div>
      </section>

      <section id="drivers" className="section">
        <div className="wrap">
          <p className="kicker">{t.drivers.kicker}</p>
          <h2>{t.drivers.title}</h2>
          <p className="lead dark">{t.drivers.lead}</p>
          <ol className="steps">
            {t.drivers.steps.map(([h, p], i) => (
              <li key={h}><span className="num">{i + 1}</span><div><h3>{h}</h3><p>{p}</p></div></li>
            ))}
          </ol>
        </div>
      </section>

      <section id="companies" className="section brand">
        <div className="wrap split">
          <div>
            <p className="kicker light">{t.companies.kicker}</p>
            <h2>{t.companies.title}</h2>
            <p className="lead">{t.companies.lead}</p>
            {mail && <a href={mail} className="btn taxi">{t.companies.cta}</a>}
          </div>
          <ul className="checks">
            {t.companies.points.map((p) => <li key={p}>{p}</li>)}
          </ul>
        </div>
      </section>

      <section id="apps" className="section">
        <div className="wrap">
          <p className="kicker">{t.apps.kicker}</p>
          <h2>{t.apps.title}</h2>
          <p className="lead dark">{t.apps.lead}</p>
          <div className="apps">
            <div className="app"><img src="/app-icon.png" alt="" width={56} height={56} /><div><h3>{t.apps.rider}</h3><p>{t.apps.riderSub}</p></div><span className="soon">{t.apps.soon}</span></div>
            <div className="app"><img src="/app-icon.png" alt="" width={56} height={56} /><div><h3>{t.apps.driver}</h3><p>{t.apps.driverSub}</p></div><span className="soon">{t.apps.soon}</span></div>
          </div>
        </div>
      </section>

      <footer className="footer">
        <div className="wrap footer-row">
          <div>
            <div className="footer-brand"><img src="/transpo-mark.png" alt="" width={28} height={28} /><strong>TransPo</strong></div>
            <p>{t.footer.builtBy}</p>
            <p>© {new Date().getFullYear()} {t.footer.rights}</p>
          </div>
          <nav>
            <a href={legal("terms-rider")}>{t.footer.terms}</a>
            <a href={legal("privacy-qc")}>{t.footer.privacy}</a>
            <a href={`${LINKS.admin}/delete-account`}>{t.footer.deleteAccount}</a>
            {mail && <a href={mail}>{LINKS.contactEmail}</a>}
            <Link href={t.nav.switchHref}>{t.nav.switchTo}</Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}
