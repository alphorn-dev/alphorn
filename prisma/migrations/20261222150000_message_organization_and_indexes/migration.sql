-- The project of a message, so its newest messages can be read from an index. Filled for
-- existing rows by the next migration, required by the one after it.
ALTER TABLE "Message" ADD COLUMN "organizationId" TEXT;

-- Instances of the previous version keep inserting without the column during a rolling upgrade.
CREATE FUNCTION alphorn_message_organization() RETURNS trigger AS $$
BEGIN
  SELECT "organizationId" INTO NEW."organizationId" FROM "Webhook" WHERE "id" = NEW."webhookId";
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER alphorn_message_organization
  BEFORE INSERT ON "Message"
  FOR EACH ROW WHEN (NEW."organizationId" IS NULL)
  EXECUTE FUNCTION alphorn_message_organization();

-- Never used: Prisma sends the status as a cast parameter, which cannot match the index condition.
DROP INDEX "Delivery_pending_sweep_idx";

-- CreateIndex
CREATE INDEX "WebhookChannel_channelId_idx" ON "WebhookChannel"("channelId");

-- CreateIndex
CREATE INDEX "InviteLink_organizationId_idx" ON "InviteLink"("organizationId");

-- CreateIndex
CREATE INDEX "InviteLink_usedByUserId_idx" ON "InviteLink"("usedByUserId");

-- CreateIndex
CREATE INDEX "InviteLink_createdByUserId_idx" ON "InviteLink"("createdByUserId");

-- CreateIndex
CREATE INDEX "AuditLog_actorUserId_idx" ON "AuditLog"("actorUserId");

-- CreateIndex
CREATE INDEX "AuditLog_createdAt_idx" ON "AuditLog"("createdAt");

-- CreateIndex
CREATE INDEX "UsageCounter_hour_idx" ON "UsageCounter"("hour");
