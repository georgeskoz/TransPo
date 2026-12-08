import Link from "next/link";

export default function Home() {
  return (
    <>
      <h1>Tableau de bord</h1>
      <p className="sub">Gatineau (QC) et Ottawa (ON). Taxis : prise en charge seulement du côté où le chauffeur est licencié.</p>
      <div className="grid">
        <Link href="/tariffs" className="card" style={{ textDecoration: "none", color: "inherit" }}>
          <div className="big">Tarifs</div>
          <p className="sub">Taximètre CTQ et Ottawa, livraison. Simulateur avant publication.</p>
        </Link>
        <Link href="/permits" className="card" style={{ textDecoration: "none", color: "inherit" }}>
          <div className="big">Permis</div>
          <p className="sub">Documents des chauffeurs à approuver. Le taxi se déverrouille quand tout est vérifié.</p>
        </Link>
      </div>
    </>
  );
}
