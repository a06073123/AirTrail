export type BcbpUniqueConditional = {
  versionMarker: '>';
  version: string;
  /** Two hex characters, as they appear in the barcode. */
  uniqueSize: string;
  passengerDescription?: string;
  checkinSource?: string;
  issuanceSource?: string;
  /** Four characters: year digit plus Julian day, for example `6225`. */
  issueDate?: string;
  documentType?: string;
  issuer?: string;
  bagTag1?: string;
  bagTag2?: string;
  bagTag3?: string;
};

export type BcbpRepeatedConditional = {
  /** Two hex characters, as they appear in the barcode. */
  repeatedSize: string;
  airlineNumeric?: string;
  documentNumber?: string;
  selectee?: string;
  intlDocVerification?: string;
  marketingCarrier?: string;
  ffAirline?: string;
  ffNumber?: string;
  idAdIndicator?: string;
  freeBaggage?: string;
  fastTrack?: string;
};

export type BcbpLeg = {
  pnr: string;
  from: string;
  to: string;
  carrier: string;
  /** Operating flight number with padding removed and leading zeros kept. */
  flightNumber: string;
  /** Three-digit Julian day, exactly as encoded. */
  flightDate: string;
  compartment: string;
  seat: string;
  sequence: string;
  passengerStatus: string;
  /** Two hex characters, as they appear in the barcode. */
  varSize: string;
  conditional: BcbpRepeatedConditional | null;
  airlineUse: string;
};

export type BcbpSecurity = {
  type: string;
  /** Decimal length declared by the two hex digits after the type. */
  length: number;
  data: string;
};

export type BcbpPass = {
  formatCode: 'M';
  legCount: string;
  passengerName: string;
  eTicket: string;
  /** Version digit from the first leg's `>` header, when that header exists. */
  version: string | null;
  conditional: BcbpUniqueConditional | null;
  legs: BcbpLeg[];
  security: BcbpSecurity | null;
};

export type BcbpDecodeResult =
  { ok: true; value: BcbpPass } | { ok: false; error: string };

const MANDATORY_UNIQUE_LENGTH = 23;
const LEG_MANDATORY_LENGTH = 37;
const MIN_PASS_LENGTH = MANDATORY_UNIQUE_LENGTH + LEG_MANDATORY_LENGTH;

const HEX_SIZE = /^[0-9A-Fa-f]{2}$/;

const UNIQUE_FIELDS = [
  ['passengerDescription', 1],
  ['checkinSource', 1],
  ['issuanceSource', 1],
  ['issueDate', 4],
  ['documentType', 1],
  ['issuer', 3],
  ['bagTag1', 13],
  ['bagTag2', 13],
  ['bagTag3', 13],
] as const;

const REPEATED_FIELDS = [
  ['airlineNumeric', 3],
  ['documentNumber', 10],
  ['selectee', 1],
  ['intlDocVerification', 1],
  ['marketingCarrier', 3],
  ['ffAirline', 3],
  ['ffNumber', 16],
  ['idAdIndicator', 1],
  ['freeBaggage', 3],
  ['fastTrack', 1],
] as const;

const fail = (error: string): { ok: false; error: string } => ({
  ok: false,
  error,
});

const parseHexSize = (raw: string): number | null => {
  if (!HEX_SIZE.test(raw)) return null;
  return Number.parseInt(raw, 16);
};

const parseJulianDay = (raw: string): number | null => {
  if (!/^\d{3}$/.test(raw)) return null;
  const day = Number(raw);
  if (day < 1 || day > 366) return null;
  return day;
};

const takeFields = (
  data: string,
  spec: readonly (readonly [string, number])[],
): Record<string, string> => {
  const fields: Record<string, string> = {};
  let cursor = 0;
  for (const [name, width] of spec) {
    if (cursor + width > data.length) break;
    fields[name] = data.slice(cursor, cursor + width).trim();
    cursor += width;
  }
  return fields;
};

type SectionRead =
  | {
      ok: true;
      version: string | null;
      unique: BcbpUniqueConditional | null;
      repeated: BcbpRepeatedConditional | null;
      airlineUse: string;
    }
  | { ok: false; error: string };

const readRepeated = (
  variable: string,
  cursor: number,
):
  | {
      ok: true;
      repeated: BcbpRepeatedConditional | null;
      airlineUse: string;
    }
  | { ok: false; error: string } => {
  if (cursor >= variable.length) {
    return { ok: true, repeated: null, airlineUse: '' };
  }
  if (cursor + 2 > variable.length) {
    return fail('Repeated section size is not 2 hex digits');
  }

  const repeatedSizeHex = variable.slice(cursor, cursor + 2);
  const repeatedSize = parseHexSize(repeatedSizeHex);
  if (repeatedSize === null) {
    return fail('Repeated section size is not 2 hex digits');
  }

  const dataStart = cursor + 2;
  const data = variable.slice(
    dataStart,
    Math.min(variable.length, dataStart + repeatedSize),
  );
  return {
    ok: true,
    repeated: {
      repeatedSize: repeatedSizeHex,
      ...takeFields(data, REPEATED_FIELDS),
    },
    airlineUse: variable.slice(
      Math.min(variable.length, dataStart + repeatedSize),
    ),
  };
};

