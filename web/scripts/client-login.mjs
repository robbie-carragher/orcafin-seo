// Create or reset a client's dashboard password. Prints the new password once; only its hash is stored.
// Usage (from the web folder):  node scripts/client-login.mjs art-one
//        remove a login:          node scripts/client-login.mjs art-one --remove
import path from "node:path";
import { randomBytes, scryptSync } from "node:crypto";
import { config } from "dotenv";
import pg from "pg";

config({ path: path.resolve(process.cwd(), "../.env") });
const [slug, flag] = process.argv.slice(2);
if (!slug) { console.error("Usage: node scripts/client-login.mjs <client-slug> [--remove]"); process.exit(1); }

const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
try {
  const { rows } = await db.query("select id, name from clients where slug = $1", [slug]);
  if (!rows.length) {
    const all = await db.query("select slug from clients order by slug");
    throw new Error(`No client with slug "${slug}". Slugs: ${all.rows.map((r) => r.slug).join(", ")}`);
  }
  const client = rows[0];
  if (flag === "--remove") {
    await db.query("delete from client_logins where client_id = $1", [client.id]);
    console.log(`Removed the login for ${client.name}. Their current sessions end within 30 days at most; change AUTH_SECRET to end them now.`);
  } else {
    // 4 groups of 5 from an unambiguous alphabet: easy to read aloud, ~100 bits.
    const abc = "abcdefghjkmnpqrstuvwxyz23456789";
    const bytes = randomBytes(20);
    const pw = Array.from(bytes, (b) => abc[b % abc.length]).join("").match(/.{5}/g).join("-");
    const salt = randomBytes(16);
    const hash = `scrypt$${salt.toString("hex")}$${scryptSync(pw, salt, 32).toString("hex")}`;
    await db.query(
      `insert into client_logins (client_id, password_hash) values ($1, $2)
       on conflict (client_id) do update set password_hash = excluded.password_hash, created_at = now(), last_login_at = null`,
      [client.id, hash]);
    console.log(`Login set for ${client.name}.\nPassword (shown once, not stored): ${pw}`);
  }
} finally {
  await db.end();
}
