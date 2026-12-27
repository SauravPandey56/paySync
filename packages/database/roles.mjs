// Runs after the migrations. Creates or updates the restricted database users named in DATABASE_URL and
// BACKUP_DATABASE_URL, so the applications cannot change the schema or rewrite history, and backups can only read.
// Does nothing when MIGRATE_DATABASE_URL is not set: everything then uses the one user in DATABASE_URL.
import pg from "pg";

const { MIGRATE_DATABASE_URL, DATABASE_URL, BACKUP_DATABASE_URL } = process.env;
const HISTORY = ["AuditLog", "FinancialRecord"];

if (MIGRATE_DATABASE_URL) {
  const owner = new pg.Client({ connectionString: MIGRATE_DATABASE_URL });
  await owner.connect();
  const database = pg.escapeIdentifier((await owner.query("SELECT current_database() AS name")).rows[0].name);

  const login = async (setting, url) => {
    const { username, password } = new URL(url);
    const [name, secret] = [decodeURIComponent(username), decodeURIComponent(password)];
    if (!name || !secret) throw new Error(`${setting} needs a user and a password`);
    if (name === owner.user) throw new Error(`${setting} must use another user than MIGRATE_DATABASE_URL`);
    const role = pg.escapeIdentifier(name);
    const { rowCount } = await owner.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [name]);
    await owner.query(`${rowCount ? "ALTER" : "CREATE"} ROLE ${role} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD ${pg.escapeLiteral(secret)}`);
    await owner.query(`GRANT CONNECT ON DATABASE ${database} TO ${role}`);
    return role;
  };

  await owner.query("BEGIN");
  if (!DATABASE_URL) throw new Error("DATABASE_URL is required");
  const app = await login("DATABASE_URL", DATABASE_URL);
  await owner.query(`GRANT USAGE ON SCHEMA public TO ${app}`);
  await owner.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${app}`);
  await owner.query(`GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO ${app}`);
  await owner.query(`REVOKE UPDATE, DELETE ON ${HISTORY.map(pg.escapeIdentifier).join(", ")} FROM ${app}`);
  await owner.query(`REVOKE INSERT, UPDATE, DELETE ON "_prisma_migrations" FROM ${app}`);
  if (BACKUP_DATABASE_URL) await owner.query(`GRANT pg_read_all_data TO ${await login("BACKUP_DATABASE_URL", BACKUP_DATABASE_URL)}`);
  await owner.query("COMMIT");
  await owner.end();
  console.info("Database users are up to date");
}
