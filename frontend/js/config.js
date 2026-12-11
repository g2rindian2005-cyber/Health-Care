/* ════════════════════════════════════════════════════════════════════
   HealthCare — Supabase connection settings

   Values from Supabase Dashboard → Project Settings → API:
     SUPABASE_URL      = "Project URL"
     SUPABASE_ANON_KEY = "anon public" / publishable key

   The anon/publishable key is safe to use in browser code because
   Row Level Security (RLS) protects the data.
   NEVER paste the service_role/secret key or any SMTP password here.
   ════════════════════════════════════════════════════════════════════ */
window.HMS_CONFIG = {
  SUPABASE_URL: "https://npwnvgawzkrbbzqyqpju.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_YJ57josH09FySLi1jUD-AA_2GNP5bOR"
};
