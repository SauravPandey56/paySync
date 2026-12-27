import type { Db } from "@paysync/database";
import { z } from "zod";

export const platformSettingsSchema = z.object({ signupsEnabled: z.boolean(), statusMessage: z.string().trim().max(300) });
export type PlatformSettings = z.infer<typeof platformSettingsSchema>;
const DEFAULTS: PlatformSettings = { signupsEnabled: true, statusMessage: "" };

export async function platformSettings(db: Db): Promise<PlatformSettings> {
  const rows = await db.platformSetting.findMany();
  const parsed = platformSettingsSchema.partial().safeParse(Object.fromEntries(rows.map((row) => [row.key, row.value])));
  return { ...DEFAULTS, ...(parsed.success ? parsed.data : {}) };
}
export const signupsEnabled = async (db: Db) => (await platformSettings(db)).signupsEnabled;
