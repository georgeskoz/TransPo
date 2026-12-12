// Every word on www.transpo.site, in French (first: Quebec launch) and English.
// The English object is typed from the French one, so a missing translation fails `pnpm typecheck`.

/** Where the public legal and account-deletion pages live (served by the portal host); the site has no admin link. Override per deployment in Vercel if they move. */
export const LINKS = {
  admin: process.env.NEXT_PUBLIC_ADMIN_URL ?? "https://admin.transpo.site",
  contactEmail: process.env.NEXT_PUBLIC_CONTACT_EMAIL ?? "",
};

const fr = {
  lang: "fr" as "fr" | "en",
  htmlLang: "fr-CA",
  title: "TransPo · Taxi et livraison de colis à Gatineau",
  description:
    "Commandez un taxi Pro Taxi à Gatineau ou envoyez un colis entre Gatineau et Ottawa. Estimation avant le départ, prix au taximètre, suivi en direct. Propulsé par TransPo.",
  nav: { riders: "Passagers", parcels: "Colis", drivers: "Chauffeurs", companies: "Compagnies de taxi", switchTo: "English", switchHref: "/en" },
  hero: {
    badge: "Taxi à Gatineau · Colis à Gatineau et Ottawa · Bientôt sur l'App Store et Google Play",
    title: "Votre taxi et vos colis, au bout des doigts.",
    lead: "TransPo relie passagers, chauffeurs de taxi titulaires d'un permis et compagnies de taxi. À Gatineau, vous roulez avec Pro Taxi.",
    ctaRide: "Commander un taxi",
    ctaDriver: "Devenir chauffeur",
    operator: "Votre compagnie de taxi au Québec",
    powered: "Propulsé par TransPo",
  },
  riders: {
    kicker: "Passagers",
    title: "Un vrai taxi, un prix honnête",
    points: [
      ["Estimation avant de commander", "Vous voyez le prix estimé et le trajet avant de confirmer."],
      ["Prix au taximètre", "Le chauffeur démarre le taximètre à la prise en charge. Vous payez le tarif officiel, jamais un prix gonflé à l'heure de pointe."],
      ["Aucuns frais d'annulation", "Vous changez d'idée? Annulez sans frais."],
      ["Paiement par carte dans l'app", "Ajoutez votre carte une fois. Reçu détaillé avec TPS et TVQ dans l'application."],
      ["Pourboire à la fin, si vous voulez", "Aucun pourboire à la commande. À la fin de la course payée dans l'app, ajoutez-en un sur le montant du taximètre : 10, 15 ou 20 %, un autre montant, ou aucun."],
      ["Suivi en direct", "Voyez votre chauffeur arriver sur la carte, avec l'heure d'arrivée estimée. Notez-le à la fin de la course."],
    ],
  },
  parcels: {
    kicker: "Livraison de colis",
    title: "Envoyez un colis aujourd'hui",
    points: [
      ["Prix fixe affiché d'avance", "Le prix de la livraison, taxes en sus, est connu avant que vous confirmiez. Il peut être plus élevé quand la demande est forte."],
      ["Livraison express", "Directe : le livreur ne prend aucun autre colis en route. Le supplément est indiqué dans le prix."],
      ["Gatineau et Ottawa", "Nos livreurs traversent la rivière dans les deux sens."],
      ["Lien de suivi par texto", "Votre destinataire suit le colis en direct, sans télécharger d'application."],
      ["Preuve de livraison", "Vous choisissez : code remis en main propre, photo à la porte, ou l'un ou l'autre."],
    ],
  },
  drivers: {
    kicker: "Chauffeurs et livreurs",
    title: "Conduisez avec TransPo",
    lead: "Chauffeurs de taxi titulaires d'un permis, et livreurs en auto, à vélo ou en trottinette : inscrivez-vous dans l'application Chauffeur TransPo.",
    steps: [
      ["Inscrivez-vous", "Votre numéro de cellulaire, votre nom légal et votre courriel confirmé. Aucun mot de passe : un code par texto suffit."],
      ["Téléversez vos documents", "Permis de conduire, permis de taxi, assurance et autres pièces, directement depuis votre téléphone."],
      ["Approbation", "Notre équipe vérifie vos documents, puis vous recevez vos premières courses."],
      ["Paiements", "Vos gains sont versés dans votre compte bancaire par Stripe."],
    ],
  },
  companies: {
    kicker: "Compagnies de taxi",
    title: "Votre marque, notre technologie",
    lead: "Pro Taxi est la première compagnie sur TransPo. Vos passagers voient votre nom; vous gérez vos chauffeurs, vos tarifs et vos courses dans le portail.",
    points: [
      "Répartition en direct vers vos chauffeurs",
      "Tarifs du taximètre et taxes de votre ville",
      "Vérification des permis et des documents",
      "Soutien aux passagers et remboursements",
    ],
    cta: "Nous écrire",
  },
  apps: {
    title: "Les applications arrivent",
    lead: "Les applications Passager et Chauffeur sont en essai avec nos premiers utilisateurs. Elles seront bientôt offertes sur l'App Store et Google Play.",
    rider: "TransPo Passager",
    riderSub: "Taxi et colis",
    driver: "TransPo Chauffeur",
    driverSub: "Pour chauffeurs et livreurs",
    soon: "Bientôt disponible",
  },
  footer: {
    terms: "Conditions d'utilisation",
    privacy: "Politique de confidentialité",
    deleteAccount: "Supprimer mon compte",
    rights: "TransPo. Tous droits réservés.",
    builtBy: "TransPo est propulsé et conçu par EzeTech Inc.",
    langNote: "Ce site est aussi offert en anglais.",
  },
};

