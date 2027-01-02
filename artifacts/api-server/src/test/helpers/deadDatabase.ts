/**
 * The FIRST import of a unit test in which the server builds its own database client. `pnpm test`
 * names a dead address for the whole suite. A test that is started alone takes what the shell
 * names, and on Replit that is production. Not a test file.
 */
process.env["SUPABASE_URL"] = "http://127.0.0.1:9";
process.env["SUPABASE_SERVICE_ROLE_KEY"] = "dummy";
export {};
