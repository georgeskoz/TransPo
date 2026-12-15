-- Test drivers: a super admin can approve a driver without the document review ("Approve anyway (test driver)"),
-- to try rides end to end. A test driver gets the market's permits for dispatch without verified documents and
-- is not added to the CTQ register. Approving a driver the normal way clears the flag.
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS test_driver BOOLEAN NOT NULL DEFAULT false;
