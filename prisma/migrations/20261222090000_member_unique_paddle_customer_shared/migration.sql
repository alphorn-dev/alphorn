-- One membership per person and project. Of duplicates, keep the highest role, then the oldest row.
DELETE FROM "Member" WHERE "id" IN (
  SELECT "id" FROM (
    SELECT "id", row_number() OVER (
      PARTITION BY "organizationId", "userId"
      ORDER BY
        CASE "role" WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END,
        "createdAt",
        "id"
    ) AS rn
    FROM "Member"
  ) ranked
  WHERE rn > 1
);

-- DropIndex
DROP INDEX "Member_organizationId_idx";

-- CreateIndex
CREATE UNIQUE INDEX "Member_organizationId_userId_key" ON "Member"("organizationId", "userId");

-- DropIndex
DROP INDEX "Subscription_paddleCustomerId_key";

-- CreateIndex
CREATE INDEX "Subscription_paddleCustomerId_idx" ON "Subscription"("paddleCustomerId");
