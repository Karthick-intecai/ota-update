ALTER TABLE "channels" ADD CONSTRAINT "channels_id_org_id_unique" UNIQUE("id","org_id");--> statement-breakpoint
CREATE TABLE "app_sequences" (
	"app_id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"next_sequence" bigint DEFAULT 0 NOT NULL,
	"last_created_at" timestamp (3) with time zone
);
--> statement-breakpoint
CREATE TABLE "blobs" (
	"org_id" uuid NOT NULL,
	"sha256" text NOT NULL,
	"size" bigint NOT NULL,
	"verified_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "blobs_pk" PRIMARY KEY("org_id","sha256"),
	CONSTRAINT "blobs_sha256_check" CHECK ("blobs"."sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "deployments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"runtime_version" text NOT NULL,
	"current_release_id" uuid NOT NULL,
	"previous_release_id" uuid,
	"rollout_percent" integer DEFAULT 100 NOT NULL,
	"paused" boolean DEFAULT false NOT NULL,
	"rolled_back_at" timestamp with time zone,
	"rollback_sequence" bigint,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "deployments_channel_platform_runtime_unique" UNIQUE("channel_id","platform","runtime_version"),
	CONSTRAINT "deployments_platform_check" CHECK ("deployments"."platform" in ('android', 'ios')),
	CONSTRAINT "deployments_rollout_percent_check" CHECK ("deployments"."rollout_percent" between 0 and 100)
);
--> statement-breakpoint
CREATE TABLE "patch_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"app_id" uuid NOT NULL,
	"from_sha256" text NOT NULL,
	"to_sha256" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"run_after" timestamp with time zone DEFAULT now() NOT NULL,
	"last_error" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "patch_jobs_org_from_to_unique" UNIQUE("org_id","from_sha256","to_sha256"),
	CONSTRAINT "patch_jobs_status_check" CHECK ("patch_jobs"."status" in ('queued', 'running', 'done', 'failed', 'dropped'))
);
--> statement-breakpoint
CREATE TABLE "patches" (
	"org_id" uuid NOT NULL,
	"from_sha256" text NOT NULL,
	"to_sha256" text NOT NULL,
	"algorithm" text NOT NULL,
	"patch_sha256" text NOT NULL,
	"size" bigint NOT NULL,
	CONSTRAINT "patches_pk" PRIMARY KEY("org_id","from_sha256","to_sha256","algorithm"),
	CONSTRAINT "patches_algorithm_check" CHECK ("patches"."algorithm" in ('bsdiff'))
);
--> statement-breakpoint
CREATE TABLE "release_files" (
	"org_id" uuid NOT NULL,
	"release_id" uuid NOT NULL,
	"ord" integer NOT NULL,
	"role" text NOT NULL,
	"path" text NOT NULL,
	"sha256" text NOT NULL,
	"size" bigint NOT NULL,
	"content_type" text NOT NULL,
	CONSTRAINT "release_files_pk" PRIMARY KEY("release_id","ord"),
	CONSTRAINT "release_files_release_id_path_unique" UNIQUE("release_id","path"),
	CONSTRAINT "release_files_role_check" CHECK ("release_files"."role" in ('launch', 'asset'))
);
--> statement-breakpoint
CREATE TABLE "releases" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"app_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"runtime_version" text NOT NULL,
	"protocol" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"sequence" bigint NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"message" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"key_id" uuid,
	"description" "bytea",
	"description_signature" text,
	"rollback" "bytea",
	"rollback_signature" text,
	"committed_at" timestamp with time zone,
	"created_by" text NOT NULL,
	CONSTRAINT "releases_app_id_sequence_unique" UNIQUE("app_id","sequence"),
	CONSTRAINT "releases_id_org_id_unique" UNIQUE("id","org_id"),
	CONSTRAINT "releases_platform_check" CHECK ("releases"."platform" in ('android', 'ios')),
	CONSTRAINT "releases_protocol_check" CHECK ("releases"."protocol" in ('expo-updates-v1', 'native-v1')),
	CONSTRAINT "releases_status_check" CHECK ("releases"."status" in ('draft', 'committed', 'expired')),
	CONSTRAINT "releases_sequence_check" CHECK ("releases"."sequence" >= 0 and "releases"."sequence" % 2 = 0)
);
--> statement-breakpoint
ALTER TABLE "app_sequences" ADD CONSTRAINT "app_sequences_app_fk" FOREIGN KEY ("app_id","org_id") REFERENCES "public"."apps"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployments" ADD CONSTRAINT "deployments_channel_fk" FOREIGN KEY ("channel_id","org_id") REFERENCES "public"."channels"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployments" ADD CONSTRAINT "deployments_current_release_fk" FOREIGN KEY ("current_release_id","org_id") REFERENCES "public"."releases"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployments" ADD CONSTRAINT "deployments_previous_release_fk" FOREIGN KEY ("previous_release_id","org_id") REFERENCES "public"."releases"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "patch_jobs" ADD CONSTRAINT "patch_jobs_app_fk" FOREIGN KEY ("app_id","org_id") REFERENCES "public"."apps"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "release_files" ADD CONSTRAINT "release_files_release_fk" FOREIGN KEY ("release_id","org_id") REFERENCES "public"."releases"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "releases" ADD CONSTRAINT "releases_key_id_app_keys_id_fk" FOREIGN KEY ("key_id") REFERENCES "public"."app_keys"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "releases" ADD CONSTRAINT "releases_app_fk" FOREIGN KEY ("app_id","org_id") REFERENCES "public"."apps"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "patch_jobs_due_idx" ON "patch_jobs" USING btree ("status","run_after");--> statement-breakpoint
CREATE INDEX "releases_app_platform_runtime_idx" ON "releases" USING btree ("app_id","platform","runtime_version","sequence");