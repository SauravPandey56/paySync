const quote = (value: string) => `"${value.replaceAll('"', '""')}"`;

/** Excel keeps 15 significant digits, so a stored 1299.9900000000001 means 1299.99. */
const exact = (text: string) => (/^-?\d+(\.\d+)?$/.test(text) && text.replace(/\D/g, "").length <= 15 ? text : String(Number(Number(text).toPrecision(15))));

/**
 * Turns the first sheet of an Excel file into CSV here in the browser, so the server never has to
 * unpack an untrusted archive. Other files are returned as they are.
 */
export async function toCsv(file: File): Promise<File> {
  if (/\.xls$/i.test(file.name)) throw new Error("This is the old .xls format. Save it as .xlsx or CSV and try again");
  if (!/\.xlsx$/i.test(file.name)) return file;
  const { readSheet } = await import("read-excel-file/browser");
  const rows = await readSheet(file, { worker: false, parseNumber: exact }).catch(() => { throw new Error("This Excel file could not be read. Check that it opens in Excel and has no password"); });
  const cell = (value: (typeof rows)[number][number]) => {
    if (value === null) return "";
    // Excel dates carry no timezone; without a "Z" they are read in the workspace's.
    return quote(value instanceof Date ? value.toISOString().slice(0, 19) : String(value));
  };
  const lines = rows.filter((row) => row.some((value) => value !== null)).map((row) => row.map(cell).join(","));
  return new File([lines.join("\n")], file.name, { type: "text/csv" });
}
