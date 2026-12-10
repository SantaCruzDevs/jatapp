/**
 * Pure date-range resolver for America/La_Paz (UTC-4, no DST).
 * Produces half-open UTC ISO boundaries [startIso, endExclusiveIso) for
 * server-side PostgreSQL filtering without timezone drift.
 */

export type RideHistoryPeriod =
  | 'all'
  | 'day'
  | 'month'
  | 'current_month'
  | 'semester'
  | 'year'
  | 'range';

export interface RideDateFilterInput {
  period?: string | null;
  date?: string | null; // YYYY-MM-DD (for period='day')
  month?: string | null; // YYYY-MM (for period='month')
  year?: string | number | null; // YYYY (for period='year' | 'semester')
  semester?: string | number | null; // 1 | 2 (for period='semester')
  from?: string | null; // YYYY-MM-DD (for period='range')
  to?: string | null; // YYYY-MM-DD (for period='range')
}

export interface UtcDateRange {
  startIso: string;
  endExclusiveIso: string;
}

const LA_PAZ_OFFSET_HOURS = 4; // UTC-4 fixed (Bolivia has no DST)

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function isValidCalendarYmd(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    return false;
  }
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const probe = new Date(Date.UTC(year, month - 1, day));
  return (
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() === month - 1 &&
    probe.getUTCDate() === day
  );
}

function parseYmd(value: string | null | undefined, fieldName: string): { year: number; month: number; day: number } {
  const raw = typeof value === 'string' ? value.trim() : '';
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (!match) {
    throw new Error(`Formato de ${fieldName} inválido (se requiere YYYY-MM-DD).`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!isValidCalendarYmd(year, month, day)) {
    throw new Error(`Fecha calendario inválida en ${fieldName}.`);
  }
  return { year, month, day };
}

function parseYearMonth(value: string | null | undefined): { year: number; month: number } {
  const raw = typeof value === 'string' ? value.trim() : '';
  const match = /^(\d{4})-(\d{2})$/.exec(raw);
  if (!match) {
    throw new Error('Formato de mes inválido (se requiere YYYY-MM).');
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (!isValidCalendarYmd(year, month, 1)) {
    throw new Error('Mes inválido.');
  }
  return { year, month };
}

function parseYear(value: string | number | null | undefined): number {
  const raw = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : '';
  if (!/^\d{4}$/.test(raw)) {
    throw new Error('Formato de año inválido (se requiere YYYY).');
  }
  const year = Number(raw);
  if (year < 2000 || year > 2100) {
    throw new Error('Año fuera de rango permitido (2000-2100).');
  }
  return year;
}

/**
 * Converts a local midnight (00:00:00) in America/La_Paz (UTC-4) to a UTC ISO string.
 */
function laPazMidnightToUtcIso(year: number, month: number, day: number): string {
  const utcMs = Date.UTC(year, month - 1, day, LA_PAZ_OFFSET_HOURS, 0, 0, 0);
  return new Date(utcMs).toISOString();
}

function addDaysYmd(year: number, month: number, day: number, deltaDays: number): { year: number; month: number; day: number } {
  const d = new Date(Date.UTC(year, month - 1, day + deltaDays));
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
  };
}

export function getCurrentLaPazDateParts(now: Date = new Date()): {
  year: number;
  month: number;
  day: number;
  ymd: string;
  ym: string;
  semester: 1 | 2;
} {
  const shifted = new Date(now.getTime() - LA_PAZ_OFFSET_HOURS * 60 * 60 * 1000);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth() + 1;
  const day = shifted.getUTCDate();
  return {
    year,
    month,
    day,
    ymd: `${year}-${pad2(month)}-${pad2(day)}`,
    ym: `${year}-${pad2(month)}`,
    semester: month <= 6 ? 1 : 2,
  };
}

export function resolveLaPazDateRange(
  input: RideDateFilterInput,
  now: Date = new Date()
): UtcDateRange | null {
  const periodRaw = typeof input.period === 'string' && input.period.trim() !== '' ? input.period.trim() : 'all';

  switch (periodRaw) {
    case 'all':
      return null;

    case 'day': {
      const { year, month, day } = parseYmd(input.date, 'fecha');
      const next = addDaysYmd(year, month, day, 1);
      return {
        startIso: laPazMidnightToUtcIso(year, month, day),
        endExclusiveIso: laPazMidnightToUtcIso(next.year, next.month, next.day),
      };
    }

    case 'current_month': {
      const { year, month } = getCurrentLaPazDateParts(now);
      const nextYear = month === 12 ? year + 1 : year;
      const nextMonth = month === 12 ? 1 : month + 1;
      return {
        startIso: laPazMidnightToUtcIso(year, month, 1),
        endExclusiveIso: laPazMidnightToUtcIso(nextYear, nextMonth, 1),
      };
    }

    case 'month': {
      const { year, month } = parseYearMonth(input.month);
      const nextYear = month === 12 ? year + 1 : year;
      const nextMonth = month === 12 ? 1 : month + 1;
      return {
        startIso: laPazMidnightToUtcIso(year, month, 1),
        endExclusiveIso: laPazMidnightToUtcIso(nextYear, nextMonth, 1),
      };
    }

    case 'semester': {
      const year = parseYear(input.year);
      const semRaw = typeof input.semester === 'number' ? String(input.semester) : typeof input.semester === 'string' ? input.semester.trim() : '';
      if (semRaw !== '1' && semRaw !== '2') {
        throw new Error('Semestre inválido (debe ser 1 o 2).');
      }
      if (semRaw === '1') {
        return {
          startIso: laPazMidnightToUtcIso(year, 1, 1),
          endExclusiveIso: laPazMidnightToUtcIso(year, 7, 1),
        };
      }
      return {
        startIso: laPazMidnightToUtcIso(year, 7, 1),
        endExclusiveIso: laPazMidnightToUtcIso(year + 1, 1, 1),
      };
    }

    case 'year': {
      const year = parseYear(input.year);
      return {
        startIso: laPazMidnightToUtcIso(year, 1, 1),
        endExclusiveIso: laPazMidnightToUtcIso(year + 1, 1, 1),
      };
    }

    case 'range': {
      const start = parseYmd(input.from, 'fecha inicial');
      const end = parseYmd(input.to, 'fecha final');
      const startMs = Date.UTC(start.year, start.month - 1, start.day);
      const endMs = Date.UTC(end.year, end.month - 1, end.day);
      if (startMs > endMs) {
        throw new Error('La fecha inicial no puede ser posterior a la fecha final.');
      }
      const next = addDaysYmd(end.year, end.month, end.day, 1);
      return {
        startIso: laPazMidnightToUtcIso(start.year, start.month, start.day),
        endExclusiveIso: laPazMidnightToUtcIso(next.year, next.month, next.day),
      };
    }

    default:
      throw new Error(`Tipo de período temporal no soportado: ${periodRaw}`);
  }
}