/**
 * Conditional sections are bounded by their hex sizes. Fields past a short
 * size are absent. Only the first leg carries the `>` unique header.
 */
const readVariable = (variable: string, firstLeg: boolean): SectionRead => {
  let cursor = 0;
  let version: string | null = null;
  let unique: BcbpUniqueConditional | null = null;

  if (firstLeg && variable.startsWith('>')) {
    if (variable.length < 4) {
      return {
        ok: true,
        version: null,
        unique: null,
        repeated: null,
        airlineUse: variable,
      };
    }

    const uniqueSizeHex = variable.slice(2, 4);
    const uniqueSize = parseHexSize(uniqueSizeHex);
    if (uniqueSize === null) {
      return fail('Unique section size is not 2 hex digits');
    }

    const versionChar = variable[1] ?? '';
    const data = variable.slice(4, Math.min(variable.length, 4 + uniqueSize));
    version = versionChar;
    unique = {
      versionMarker: '>',
      version: versionChar,
      uniqueSize: uniqueSizeHex,
      ...takeFields(data, UNIQUE_FIELDS),
    };
    cursor = 4 + uniqueSize;
  }

  const repeated = readRepeated(variable, cursor);
  if (!repeated.ok) return repeated;

  return {
    ok: true,
    version,
    unique,
    repeated: repeated.repeated,
    airlineUse: repeated.airlineUse,
  };
};

const readSecurity = (
  tail: string,
):
  | { ok: true; security: BcbpSecurity | null }
  | { ok: false; error: string } => {
  if (tail.length === 0 || tail[0] !== '^') {
    return { ok: true, security: null };
  }
  if (tail.length < 4) return fail('Security header is incomplete');

  const type = tail[1] ?? '';
  const lengthHex = tail.slice(2, 4);
  const length = parseHexSize(lengthHex);
  if (length === null) return fail('Security length is not 2 hex digits');

  const data = tail.slice(4, 4 + length);
  if (data.length !== length) {
    return fail('Security data is shorter than its length');
  }

  return { ok: true, security: { type, length, data } };
};

export function decodeBcbp(raw: string): BcbpDecodeResult {
  // Field padding is significant, so the raw string is sliced before any trim.
  if (raw[0] !== 'M') {
    return fail('Format code is not M');
  }

  const legCount = raw[1];
  if (legCount === undefined || !/^[1-4]$/.test(legCount)) {
    return fail('Leg count is not an integer from 1 to 4');
  }
  const legCountNumber = Number(legCount);
  const mandatoryLength =
    MANDATORY_UNIQUE_LENGTH + LEG_MANDATORY_LENGTH * legCountNumber;
  if (raw.length < MIN_PASS_LENGTH || raw.length < mandatoryLength) {
    return fail('Mandatory sections do not fit');
  }

  const passengerName = raw.slice(2, 22).trim();
  const eTicket = raw.slice(22, 23).trim();
  const legs: BcbpLeg[] = [];
  let version: string | null = null;
  let unique: BcbpUniqueConditional | null = null;
  let offset = MANDATORY_UNIQUE_LENGTH;

  for (let legIndex = 0; legIndex < legCountNumber; legIndex += 1) {
    if (offset + LEG_MANDATORY_LENGTH > raw.length) {
      return fail('Mandatory sections do not fit');
    }

    const legRaw = raw.slice(offset, offset + LEG_MANDATORY_LENGTH);
    offset += LEG_MANDATORY_LENGTH;

    const varSize = legRaw.slice(35, 37);
    const variableSize = parseHexSize(varSize);
    if (variableSize === null) {
      return fail('Variable section size is not 2 hex digits');
    }
    const flightDate = legRaw.slice(21, 24);
    if (parseJulianDay(flightDate) === null) {
      return fail('Julian day is not 3 digits in 001-366');
    }
    if (offset + variableSize > raw.length) {
      return fail('Variable section extends past the end of the string');
    }

    const variable = raw.slice(offset, offset + variableSize);
    offset += variableSize;

    const section = readVariable(variable, legIndex === 0);
    if (!section.ok) return section;
    if (legIndex === 0) {
      version = section.version;
      unique = section.unique;
    }

    legs.push({
      pnr: legRaw.slice(0, 7).trim(),
      from: legRaw.slice(7, 10).trim(),
      to: legRaw.slice(10, 13).trim(),
      carrier: legRaw.slice(13, 16).trim(),
      flightNumber: legRaw.slice(16, 21).trim(),
      flightDate,
      compartment: legRaw.slice(24, 25).trim(),
      seat: legRaw.slice(25, 29).trim(),
      sequence: legRaw.slice(29, 34).trim(),
      passengerStatus: legRaw.slice(34, 35).trim(),
      varSize,
      conditional: section.repeated,
      airlineUse: section.airlineUse,
    });
  }

  const security = readSecurity(raw.slice(offset));
  if (!security.ok) return security;

  return {
    ok: true,
    value: {
      formatCode: 'M',
      legCount,
      passengerName,
      eTicket,
      version,
      conditional: unique,
      legs,
      security: security.security,
    },
  };
}
