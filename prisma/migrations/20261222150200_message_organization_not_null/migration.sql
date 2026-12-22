-- In steps, so the scan of the whole table does not block reads and writes: SET NOT NULL
-- skips its own scan when a validated check already proves it.
BEGIN;
ALTER TABLE "Message" ADD CONSTRAINT "Message_organizationId_not_null" CHECK ("organizationId" IS NOT NULL) NOT VALID;
COMMIT;
BEGIN;
ALTER TABLE "Message" VALIDATE CONSTRAINT "Message_organizationId_not_null";
COMMIT;
BEGIN;
ALTER TABLE "Message" ALTER COLUMN "organizationId" SET NOT NULL;
ALTER TABLE "Message" DROP CONSTRAINT "Message_organizationId_not_null";
COMMIT;
