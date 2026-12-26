-- An app's first release is numbered 2, not 0 (Phase 2.5 device run). The React Native engine starts
-- with "highest accepted sequence" 0 and refuses any release or rollback whose sequence isn't higher,
-- so a first release at 0 could never install. Release sequences stay even (releases_sequence_check:
-- release N's rollback is N + 1), so counters start at 2; counters that haven't handed out a number
-- yet move to 2.
ALTER TABLE "app_sequences" ALTER COLUMN "next_sequence" SET DEFAULT 2;--> statement-breakpoint
UPDATE "app_sequences" SET "next_sequence" = 2 WHERE "next_sequence" = 0;
