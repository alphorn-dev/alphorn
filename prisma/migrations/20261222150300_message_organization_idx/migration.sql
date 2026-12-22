-- Keep this the only statement of the file: CONCURRENTLY does not run in a transaction.
CREATE INDEX CONCURRENTLY "Message_organizationId_createdAt_idx" ON "Message"("organizationId", "createdAt");
