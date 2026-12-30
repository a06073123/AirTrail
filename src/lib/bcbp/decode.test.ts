import { describe, expect, it } from 'vitest';

import { decodeBcbp, type BcbpPass } from './decode';
import { mapBcbpLegToFormFields } from './form-fields';

const REFERENCE = new Date('2026-12-30T00:00:00Z');

const CANONICAL =
  'M1SMITH/JOHN          EABC123 JFKLAXAA 1234 032Y014A0042 100';

const pad = (value: string, width: number) => value.padEnd(width, ' ');

const conditionalVariable = (uniqueData: string, repeatedData = '') => {
  const uniqueSize = uniqueData.length
    .toString(16)
    .toUpperCase()
    .padStart(2, '0');
  const repeatedSize = repeatedData.length
    .toString(16)
    .toUpperCase()
    .padStart(2, '0');
  return `>5${uniqueSize}${uniqueData}${repeatedSize}${repeatedData}`;
};

type LegInput = {
  pnr: string;
  from: string;
  to: string;
  carrier: string;
  flight: string;
  julian: string;
  compartment: string;
  seat: string;
  sequence: string;
  status: string;
  variable?: string;
};

/** Fixed-width leg. The variable hex size is the variable section's length. */
const legBlock = (leg: LegInput) => {
  const variable = leg.variable ?? '';
  const variableHex = variable.length
    .toString(16)
    .toUpperCase()
    .padStart(2, '0');
  return (
    pad(leg.pnr, 7) +
    leg.from +
    leg.to +
    pad(leg.carrier, 3) +
    pad(leg.flight, 5) +
    leg.julian +
    leg.compartment +
    pad(leg.seat, 4) +
    pad(leg.sequence, 5) +
    leg.status +
    variableHex +
    variable
  );
};

const header = (legCount: number, name = 'SMITH/JOHN') =>
  `M${legCount}${pad(name, 20)}E`;

const mustDecode = (raw: string): BcbpPass => {
  const decoded = decodeBcbp(raw);
  if (!decoded.ok) throw new Error(decoded.error);
  return decoded.value;
};

/** Form fields for a scan, or null when the barcode does not decode. */
const formFieldsForScan = (raw: string, referenceDate: Date) => {
  const decoded = decodeBcbp(raw);
  if (!decoded.ok) return null;
  return mapBcbpLegToFormFields(decoded.value, 0, referenceDate);
};

