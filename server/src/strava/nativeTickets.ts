import { createOneTimeSessions } from '../http/oneTimeSessions';

const tickets = createOneTimeSessions<string>(5 * 60 * 1000);

/** One-time ticket so a native browser OAuth start can bind the signed-in user. */
export function createStravaNativeTicket(userId: string): string {
  return tickets.create(userId);
}

export function takeStravaNativeTicket(ticket: string): string | null {
  return tickets.take(ticket);
}
