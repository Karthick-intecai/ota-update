CREATE TABLE "environment_releasers" (
	"org_id" uuid NOT NULL,
	"environment_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "environment_releasers_environment_id_user_id_pk" PRIMARY KEY("environment_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "deployment_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"runtime_version" text NOT NULL,
	"release_id" uuid NOT NULL,
	"rollout_percent" integer NOT NULL,
	"requested_by_user_id" text,
	"requested_by_ci_token_id" uuid,
	"status" text DEFAULT 'pending' NOT NULL,
	"decided_by_user_id" text,
	"decided_at" timestamp with time zone,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "deployment_requests_platform_check" CHECK ("deployment_requests"."platform" in ('android', 'ios')),
	CONSTRAINT "deployment_requests_status_check" CHECK ("deployment_requests"."status" in ('pending', 'approved', 'rejected', 'cancelled', 'superseded', 'expired')),
	CONSTRAINT "deployment_requests_one_requester" CHECK (("deployment_requests"."requested_by_user_id" is null) <> ("deployment_requests"."requested_by_ci_token_id" is null)),
	CONSTRAINT "deployment_requests_rollout_check" CHECK ("deployment_requests"."rollout_percent" between 0 and 100)
);
--> statement-breakpoint
ALTER TABLE "environments" ADD COLUMN "release_access" text DEFAULT 'developers' NOT NULL;--> statement-breakpoint
ALTER TABLE "environments" ADD COLUMN "require_approval" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "environment_releasers" ADD CONSTRAINT "environment_releasers_environment_fk" FOREIGN KEY ("environment_id","org_id") REFERENCES "public"."environments"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "environment_releasers" ADD CONSTRAINT "environment_releasers_membership_fk" FOREIGN KEY ("org_id","user_id") REFERENCES "public"."memberships"("org_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployment_requests" ADD CONSTRAINT "deployment_requests_channel_fk" FOREIGN KEY ("channel_id","org_id") REFERENCES "public"."channels"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployment_requests" ADD CONSTRAINT "deployment_requests_release_fk" FOREIGN KEY ("release_id","org_id") REFERENCES "public"."releases"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "deployment_requests_one_pending" ON "deployment_requests" USING btree ("channel_id","platform","runtime_version") WHERE "deployment_requests"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "deployment_requests_org_created_idx" ON "deployment_requests" USING btree ("org_id","created_at");--> statement-breakpoint
ALTER TABLE "environments" ADD CONSTRAINT "environments_release_access_check" CHECK ("environments"."release_access" in ('admins', 'selected', 'developers'));