describe('decodeBcbp', () => {
  it('decodes the 60-character mandatory pass and maps it in the reference year', () => {
    expect(CANONICAL.length).toBe(60);
    const decoded = decodeBcbp(CANONICAL);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;

    const pass = decoded.value;
    expect(pass).toMatchObject({
      formatCode: 'M',
      legCount: 1,
      passengerName: 'SMITH/JOHN',
      electronicTicket: 'E',
      issueDate: null,
      security: null,
    });
    expect(pass.legs).toHaveLength(1);
    expect(pass.legs[0]).toMatchObject({
      pnr: 'ABC123',
      from: 'JFK',
      to: 'LAX',
      operatingCarrier: 'AA',
      flightNumberRaw: '1234 ',
      julianDay: 32,
      compartment: 'Y',
      seatRaw: '014A',
      checkInSequence: '0042',
      passengerStatus: '1',
      variableSize: 0,
    });

    expect(mapBcbpLegToFormFields(pass, 0, REFERENCE)).toEqual({
      fromIata: 'JFK',
      toIata: 'LAX',
      airlineIata: 'AA',
      flightNumber: '1234',
      seatNumber: '14A',
      seatClass: 'economy',
      departureDate: '2026-02-01',
    });
  });

  it('reads an issue date only from a unique section that covers it', () => {
    const uniqueData = '0WM6225';
    const variable = conditionalVariable(uniqueData);
    expect(variable).toBe('>5070WM622500');
    expect(variable.length).toBe(0x0d);
    const raw =
      header(1) +
      legBlock({
        pnr: 'ABC123',
        from: 'JFK',
        to: 'LAX',
        carrier: 'AA',
        flight: '1234',
        julian: '032',
        compartment: 'Y',
        seat: '014A',
        sequence: '0042',
        status: '1',
        variable,
      }) +
      '^160NOTACHECKSUM';

    const pass = mustDecode(raw);
    expect(pass.issueDate).toEqual({ yearDigit: 6, julianDay: 225 });
    expect(pass.security).toBe('^160NOTACHECKSUM');
    expect(mapBcbpLegToFormFields(pass, 0, REFERENCE)?.departureDate).toBe(
      '2026-02-01',
    );
  });

  it('maps only the selected leg of a two-leg pass', () => {
    const raw =
      header(2) +
      legBlock({
        pnr: 'ABC123',
        from: 'JFK',
        to: 'LAX',
        carrier: 'AA',
        flight: '1234',
        julian: '032',
        compartment: 'Y',
        seat: '014A',
        sequence: '0001',
        status: '1',
      }) +
      legBlock({
        pnr: 'XYZ789',
        from: 'LAX',
        to: 'SFO',
        carrier: 'UA',
        flight: '0567B',
        julian: '033',
        compartment: 'C',
        seat: '001A',
        sequence: '0002',
        status: '1',
      });

    const pass = mustDecode(raw);
    expect(pass.legCount).toBe(2);
    expect(pass.legs.map((leg) => leg.variableSize)).toEqual([0, 0]);
    expect(pass.issueDate).toBeNull();

    expect(mapBcbpLegToFormFields(pass, 0, REFERENCE)).toMatchObject({
      fromIata: 'JFK',
      toIata: 'LAX',
      airlineIata: 'AA',
      flightNumber: '1234',
      departureDate: '2026-02-01',
    });
    expect(mapBcbpLegToFormFields(pass, 1, REFERENCE)).toMatchObject({
      fromIata: 'LAX',
      toIata: 'SFO',
      airlineIata: 'UA',
      flightNumber: '567B',
      seatNumber: '1A',
      seatClass: 'business',
      departureDate: '2026-02-02',
    });
    expect(mapBcbpLegToFormFields(pass, 2, REFERENCE)).toBeNull();
    expect(mapBcbpLegToFormFields(pass, -1, REFERENCE)).toBeNull();
  });

  it('keeps the second leg aligned after the first variable section', () => {
    const raw =
      header(2) +
      legBlock({
        pnr: 'ABC123',
        from: 'JFK',
        to: 'LAX',
        carrier: 'AA',
        flight: '1234',
        julian: '032',
        compartment: 'Y',
        seat: '014A',
        sequence: '0001',
        status: '1',
        variable: conditionalVariable('0WM6225'),
      }) +
      legBlock({
        pnr: 'XYZ789',
        from: 'LAX',
        to: 'SFO',
        carrier: 'UA',
        flight: '200',
        julian: '040',
        compartment: 'Y',
        seat: '012C',
        sequence: '0002',
        status: '1',
      });

    const pass = mustDecode(raw);
    expect(pass.issueDate).toEqual({ yearDigit: 6, julianDay: 225 });
    expect(pass.legs[1]).toMatchObject({
      pnr: 'XYZ789',
      from: 'LAX',
      to: 'SFO',
      operatingCarrier: 'UA',
      flightNumberRaw: '200  ',
      julianDay: 40,
    });
  });

  it('does not invent an issue date when the unique section is too short', () => {
    const variable = conditionalVariable('0W');
    expect(variable.slice(2, 4)).toBe('02');
    const raw =
      header(1) +
      legBlock({
        pnr: 'ABC123',
        from: 'JFK',
        to: 'LAX',
        carrier: 'AA',
        flight: '0123',
        julian: '032',
        compartment: 'Y',
        seat: '014A',
        sequence: '0042',
        status: '1',
        variable,
      });

    const pass = mustDecode(raw);
    expect(pass.issueDate).toBeNull();
    expect(mapBcbpLegToFormFields(pass, 0, REFERENCE)).toMatchObject({
      flightNumber: '123',
      departureDate: '2026-02-01',
    });
  });

  it('does not produce form fields when decode fails', () => {
    const samples = [`S${CANONICAL.slice(1)}`, CANONICAL.slice(0, 59)];
    for (const raw of samples) {
      const decoded = decodeBcbp(raw);
      expect(decoded).toEqual({ ok: false, error: expect.any(String) });
      expect(formFieldsForScan(raw, REFERENCE)).toBeNull();
    }
  });

  it('rejects a bad format, leg count, julian day, hex size, or overrun', () => {
    const rejected = [
      ` ${CANONICAL}`,
      `M0${CANONICAL.slice(2)}`,
      `M5${CANONICAL.slice(2)}`,
      `M4${CANONICAL.slice(2)}`,
      CANONICAL.replace('032', '000'),
      CANONICAL.replace('032', '367'),
      CANONICAL.replace('032', '03A'),
      `${CANONICAL.slice(0, -2)}0G`,
      `${CANONICAL.slice(0, -2)}01`,
      `${header(1)}${legBlock({
        pnr: 'ABC123',
        from: 'JFK',
        to: 'LAX',
        carrier: 'AA',
        flight: '1234',
        julian: '032',
        compartment: 'Y',
        seat: '014A',
        sequence: '0042',
        status: '1',
        variable: '>5GG0WM622500',
      })}`,
    ];

    for (const raw of rejected) {
      expect(decodeBcbp(raw).ok).toBe(false);
    }
  });

  it('does not let a declared variable size consume the security tail', () => {
    const filler = 'A'.repeat(77);
    const raw =
      header(1) +
      legBlock({
        pnr: 'ABC123',
        from: 'JFK',
        to: 'LAX',
        carrier: 'AA',
        flight: '1234',
        julian: '032',
        compartment: 'Y',
        seat: '014A',
        sequence: '0042',
        status: '1',
        variable: filler,
      }) +
      '^SEC';

    const pass = mustDecode(raw);
    expect(pass.legs[0]?.variableSize).toBe(77);
    expect(pass.issueDate).toBeNull();
    expect(pass.security).toBe('^SEC');
  });

  it('decodes the IATA resolution 792 conditional samples without trimming them', () => {
    const single =
      'M1DESMARAIS/LUC       EAB12C3 YULFRAAC 0834 326J003A0027 167>5321WW1325BAC 0014123456002001412346700100141234789012A0141234567890 1AC AC 1234567890123    4PCYLX58Z^108ABCDEFGH';
    const multi =
      'M2DESMARAIS/LUC       EAB12C3 YULFRAAC 0834 326J003A0027 167>5321WW1325BAC 0014123456002001412346700100141234789012A0141234567890 1AC AC 1234567890123    4PCYLX58ZDEF456 FRAGVALH 3664 327C012C0002 12E2A0140987654321 1AC AC 1234567890123    3PCNWQ^108ABCDEFGH';
    const issued =
      'M1DOE/JOHN            EXXX007 TXLBRUSN 2588 034Y023D0999 35D>5181WM7034BSN              2A08200000000000 SN LH 123456789012345      *30600000K0902       ';
    const blankIssue =
      'M1DOE/JOHN            EXXX007 LISLCGTP 1080 204Y002D0003 35C>2180      B1A              2904712345678900                           *306      09     BRND';

    const singlePass = mustDecode(single);
    expect(singlePass.issueDate).toEqual({ yearDigit: 1, julianDay: 325 });
    expect(singlePass.security).toBe('^108ABCDEFGH');
    expect(singlePass.legs[0]).toMatchObject({
      from: 'YUL',
      to: 'FRA',
      operatingCarrier: 'AC',
      flightNumberRaw: '0834 ',
      julianDay: 326,
      compartment: 'J',
      seatRaw: '003A',
      variableSize: 0x67,
    });

    const multiPass = mustDecode(multi);
    expect(multiPass.legs).toHaveLength(2);
    expect(multiPass.legs[1]).toMatchObject({
      pnr: 'DEF456',
      from: 'FRA',
      to: 'GVA',
      flightNumberRaw: '3664 ',
      julianDay: 327,
      variableSize: 0x2e,
    });
    expect(multiPass.security).toBe('^108ABCDEFGH');

    const issuedPass = mustDecode(issued);
    expect(issuedPass.issueDate).toEqual({ yearDigit: 7, julianDay: 34 });
    expect(issuedPass.security).toBeNull();
    expect(
      mapBcbpLegToFormFields(issuedPass, 0, new Date('2018-04-02T00:00:00Z'))
        ?.departureDate,
    ).toBe('2017-02-03');

    expect(mustDecode(blankIssue).issueDate).toBeNull();
  });
});
