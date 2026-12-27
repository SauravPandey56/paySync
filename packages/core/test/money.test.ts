import { describe, expect, it } from "vitest";
import { money as display } from "../../../apps/web/src/lib/format.js";
import { csvCell, currencyExponent, decimalToMinor, minorToDecimal, parseCurrency, parseImport, rescaleMinor } from "../src/index.js";

describe("money", () => {
  it("converts decimals without floating point error", () => {
    // 1.15 * 100 is 114.99999999999999 as a float.
    expect(decimalToMinor("1.15", "INR")).toBe(115n);
    expect(decimalToMinor("90071992547409.93", "INR")).toBe(9007199254740993n);
    expect(decimalToMinor("-0.05", "INR")).toBe(-5n);
  });
  it("respects currency exponents", () => {
    expect(decimalToMinor("500", "JPY")).toBe(500n);
    expect(decimalToMinor("1.234", "KWD")).toBe(1234n);
    expect(decimalToMinor("10.00", "JPY")).toBe(10n);
    expect(() => decimalToMinor("10.5", "JPY")).toThrow(/decimal places/);
    expect(() => decimalToMinor("1.005", "INR")).toThrow(/decimal places/);
  });
  it.each(["", "abc", "1,000.00", "1e5", "1.", ".5", "NaN", "0x10"])("rejects %j", (value) => {
    expect(() => decimalToMinor(value, "INR")).toThrow();
  });
  it("round-trips", () => {
    for (const [value, currency] of [["0.05", "INR"], ["-12.30", "USD"], ["7", "JPY"], ["0.001", "BHD"]] as const) {
      expect(minorToDecimal(decimalToMinor(value, currency), currency)).toBe(value);
    }
  });
  it("rescales provider exponents and refuses to lose value", () => {
    expect(rescaleMinor(500n, 2, "ISK")).toBe(5n);
    expect(() => rescaleMinor(550n, 2, "ISK")).toThrow();
    expect(rescaleMinor(5n, 0, "IDR")).toBe(500n);
  });
  it("validates currency codes", () => {
    expect(parseCurrency("inr")).toBe("INR");
    expect(currencyExponent("INR")).toBe(2);
    expect(() => parseCurrency("ZZZ")).toThrow();
  });
  it("neutralises spreadsheet formulas but keeps negative numbers", () => {
    expect(csvCell("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
    expect(csvCell("-12.50")).toBe("-12.50");
    expect(csvCell('a,"b"')).toBe('"a,""b"""');
  });
});

it("shows the amount that is stored, also where Intl would drop the minor unit", () => {
  const digits = (minor: number, currency: string) => display(minor, currency).replace(/[^\d.,]/g, "");
  expect(digits(12_990_000, "INR")).toBe("1,29,900.00");
  for (const [minor, currency, text] of [[500, "JPY", "500"], [1234, "KWD", "1.234"], [150_000, "IDR", "1,500.00"], [150_000, "HUF", "1,500.00"]] as const) expect(digits(minor, currency)).toBe(text);
});

describe("Indian files", () => {
  const read = (amount: string, date: string, timeZone = "Asia/Kolkata", currency = "INR") => {
    const { issues, data } = parseImport("SETTLEMENTS", `settlement_id,type,reference,amount,fee,tax,currency,settled_at\nsetl_1,payment,pay_1,"${amount}",25.00,4.50,${currency},${date}\n`, timeZone);
    const report = data.kind === "SETTLEMENTS" ? data.rows[0] : undefined;
    return issues[0]?.column ?? [report?.items[0]?.amountMinor, report?.settlement.settledAt];
  };
  it("reads lakh grouping and day-first dates in India time", () => {
    for (const date of ["2026-12-26", "26/12/2026", "26-12-2026"]) expect(read("1,29,900.00", date)).toEqual(["12990000", "2026-12-25T18:30:00.000Z"]);
    expect(read("129,900.50", "03/04/2026 23:45:10", "Asia/Calcutta")).toEqual(["12990050", "2026-04-03T18:15:10.000Z"]);
  });
  it("refuses what it would have to guess", () => {
    for (const amount of ["12,50", "1,2,3", "1,29,90.00", "1.299,00"]) expect(read(amount, "2026-12-26")).toBe("amount");
    expect(read("1,299", "2026-12-26", "Asia/Kolkata", "KWD")).toBe("amount");
    for (const date of ["12/26/2026", "31/02/2026", "26/12/26"]) expect(read("1.00", date)).toBe("settled_at");
    expect(read("1.00", "03/04/2026", "America/New_York")).toBe("settled_at");
  });
});
