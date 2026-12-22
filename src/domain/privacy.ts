import type { CustodyEvent } from '../types';

/**
 * What people outside the operation (public verify page, brands) may see of a
 * custody record. The sealed record itself is unchanged; this is display only.
 */

const AREAS = ['Gulshan', 'Banani', 'Dhanmondi', 'Baridhara', 'Bashundhara', 'Uttara', 'Mirpur', 'Mohakhali'];

const isDoorstep = (level: string) => level === 'E0' || level === 'E1';
const isPrivatePerson = (party: string) => /\((household|apartment|business|walk-in)\)/i.test(party);

/** Neighbourhood only. An address we cannot place becomes "Dhaka", never the street. */
export const publicPlace = (place: string, level: string): string => {
  if (!isDoorstep(level)) return place;
  const area = AREAS.find((a) => place.toLowerCase().includes(a.toLowerCase()));
  if (!area) return 'Dhaka';
  return place.match(new RegExp(`${area}(?:[- ]?\\d+[A-Z]?\\b)?`, 'i'))?.[0].trim() ?? area;
};

export const publicCustodyView = (ev: Pick<CustodyEvent, 'sender' | 'receiver' | 'location' | 'evidenceLevelResult'>) => ({
  sender: isDoorstep(ev.evidenceLevelResult) || isPrivatePerson(ev.sender) ? 'Customer' : ev.sender,
  receiver: isPrivatePerson(ev.receiver) ? 'Customer' : ev.receiver,
  location: publicPlace(ev.location, ev.evidenceLevelResult)
});
