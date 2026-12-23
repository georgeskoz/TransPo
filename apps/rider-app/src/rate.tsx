import { RatingPrompt } from '@transpo/ui';
import { useApp } from './app-context';

/**
 * At the end of the ride, or later from the ride history (14 days), for every trip (card or cash): the rider rates the driver from 1 to 5 stars, with an
 * optional comment. Once per trip; staff see ratings on the driver's page in the admin portal.
 */
export function RatePrompt({ tripId }: { tripId: string }) {
  const { s, api, locale } = useApp();
  return <RatingPrompt api={api} s={s} locale={locale} tripId={tripId} prompt={s.ratePrompt} commentLabel={s.rateComment} />;
}
