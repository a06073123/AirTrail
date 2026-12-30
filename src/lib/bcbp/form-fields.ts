import type { BcbpPass } from './decode';

export type BcbpSeatClass = 'economy' | 'economy+' | 'business' | 'first';

export type BcbpFormFields = {
  fromIata: string;
  toIata: string;
  airlineIata: string;
  flightNumber: string;
  seatNumber: string;
  seatClass: BcbpSeatClass | null;
  /** Calendar date YYYY-MM-DD in UTC. */
  departureDate: string;
};

export type BcbpLookup<Airport, Airline> = {
  getAirportByIata: (iata: string) => Promise<Airport | null>;
  getAirlineByIata: (iata: string) => Promise<Airline | null>;
};

const COMPARTMENT_CLASS: Readonly<Record<string, BcbpSeatClass>> = {
  Y: 'economy',
  W: 'economy+',
  C: 'business',
  J: 'business',
  F: 'first',
};

/** Single-digit issue years are matched within this many years of the reference date. */
const ISSUE_YEAR_RADIUS = 30;

const formatFlightNumber = (raw: string): string => {
  const trimmed = raw.trim();
  if (trimmed === '') return '';
  const suffix = trimmed[trimmed.length - 1];
  const hasSuffix = suffix !== undefined && /[A-Za-z]/.test(suffix);
  const numeric = hasSuffix ? trimmed.slice(0, -1) : trimmed;
  if (!/^\d+$/.test(numeric)) return trimmed;
  const stripped = numeric.replace(/^0+/, '');
  const digits = stripped === '' ? '0' : stripped;
  return hasSuffix ? `${digits}${suffix}` : digits;
};

const formatSeat = (raw: string): string => {
  const trimmed = raw.trim();
  const match = /^(\d*)([A-Za-z]*)$/.exec(trimmed);
  if (!match) return trimmed;
  const digits = match[1] ?? '';
  const letters = match[2] ?? '';
  const stripped = digits.replace(/^0+/, '');
  if (stripped === '' && letters === '') {
    return digits === '' ? '' : '0';
  }
  return `${stripped}${letters}`;
};

const dateFromJulianDay = (year: number, julianDay: number): Date | null => {
  const date = new Date(Date.UTC(year, 0, julianDay));
  if (date.getUTCFullYear() !== year) return null;
  return date;
};

const formatUtcDay = (date: Date): string => {
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${date.getUTCFullYear()}-${month}-${day}`;
};

const referenceUtcTime = (referenceDate: Date): number =>
  Date.UTC(
    referenceDate.getUTCFullYear(),
    referenceDate.getUTCMonth(),
    referenceDate.getUTCDate(),
  );

/*
 * The barcode stores one digit of the issue year. The calendar year is the
 * matching year whose issue date is closest to the reference date.
 */
const chooseIssueYear = (
  yearDigit: number,
  issueJulianDay: number,
  referenceDate: Date,
): number | null => {
  const referenceYear = referenceDate.getUTCFullYear();
  const referenceTime = referenceUtcTime(referenceDate);
  if (!Number.isFinite(referenceTime)) return null;

  let bestYear: number | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;

  for (
    let year = referenceYear - ISSUE_YEAR_RADIUS;
    year <= referenceYear + ISSUE_YEAR_RADIUS;
    year += 1
  ) {
    if (((year % 10) + 10) % 10 !== yearDigit) continue;
    const issued = dateFromJulianDay(year, issueJulianDay);
    if (issued === null) continue;
    const distance = Math.abs(issued.getTime() - referenceTime);
    const bestYearDistance =
      bestYear === null
        ? Number.POSITIVE_INFINITY
        : Math.abs(bestYear - referenceYear);
    if (
      distance < bestDistance ||
      (distance === bestDistance &&
        Math.abs(year - referenceYear) < bestYearDistance)
    ) {
      bestYear = year;
      bestDistance = distance;
    }
  }

  return bestYear;
};

/*
 * The flight date has no year. Use the calendar year whose Julian day is
 * closest to the reference date, skipping years where that day does not exist.
 */
const chooseClosestFlightYear = (
  julianDay: number,
  referenceDate: Date,
): number | null => {
  const referenceYear = referenceDate.getUTCFullYear();
  const referenceTime = referenceUtcTime(referenceDate);
  if (!Number.isFinite(referenceTime)) return null;

  let bestYear: number | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;

  for (
    let year = referenceYear - ISSUE_YEAR_RADIUS;
    year <= referenceYear + ISSUE_YEAR_RADIUS;
    year += 1
  ) {
    const flight = dateFromJulianDay(year, julianDay);
    if (flight === null) continue;
    const distance = Math.abs(flight.getTime() - referenceTime);
    const bestYearDistance =
      bestYear === null
        ? Number.POSITIVE_INFINITY
        : Math.abs(bestYear - referenceYear);
    if (
      distance < bestDistance ||
      (distance === bestDistance &&
        Math.abs(year - referenceYear) < bestYearDistance)
    ) {
      bestYear = year;
      bestDistance = distance;
    }
  }

  return bestYear;
};

export function mapBcbpLegToFormFields(
  pass: BcbpPass,
  legIndex: number,
  referenceDate: Date,
): BcbpFormFields | null {
  const leg = pass.legs[legIndex];
  if (leg === undefined) return null;

  const flightJulian = Number(leg.flightDate);
  if (!Number.isInteger(flightJulian)) return null;

  const issueRaw = pass.conditional?.issueDate;
  const issueMatch = /^([0-9])(\d{3})$/.exec(issueRaw ?? '');
  const issueJulian =
    issueMatch?.[2] === undefined ? null : Number(issueMatch[2]);
  const year =
    issueMatch?.[1] !== undefined &&
    issueJulian !== null &&
    issueJulian >= 1 &&
    issueJulian <= 366
      ? chooseIssueYear(Number(issueMatch[1]), issueJulian, referenceDate)
      : chooseClosestFlightYear(flightJulian, referenceDate);
  if (year === null) return null;

  const departure = dateFromJulianDay(year, flightJulian);
  if (departure === null) return null;

  return {
    fromIata: leg.from,
    toIata: leg.to,
    airlineIata: leg.carrier,
    flightNumber: formatFlightNumber(leg.flightNumber),
    seatNumber: formatSeat(leg.seat),
    seatClass: COMPARTMENT_CLASS[leg.compartment] ?? null,
    departureDate: formatUtcDay(departure),
  };
}

export async function resolveBcbpFormFields<Airport, Airline>(
  fields: BcbpFormFields,
  lookup: BcbpLookup<Airport, Airline>,
): Promise<{
  from: Airport | null;
  to: Airport | null;
  airline: Airline | null;
  flightNumber: string;
  seatNumber: string;
  seatClass: BcbpSeatClass | null;
  departureDate: string;
}> {
  const [from, to, airline] = await Promise.all([
    lookup.getAirportByIata(fields.fromIata),
    lookup.getAirportByIata(fields.toIata),
    lookup.getAirlineByIata(fields.airlineIata),
  ]);

  return {
    from,
    to,
    airline,
    flightNumber: fields.flightNumber,
    seatNumber: fields.seatNumber,
    seatClass: fields.seatClass,
    departureDate: fields.departureDate,
  };
}
