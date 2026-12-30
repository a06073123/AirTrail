export type BcbpIssueDate = {
  yearDigit: number;
  julianDay: number;
};

export type BcbpLeg = {
  pnr: string;
  from: string;
  to: string;
  operatingCarrier: string;
  /** Five-character field, including a trailing pad space or operational suffix. */
  flightNumberRaw: string;
  julianDay: number;
  compartment: string;
  /** Four-character field, including pad characters. */
  seatRaw: string;
  checkInSequence: string;
  passengerStatus: string;
  variableSize: number;
};

export type BcbpPass = {
  formatCode: 'M';
  legCount: number;
  passengerName: string;
  electronicTicket: string;
  legs: BcbpLeg[];
  issueDate: BcbpIssueDate | null;
  security: string | null;
};

export type BcbpDecodeResult =
  { ok: true; value: BcbpPass } | { ok: false; error: string };

const MANDATORY_UNIQUE_LENGTH = 23;
const LEG_MANDATORY_LENGTH = 37;
const MIN_PASS_LENGTH = MANDATORY_UNIQUE_LENGTH + LEG_MANDATORY_LENGTH;

const HEX_SIZE = /^[0-9A-Fa-f]{2}$/;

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

const parseIssueDateField = (field: string): BcbpIssueDate | null => {
  if (!/^[0-9]\d{3}$/.test(field)) return null;
  const yearChar = field[0];
  if (yearChar === undefined) return null;
  const julianDay = Number(field.slice(1));
  if (julianDay < 1 || julianDay > 366) return null;
  return { yearDigit: Number(yearChar), julianDay };
};

type ConditionalRead =
  { ok: true; issueDate: BcbpIssueDate | null } | { ok: false; error: string };

/**
 * Issue date lives in the first leg's conditional unique section.
 * A short or truncated unique section leaves it absent.
 */
const readFirstLegConditional = (variable: string): ConditionalRead => {
  if (variable.length === 0 || variable[0] !== '>') {
    return { ok: true, issueDate: null };
  }
  if (variable.length < 4) {
    return { ok: true, issueDate: null };
  }

  const uniqueSize = parseHexSize(variable.slice(2, 4));
  if (uniqueSize === null) {
    return fail('Unique section size is not 2 hex digits');
  }

  const uniqueEnd = Math.min(variable.length, 4 + uniqueSize);
  const uniqueData = variable.slice(4, uniqueEnd);
  const issueDate =
    uniqueSize >= 7 && uniqueData.length >= 7
      ? parseIssueDateField(uniqueData.slice(3, 7))
      : null;

  const repeatedAt = 4 + uniqueSize;
  if (
    repeatedAt < variable.length &&
    parseHexSize(variable.slice(repeatedAt, repeatedAt + 2)) === null
  ) {
    return fail('Repeated section size is not 2 hex digits');
  }

  return { ok: true, issueDate };
};

const readLaterLegConditional = (variable: string): ConditionalRead => {
  if (variable.length === 0 || parseHexSize(variable.slice(0, 2)) !== null) {
    return { ok: true, issueDate: null };
  }
  return fail('Repeated section size is not 2 hex digits');
};

export function decodeBcbp(raw: string): BcbpDecodeResult {
  // Field padding is significant, so the raw string is sliced before any trim.
  if (raw[0] !== 'M') {
    return fail('Format code is not M');
  }

  const legCountRaw = raw[1];
  if (legCountRaw === undefined || !/^[1-4]$/.test(legCountRaw)) {
    return fail('Leg count is not an integer from 1 to 4');
  }
  const legCount = Number(legCountRaw);
  const mandatoryLength =
    MANDATORY_UNIQUE_LENGTH + LEG_MANDATORY_LENGTH * legCount;
  if (raw.length < MIN_PASS_LENGTH || raw.length < mandatoryLength) {
    return fail('Mandatory sections do not fit');
  }

  const passengerName = raw.slice(2, 22).trim();
  const electronicTicket = raw.slice(22, 23).trim();
  const legs: BcbpLeg[] = [];
  let issueDate: BcbpIssueDate | null = null;
  let offset = MANDATORY_UNIQUE_LENGTH;

  for (let legIndex = 0; legIndex < legCount; legIndex += 1) {
    if (offset + LEG_MANDATORY_LENGTH > raw.length) {
      return fail('Mandatory sections do not fit');
    }

    const legRaw = raw.slice(offset, offset + LEG_MANDATORY_LENGTH);
    offset += LEG_MANDATORY_LENGTH;

    const variableSize = parseHexSize(legRaw.slice(35, 37));
    if (variableSize === null) {
      return fail('Variable section size is not 2 hex digits');
    }
    const julianDay = parseJulianDay(legRaw.slice(21, 24));
    if (julianDay === null) {
      return fail('Julian day is not 3 digits in 001-366');
    }
    if (offset + variableSize > raw.length) {
      return fail('Variable section extends past the end of the string');
    }

    const variable = raw.slice(offset, offset + variableSize);
    offset += variableSize;

    const conditional =
      legIndex === 0
        ? readFirstLegConditional(variable)
        : readLaterLegConditional(variable);
    if (!conditional.ok) return conditional;
    if (legIndex === 0) issueDate = conditional.issueDate;

    legs.push({
      pnr: legRaw.slice(0, 7).trim(),
      from: legRaw.slice(7, 10).trim(),
      to: legRaw.slice(10, 13).trim(),
      operatingCarrier: legRaw.slice(13, 16).trim(),
      flightNumberRaw: legRaw.slice(16, 21),
      julianDay,
      compartment: legRaw.slice(24, 25).trim(),
      seatRaw: legRaw.slice(25, 29),
      checkInSequence: legRaw.slice(29, 34).trim(),
      passengerStatus: legRaw.slice(34, 35).trim(),
      variableSize,
    });
  }

  const security =
    offset < raw.length && raw[offset] === '^' ? raw.slice(offset) : null;

  return {
    ok: true,
    value: {
      formatCode: 'M',
      legCount,
      passengerName,
      electronicTicket,
      legs,
      issueDate,
      security,
    },
  };
}
