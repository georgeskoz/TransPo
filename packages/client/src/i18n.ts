import type { Locale } from './format';

/** UI strings for both apps. French first: Quebec law requires French service. */
const strings = {
  fr: {
    appName: 'TransPo',
    ride: 'Course', package: 'Colis', trips: 'Mes trajets', account: 'Compte',
    bookRide: 'Réserver une course', sendPackage: 'Envoyer un colis',
    from: 'Départ', to: 'Destination', when: 'Quand', now: 'Maintenant', later: 'Planifier',
    pickPlace: 'Choisir un lieu', getQuote: 'Voir le prix', confirmRide: 'Confirmer la course', confirmPackage: 'Confirmer l’envoi',
    upfront: 'Prix fixe', meter: 'Taximètre',
    upfrontHint: 'Prix connu d’avance, jamais plus élevé que le taximètre.',
    meterHint: 'Prix au compteur selon le tarif officiel.',
    fare: 'Course', fees: 'Frais réglementaires', taxes: 'Taxes', total: 'Total', tip: 'Pourboire', noTip: 'Aucun',
    distance: 'Distance', duration: 'Durée',
    size: 'Format', small: 'Petit', medium: 'Moyen', large: 'Grand',
    smallHint: 'Enveloppe, sac', mediumHint: 'Boîte à chaussures', largeHint: 'Valise, boîte',
    weight: 'Poids (kg)', recipient: 'Destinataire', recipientPhone: 'Téléphone du destinataire', instructions: 'Instructions',
    express: 'Express (sans regroupement)',
    pinHint: 'NIP de livraison à donner au destinataire',
    requested: 'Demande envoyée', findingDriver: 'Recherche du chauffeur le plus proche…',
    demoMode: 'Mode démo : prix calculés sur l’appareil',
    airportPickup: 'Prise en charge à l’aéroport',
    // driver
    goOnline: 'Disponibilité', offline: 'Hors ligne', taxi: 'Taxi', parcel: 'Livraison', both: 'Les deux',
    taxiLocked: 'Taxi verrouillé', taxiLockedDelivery: 'Votre compte est « livraison seulement ».',
    taxiLockedPending: 'Vos documents taxi sont en cours de vérification.',
    onboarding: 'Inscription', submit: 'Envoyer', upload: 'Téléverser', uploaded: 'Téléversé',
    required: 'Obligatoire', meterTitle: 'Taximètre', start: 'Démarrer', stop: 'Terminer', waiting: 'Attente',
    accept: 'Accepter', decline: 'Refuser', earnings: 'Votre gain', pricingMode: 'Type de prix',
    status: 'Statut', approved: 'Approuvé', pending_review: 'En révision', suspended: 'Suspendu',
    errors: { required: 'Ce champ est obligatoire', pattern: 'Format invalide', option: 'Choix invalide', too_old: 'Document trop ancien', must_accept: 'Vous devez cocher cette case', condition_rejected: 'Permis non admissible' },
  },
  en: {
    appName: 'TransPo',
    ride: 'Ride', package: 'Package', trips: 'My trips', account: 'Account',
    bookRide: 'Book a ride', sendPackage: 'Send a package',
    from: 'Pickup', to: 'Drop-off', when: 'When', now: 'Now', later: 'Schedule',
    pickPlace: 'Choose a place', getQuote: 'See price', confirmRide: 'Confirm ride', confirmPackage: 'Confirm delivery',
    upfront: 'Fixed price', meter: 'Meter',
    upfrontHint: 'Price known upfront, never above the meter.',
    meterHint: 'Metered at the official rate.',
    fare: 'Fare', fees: 'Regulatory fees', taxes: 'Taxes', total: 'Total', tip: 'Tip', noTip: 'None',
    distance: 'Distance', duration: 'Duration',
    size: 'Size', small: 'Small', medium: 'Medium', large: 'Large',
    smallHint: 'Envelope, bag', mediumHint: 'Shoebox', largeHint: 'Suitcase, box',
    weight: 'Weight (kg)', recipient: 'Recipient', recipientPhone: 'Recipient phone', instructions: 'Instructions',
    express: 'Express (no batching)',
    pinHint: 'Delivery PIN to share with the recipient',
    requested: 'Request sent', findingDriver: 'Finding the closest driver…',
    demoMode: 'Demo mode: prices computed on the device',
    airportPickup: 'Airport pickup',
    goOnline: 'Availability', offline: 'Offline', taxi: 'Taxi', parcel: 'Delivery', both: 'Both',
    taxiLocked: 'Taxi locked', taxiLockedDelivery: 'Your account is delivery-only.',
    taxiLockedPending: 'Your taxi documents are being verified.',
    onboarding: 'Sign-up', submit: 'Submit', upload: 'Upload', uploaded: 'Uploaded',
    required: 'Required', meterTitle: 'Meter', start: 'Start', stop: 'End trip', waiting: 'Waiting',
    accept: 'Accept', decline: 'Decline', earnings: 'You earn', pricingMode: 'Pricing',
    status: 'Status', approved: 'Approved', pending_review: 'Under review', suspended: 'Suspended',
    errors: { required: 'This field is required', pattern: 'Invalid format', option: 'Invalid choice', too_old: 'Document too old', must_accept: 'Please tick this box', condition_rejected: 'Licence not eligible' },
  },
};

export type Strings = (typeof strings)['fr'];
export function t(locale: Locale): Strings {
  return strings[locale] as Strings;
}