export type Content = typeof fr;

const en: Content = {
  lang: "en",
  htmlLang: "en-CA",
  title: "TransPo · Taxi and parcel delivery in Gatineau",
  description:
    "Book a Pro Taxi cab in Gatineau or send a parcel between Gatineau and Ottawa. Estimate before you ride, metered fare, live tracking. Powered by TransPo.",
  nav: { riders: "Riders", parcels: "Parcels", drivers: "Drivers", companies: "Taxi companies", switchTo: "Français", switchHref: "/" },
  hero: {
    badge: "Taxi in Gatineau · Parcels in Gatineau and Ottawa · Coming soon to the App Store and Google Play",
    title: "Your taxi and your parcels, at your fingertips.",
    lead: "TransPo connects riders, licensed taxi drivers and taxi companies. In Gatineau, you ride with Pro Taxi.",
    ctaRide: "Book a taxi",
    ctaDriver: "Become a driver",
    operator: "Your Quebec taxi company",
    powered: "Powered by TransPo",
  },
  riders: {
    kicker: "Riders",
    title: "A real taxi, an honest price",
    points: [
      ["Estimate before you book", "See the estimated price and the route before you confirm."],
      ["Metered fare", "The driver starts the meter at pickup. You pay the official rate, never a rush-hour surge."],
      ["No cancellation fees", "Changed your mind? Cancel for free."],
      ["Pay by card in the app", "Add your card once. Itemized receipt with GST and QST in the app."],
      ["Tip at the end, if you want", "No tip when you book. At the end of a ride paid in the app, add one on the meter amount: 10, 15 or 20%, another amount, or none."],
      ["Live tracking", "Watch your driver arrive on the map, with the estimated arrival time. Rate them at the end of the ride."],
    ],
  },
  parcels: {
    kicker: "Parcel delivery",
    title: "Send a parcel today",
    points: [
      ["Fixed price up front", "You know the delivery price, plus taxes, before you confirm. It can be higher when demand is high."],
      ["Express delivery", "Direct: the courier takes no other parcels on the way. The extra charge shows in the price."],
      ["Gatineau and Ottawa", "Our couriers cross the river both ways."],
      ["Tracking link by text", "Your recipient follows the parcel live, no app needed."],
      ["Proof of delivery", "You choose: a hand-over code, a doorstep photo, or either one."],
    ],
  },
  drivers: {
    kicker: "Drivers and couriers",
    title: "Drive with TransPo",
    lead: "Licensed taxi drivers, and couriers by car, bike or scooter: sign up in the TransPo Driver app.",
    steps: [
      ["Sign up", "Your mobile number, your legal name and a confirmed email. No password: a text code is all you need."],
      ["Upload your documents", "Driver's licence, taxi permit, insurance and other papers, straight from your phone."],
      ["Approval", "Our team checks your documents, then you get your first trips."],
      ["Payouts", "Your earnings go to your bank account through Stripe."],
    ],
  },
  companies: {
    kicker: "Taxi companies",
    title: "Your brand, our technology",
    lead: "Pro Taxi is the first company on TransPo. Your riders see your name; you manage your drivers, fares and trips in the portal.",
    points: [
      "Live dispatch to your drivers",
      "Your city's meter rates and taxes",
      "Permit and document checks",
      "Rider support and refunds",
    ],
    cta: "Write to us",
  },
  apps: {
    title: "The apps are on their way",
    lead: "The Rider and Driver apps are being tested with our first users. They will soon be available on the App Store and Google Play.",
    rider: "TransPo Rider",
    riderSub: "Taxi and parcels",
    driver: "TransPo Driver",
    driverSub: "For drivers and couriers",
    soon: "Coming soon",
  },
  footer: {
    terms: "Terms of use",
    privacy: "Privacy policy",
    deleteAccount: "Delete my account",
    rights: "TransPo. All rights reserved.",
    builtBy: "TransPo is powered and built by EzeTech Inc.",
    langNote: "This site is also available in French.",
  },
};

export const CONTENT = { fr, en };
