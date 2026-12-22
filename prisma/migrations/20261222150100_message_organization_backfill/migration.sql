-- Keep this the only statement of the file: the COMMIT per batch is not allowed otherwise. It
-- keeps row locks short on a large table. A run that was interrupted continues where it stopped,
-- after `prisma migrate resolve --rolled-back` (see CHANGELOG.md, 2.1.0).
DO $$
DECLARE
  last_id uuid := '00000000-0000-0000-0000-000000000000';
  batch_end uuid;
BEGIN
  LOOP
    SELECT "id" INTO batch_end FROM (
      SELECT "id" FROM "Message" WHERE "id" > last_id ORDER BY "id" LIMIT 5000
    ) batch ORDER BY "id" DESC LIMIT 1;
    EXIT WHEN batch_end IS NULL;

    UPDATE "Message" m SET "organizationId" = w."organizationId"
    FROM "Webhook" w
    WHERE w."id" = m."webhookId" AND m."id" > last_id AND m."id" <= batch_end AND m."organizationId" IS NULL;
    COMMIT;
    last_id := batch_end;
  END LOOP;
END;
$$;
