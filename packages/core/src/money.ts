const ZERO_DECIMAL = "BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX UYI VND VUV XAF XOF XPF".split(" ");
const THREE_DECIMAL = "BHD IQD JOD KWD LYD OMR TND".split(" ");

const EXPONENTS = new Map<string, number>([
  ...ZERO_DECIMAL.map((code) => [code, 0] as const),
  ...THREE_DECIMAL.map((code) => [code, 3] as const),
]);
const KNOWN_CURRENCIES = new Set(Intl.supportedValuesOf("currency"));

export class MoneyError extends Error {}

export const isCurrency = (code: string) => KNOWN_CURRENCIES.has(code);

export function parseCurrency(value: string): string {
  const code = value.trim().toUpperCase();
  if (!isCurrency(code)) throw new MoneyError(`Unknown currency "${value}"`);
  return code;
}

/** ISO 4217 minor-unit exponent. */
export function currencyExponent(currency: string): number {
  return EXPONENTS.get(currency) ?? 2;
}

/** Decimal string to integer minor units, without passing through a float. */
export function decimalToMinor(value: string, currency: string): bigint {
  const match = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(value.trim());
  if (!match) throw new MoneyError(`"${value}" is not a decimal amount`);
  const [, sign, whole = "0", fraction = ""] = match;
  const exponent = currencyExponent(currency);
  const significant = fraction.replace(/0+$/, "");
  if (significant.length > exponent) {
    throw new MoneyError(`"${value}" has more decimal places than ${currency} allows`);
  }
  const minor = BigInt(whole + significant.padEnd(exponent, "0"));
  return sign === "-" ? -minor : minor;
}

export function minorToDecimal(minor: bigint, currency: string): string {
  const exponent = currencyExponent(currency);
  const digits = (minor < 0n ? -minor : minor).toString().padStart(exponent + 1, "0");
  const sign = minor < 0n ? "-" : "";
  if (exponent === 0) return sign + digits;
  return `${sign}${digits.slice(0, -exponent)}.${digits.slice(-exponent)}`;
}

/** Converts a provider's integer amount when its exponent differs from ISO 4217. */
export function rescaleMinor(amount: bigint, fromExponent: number, currency: string): bigint {
  const shift = currencyExponent(currency) - fromExponent;
  if (shift >= 0) return amount * 10n ** BigInt(shift);
  const divisor = 10n ** BigInt(-shift);
  if (amount % divisor !== 0n) {
    throw new MoneyError(`${amount} is not a whole ${currency} amount`);
  }
  return amount / divisor;
}

export function formatMoney(minor: bigint, currency: string): string {
  return `${currency} ${minorToDecimal(minor, currency)}`;
}
