-- POC 4 release model. Nothing framework-specific: framework extras live in releases.metadata.
CREATE TABLE IF NOT EXISTS apps (
  id   text PRIMARY KEY,
  name text NOT NULL
);

CREATE TABLE IF NOT EXISTS releases (
  id         uuid PRIMARY KEY,
  app_id     text NOT NULL REFERENCES apps(id),
  platform   text NOT NULL CHECK (platform IN ('android', 'ios')),
  runtime_id text NOT NULL,
  adapter_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  metadata   jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS artifacts (
  release_id   uuid NOT NULL REFERENCES releases(id),
  ord          integer NOT NULL,
  role         text NOT NULL CHECK (role IN ('launch', 'asset')),
  path         text NOT NULL,
  sha256       text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  size         bigint NOT NULL CHECK (size >= 0),
  content_type text NOT NULL,
  PRIMARY KEY (release_id, path)
);

CREATE TABLE IF NOT EXISTS deployments (
  app_id                     text NOT NULL REFERENCES apps(id),
  channel                    text NOT NULL DEFAULT 'production',
  platform                   text NOT NULL CHECK (platform IN ('android', 'ios')),
  runtime_id                 text NOT NULL,
  release_id                 uuid REFERENCES releases(id),
  rolled_back_to_embedded_at timestamptz,
  updated_at                 timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id, channel, platform, runtime_id)
);
