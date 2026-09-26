import postgres from 'postgres';

// POSTGRES_URL is the Supavisor transaction-mode pooler connection string
// (port 6543) that the Vercel↔Supabase Marketplace integration injects.
// Transaction mode doesn't support prepared statements, so they're off.
export const sql = postgres(process.env.POSTGRES_URL, { prepare: false });

// Short random ids, the kind every row in this database uses.
export const uid = () => Math.random().toString(36).slice(2, 9);
