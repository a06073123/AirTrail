import { describe, expect, it } from 'vitest';

import { decodeBcbp, type BcbpLeg, type BcbpPass } from './decode';
import {
  mapBcbpLegToFormFields,
  resolveBcbpFormFields,
  type BcbpFormFields,
} from './form-fields';

const REFERENCE = new Date('2026-12-30T00:00:00Z');

const pad = (value: string, width: number) => value.padEnd(width, ' ');

const passWith = (
  leg: Pick<BcbpLeg, 'flightNumber' | 'seat' | 'flightDate'> & Partial<BcbpLeg>,
  issueDate?: string,
): BcbpPass => ({
  formatCode: 'M',
  legCount: '1',
  passengerName: 'SMITH/JOHN',
  eTicket: 'E',
  version: issueDate ? '6' : null,
  conditional: issueDate
    ? {
        versionMarker: '>',
        version: '6',
        uniqueSize: '07',
        issueDate,
      }
    : null,
  security: null,
  legs: [
    {
      pnr: 'ABC123',
      from: 'JFK',
      to: 'LAX',
      carrier: 'AA',
      compartment: 'Y',
      sequence: '0042',
      passengerStatus: '1',
      varSize: '00',
      conditional: null,
      airlineUse: '',
      ...leg,
    },
  ],
});

const singleLegBarcode = (
  flight: string,
  seat: string,
  compartment: string,
  julian = '032',
) =>
  `M1${pad('SMITH/JOHN', 20)}E` +
  pad('ABC123', 7) +
  'JFK' +
  'LAX' +
  pad('AA', 3) +
  pad(flight, 5) +
  julian +
  compartment +
  pad(seat, 4) +
  pad('0042', 5) +
  '1' +
  '00';

const fieldsFromBarcode = (raw: string, referenceDate = REFERENCE) => {
  const decoded = decodeBcbp(raw);
  if (!decoded.ok) throw new Error(decoded.error);
  return mapBcbpLegToFormFields(decoded.value, 0, referenceDate);
};

