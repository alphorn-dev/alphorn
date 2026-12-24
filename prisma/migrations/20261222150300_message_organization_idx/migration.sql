-- Not CONCURRENTLY: it waits for every older snapshot, and a second instance waiting for Prisma's
-- migration lock holds one, so the two deadlock and the migration stays failed. New messages wait
-- while the index is built.
CREATE INDEX "Message_organizationId_createdAt_idx" ON "Message"("organizationId", "createdAt");
