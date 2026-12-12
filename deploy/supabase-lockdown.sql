-- Run once in the Supabase SQL Editor of the TransPo project, before the first `transpo start`.
--
-- Supabase publishes every table in the public schema through its Data API (REST/GraphQL) to the
-- "anon" and "authenticated" roles. TransPo does not use that API: only our own API server reads the
-- database, as the postgres user. So nobody else gets in, even with the project's public anon key.
-- The real guard is turning the Data API off (at project creation untick "Enable Data API", or
-- Project Settings > Data API): then anon/authenticated are unreachable from outside. These revokes are a
-- second layer; grants Supabase itself made (grantor supabase_admin) stay, which is fine with the API off.

REVOKE USAGE ON SCHEMA public FROM anon, authenticated;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM anon, authenticated;

-- PostGIS (TransPo's first migration also asks for it; enabling it here avoids a permissions surprise).
CREATE EXTENSION IF NOT EXISTS postgis;