describe('mapBcbpLegToFormFields', () => {
  it('places a dateless flight in the calendar year closest to the reference date', () => {
    const fields = fieldsFromBarcode(singleLegBarcode('1234', '014A', 'Y'));
    expect(fields).toEqual({
      fromIata: 'JFK',
      toIata: 'LAX',
      airlineIata: 'AA',
      flightNumber: '1234',
      seatNumber: '14A',
      seatClass: 'economy',
      departureDate: '2027-02-01',
    });
    expect(
      fieldsFromBarcode(
        singleLegBarcode('1234', '014A', 'Y', '365'),
        new Date('2026-01-10T00:00:00Z'),
      )?.departureDate,
    ).toBe('2025-12-31');
  });

  it('maps Julian day 365 on 2026-01-10 to 31 Dec 2025', () => {
    const decoded = decodeBcbp(singleLegBarcode('1234', '014A', 'Y', '365'));
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.value.conditional).toBeNull();
    expect(decoded.value.legs[0]?.flightDate).toBe('365');

    const fields = mapBcbpLegToFormFields(
      decoded.value,
      0,
      new Date('2026-01-10T00:00:00Z'),
    );

    expect(fields?.departureDate).toBe('2025-12-31');
  });

  it('strips flight-number padding and keeps an operational suffix', () => {
    expect(
      fieldsFromBarcode(singleLegBarcode('0123', '014A', 'Y'))?.flightNumber,
    ).toBe('123');
    expect(
      fieldsFromBarcode(singleLegBarcode('0123A', '014A', 'Y'))?.flightNumber,
    ).toBe('123A');
    expect(
      fieldsFromBarcode(singleLegBarcode('0000', '014A', 'Y'))?.flightNumber,
    ).toBe('0');
    expect(
      mapBcbpLegToFormFields(
        passWith({
          flightNumber: '0000A',
          seat: '014A',
          flightDate: '032',
        }),
        0,
        REFERENCE,
      )?.flightNumber,
    ).toBe('0A');
  });

  it('strips seat padding and maps the compartment', () => {
    expect(
      fieldsFromBarcode(singleLegBarcode('1234', '014A', 'Y'))?.seatNumber,
    ).toBe('14A');
    expect(
      fieldsFromBarcode(singleLegBarcode('1234', '001A', 'W')),
    ).toMatchObject({
      seatNumber: '1A',
      seatClass: 'economy+',
    });
    expect(
      fieldsFromBarcode(singleLegBarcode('1234', '002F', 'C'))?.seatClass,
    ).toBe('business');
    expect(
      fieldsFromBarcode(singleLegBarcode('1234', '003A', 'J'))?.seatClass,
    ).toBe('business');
    expect(
      fieldsFromBarcode(singleLegBarcode('1234', '0001', 'F')),
    ).toMatchObject({
      seatNumber: '1',
      seatClass: 'first',
    });
    expect(
      fieldsFromBarcode(singleLegBarcode('1234', '014A', 'X'))?.seatClass,
    ).toBe(null);
    expect(
      fieldsFromBarcode(singleLegBarcode('1234', '014A', ' '))?.seatClass,
    ).toBe(null);
  });

  it('places the flight in the issue year closest to the reference date', () => {
    const pass = passWith(
      { flightNumber: '1234', seat: '014A', flightDate: '032' },
      '6225',
    );

    expect(mapBcbpLegToFormFields(pass, 0, REFERENCE)?.departureDate).toBe(
      '2026-02-01',
    );
    expect(
      mapBcbpLegToFormFields(pass, 0, new Date('2010-01-01T00:00:00Z'))
        ?.departureDate,
    ).toBe('2006-02-01');
  });

  it('skips years where the julian day does not exist', () => {
    expect(
      fieldsFromBarcode(singleLegBarcode('1234', '014A', 'Y', '366'))
        ?.departureDate,
    ).toBe('2024-12-31');
    expect(
      mapBcbpLegToFormFields(
        passWith({
          flightNumber: '1234',
          seat: '014A',
          flightDate: '032',
        }),
        0,
        new Date(Number.NaN),
      ),
    ).toBeNull();
    expect(
      fieldsFromBarcode(
        singleLegBarcode('1234', '014A', 'Y', '366'),
        new Date('2024-06-01T00:00:00Z'),
      )?.departureDate,
    ).toBe('2024-12-31');
    expect(
      fieldsFromBarcode(
        singleLegBarcode('1234', '014A', 'Y', '060'),
        new Date('2024-06-01T00:00:00Z'),
      )?.departureDate,
    ).toBe('2024-02-29');
  });

  it('compares the flight day with the reference date in UTC', () => {
    const reference = new Date(Date.UTC(2026, 0, 1, 0, 30));
    const fields = fieldsFromBarcode(
      singleLegBarcode('1234', '014A', 'Y'),
      reference,
    );
    expect(fields?.departureDate).toBe('2026-02-01');
    if (reference.getFullYear() !== reference.getUTCFullYear()) {
      expect(
        fields?.departureDate.startsWith(String(reference.getFullYear())),
      ).toBe(false);
    }
  });

  it('returns null for an out-of-range leg index', () => {
    const pass = passWith({
      flightNumber: '1234',
      seat: '014A',
      flightDate: '032',
    });
    expect(mapBcbpLegToFormFields(pass, 1, REFERENCE)).toBeNull();
    expect(mapBcbpLegToFormFields(pass, -1, REFERENCE)).toBeNull();
  });
});

describe('resolveBcbpFormFields', () => {
  const fields: BcbpFormFields = {
    fromIata: 'JFK',
    toIata: 'LAX',
    airlineIata: 'AA',
    flightNumber: '1234',
    seatNumber: '14A',
    seatClass: 'economy',
    departureDate: '2026-02-01',
  };

  it('returns the lookup records themselves and null when a code is unknown', async () => {
    const fromAirport = { id: 'jfk' };
    const toAirport = { id: 'lax' };
    const airline = { id: 'aa' };
    const lookup = {
      getAirportByIata: async (iata: string) => {
        if (iata === 'JFK') return fromAirport;
        if (iata === 'LAX') return toAirport;
        return null;
      },
      getAirlineByIata: async (iata: string) =>
        iata === 'AA' ? airline : null,
    };

    const resolved = await resolveBcbpFormFields(fields, lookup);
    expect(resolved.from).toBe(fromAirport);
    expect(resolved.to).toBe(toAirport);
    expect(resolved.airline).toBe(airline);
    expect(resolved).toMatchObject({
      flightNumber: '1234',
      seatNumber: '14A',
      seatClass: 'economy',
      departureDate: '2026-02-01',
    });

    const missing = await resolveBcbpFormFields(
      { ...fields, fromIata: 'QQQ', toIata: 'ZZZ', airlineIata: 'QQ' },
      lookup,
    );
    expect(missing.from).toBeNull();
    expect(missing.to).toBeNull();
    expect(missing.airline).toBeNull();
    expect(missing.flightNumber).toBe('1234');
  });
});
