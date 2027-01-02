import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq } from 'drizzle-orm';
import { audit } from '../audit/audit';
import { ENV_NAMES, userIdOf, type EnvName } from '../authz/principal';
import { tenantTx } from '../authz/tenant';
import { isUniqueViolation, type Db, type Tx } from '../db/client';
import { appKeys, apps, channels, environments, projects } from '../db/schema';
import { conflict, notFound } from '../http/api-error';
import type { RequestContext } from '../http/request-context';
import { newIngestKey, newPublicId } from '../ids';
import type { Config } from '../config';
import type { KeySafe } from '../keys/key-safe';
import { DEFAULT_MANAGED_KEY_ID, prepareManagedKey } from '../keys/managed-key';
import { CONFIG, DB, KEY_SAFE } from '../tokens';

export type Framework = 'expo' | 'react-native';
export type Platform = 'android' | 'ios';

export interface ProjectView {
  id: string;
  slug: string;
  name: string;
}

export interface AppView {
  id: string;
  slug: string;
  name: string;
  framework: Framework;
  platforms: Platform[];
  /** Public, write-only key for crash and error reports (Phase 3.1 §9). */
  ingestKey: string;
}

export interface EnvironmentView {
  name: EnvName;
  channels: { name: string }[];
}

/** The channel every environment starts with, which can't be removed (spec 5.2). */
const DEFAULT_CHANNEL = 'default';

const projectColumns = { id: projects.publicId, slug: projects.slug, name: projects.name };
const appColumns = {
  id: apps.publicId,
  slug: apps.slug,
  name: apps.name,
  framework: apps.framework,
  platforms: apps.platforms,
  ingestKey: apps.ingestKey,
};

/**
 * Projects, apps, environments and channels (spec 5.2). Every `:project` route, and every route
 * below one, finds its project through `resolveProject`, which also keeps a CI token inside its
 * own project. Every change writes its audit row in the same tenant transaction.
 */
@Injectable()
export class CatalogService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(KEY_SAFE) private readonly safe: KeySafe,
  ) {}

  /** The organization's projects by slug; a CI token sees only its own. */
  listProjects(ctx: RequestContext): Promise<ProjectView[]> {
    return tenantTx(this.db, ctx, (tx) =>
      tx
        .select(projectColumns)
        .from(projects)
        .where(ctx.principal.kind === 'ci' ? eq(projects.id, ctx.principal.projectId) : undefined)
        .orderBy(asc(projects.slug)),
    );
  }

  /** A taken slug, including one taken by a parallel request, is 409. */
  createProject(ctx: RequestContext, name: string, slug: string): Promise<ProjectView> {
    return onTakenSlug(
      tenantTx(this.db, ctx, async (tx) => {
        const [row] = await tx
          .insert(projects)
          .values({ publicId: newPublicId('prj'), orgId: ctx.org!.id, slug, name })
          .returning(projectColumns);
        await audit(tx, ctx, 'project.created', projectTarget(row!), {
          name: { to: name },
          slug: { to: slug },
        });
        return row!;
      }),
    );
  }

  getProject(ctx: RequestContext, projectSlug: string): Promise<ProjectView> {
    return tenantTx(this.db, ctx, async (tx) =>
      toProjectView(await resolveProject(tx, ctx, projectSlug)),
    );
  }

  renameProject(ctx: RequestContext, projectSlug: string, name: string): Promise<ProjectView> {
    return tenantTx(this.db, ctx, async (tx) => {
      const project = await resolveProject(tx, ctx, projectSlug, true);
      if (project.name !== name) {
        await tx.update(projects).set({ name }).where(eq(projects.id, project.id));
        await audit(tx, ctx, 'project.renamed', projectTarget(project), {
          name: { from: project.name, to: name },
        });
      }
      return { ...toProjectView(project), name };
    });
  }

  /**
   * Deletes a project with its apps, environments, channels and CI tokens (foreign keys cascade).
   * Projects with releases will be refused once releases exist (build 2); until then it always
   * succeeds.
   */
  deleteProject(ctx: RequestContext, projectSlug: string): Promise<void> {
    return tenantTx(this.db, ctx, async (tx) => {
      const project = await resolveProject(tx, ctx, projectSlug, true);
      await tx.delete(projects).where(eq(projects.id, project.id));
      await audit(tx, ctx, 'project.deleted', projectTarget(project), {
        name: { from: project.name },
        slug: { from: project.slug },
      });
    });
  }

  listApps(ctx: RequestContext, projectSlug: string): Promise<AppView[]> {
    return tenantTx(this.db, ctx, async (tx) => {
      const project = await resolveProject(tx, ctx, projectSlug);
      const rows = await tx
        .select(appColumns)
        .from(apps)
        .where(eq(apps.projectId, project.id))
        .orderBy(asc(apps.slug));
      return rows.map(toAppView);
    });
  }

  /**
   * Creates an app with its three environments, each with a `default` channel, in one transaction.
   * A slug taken in the project, including by a parallel request, is 409. With a key safe
   * configured, the app also gets managed signing key `managed`, made before the transaction
   * (503 `key_safe_unavailable` and no app if the key safe can't).
   */
  async createApp(
    ctx: RequestContext,
    projectSlug: string,
    input: { name: string; slug: string; framework: Framework; platforms: Platform[] },
  ): Promise<AppView> {
    const appId = randomUUID();
    const key = this.config.keySafe
      ? await prepareManagedKey(
          this.safe,
          { id: appId, slug: input.slug, framework: input.framework },
          DEFAULT_MANAGED_KEY_ID,
        )
      : null;
    return onTakenSlug(
      tenantTx(this.db, ctx, async (tx) => {
        const orgId = ctx.org!.id;
        const project = await resolveProject(tx, ctx, projectSlug);
        const [row] = await tx
          .insert(apps)
          .values({
            id: appId,
            publicId: newPublicId('app'),
            ingestKey: newIngestKey(),
            orgId,
            projectId: project.id,
            ...input,
          })
          .returning({ ...appColumns, internalId: apps.id });
        if (key) {
          await tx.insert(appKeys).values({
            publicId: newPublicId('key'),
            orgId,
            appId,
            algorithm: key.algorithm,
            keyId: DEFAULT_MANAGED_KEY_ID,
            publicKeyPem: key.publicKeyPem,
            certificatePem: key.certificatePem,
            custody: 'managed',
            createdBy: userIdOf(ctx.principal),
          });
        }
        const envs = await tx
          .insert(environments)
          .values(
            ENV_NAMES.map((name) => ({
              publicId: newPublicId('env'),
              orgId,
              appId: row!.internalId,
              name,
              // Today's rule as the starting point: only admins and the owner release to production.
              releaseAccess: name === 'production' ? 'admins' : 'developers',
            })),
          )
          .returning({ id: environments.id });
        await tx.insert(channels).values(
          envs.map((env) => ({
            publicId: newPublicId('chn'),
            orgId,
            environmentId: env.id,
            name: DEFAULT_CHANNEL,
          })),
        );
        const view = toAppView(row!);
        await audit(tx, ctx, 'app.created', appTarget(view), {
          name: { to: view.name },
          slug: { to: view.slug },
          framework: { to: view.framework },
          platforms: { to: view.platforms },
          ...(key && { signingKey: { to: `${DEFAULT_MANAGED_KEY_ID} (managed)` } }),
        });
        return view;
      }),
    );
  }

  getApp(ctx: RequestContext, projectSlug: string, appSlug: string): Promise<AppView> {
    return tenantTx(this.db, ctx, async (tx) =>
      toAppView(await resolveApp(tx, ctx, projectSlug, appSlug)),
    );
  }

  renameApp(
    ctx: RequestContext,
    projectSlug: string,
    appSlug: string,
    name: string,
  ): Promise<AppView> {
    return tenantTx(this.db, ctx, async (tx) => {
      const app = await resolveApp(tx, ctx, projectSlug, appSlug, true);
      if (app.name !== name) {
        await tx.update(apps).set({ name }).where(eq(apps.id, app.internalId));
        await audit(tx, ctx, 'app.renamed', appTarget(app), { name: { from: app.name, to: name } });
      }
      return { ...toAppView(app), name };
    });
  }

  /** Replaces the app's ingest key; builds with the old key stop reporting (Phase 3.1 §9). */
  regenerateIngestKey(
    ctx: RequestContext,
    projectSlug: string,
    appSlug: string,
  ): Promise<{ ingestKey: string }> {
    return tenantTx(this.db, ctx, async (tx) => {
      const app = await resolveApp(tx, ctx, projectSlug, appSlug, true);
      const ingestKey = newIngestKey();
      await tx.update(apps).set({ ingestKey }).where(eq(apps.id, app.internalId));
      await audit(tx, ctx, 'app.ingest_key_regenerated', appTarget(app), {});
      return { ingestKey };
    });
  }

  /** Deletes an app with its environments, channels and keys. Always allowed until build 2. */
  deleteApp(ctx: RequestContext, projectSlug: string, appSlug: string): Promise<void> {
    return tenantTx(this.db, ctx, async (tx) => {
      const app = await resolveApp(tx, ctx, projectSlug, appSlug, true);
      await tx.delete(apps).where(eq(apps.id, app.internalId));
      await audit(tx, ctx, 'app.deleted', appTarget(app), {
        name: { from: app.name },
        slug: { from: app.slug },
      });
    });
  }

  /** The app's environments in order (development, staging, production), each with its channels. */
  listEnvironments(
    ctx: RequestContext,
    projectSlug: string,
    appSlug: string,
  ): Promise<EnvironmentView[]> {
    return tenantTx(this.db, ctx, async (tx) => {
      const app = await resolveApp(tx, ctx, projectSlug, appSlug);
      const rows = await tx
        .select({ env: environments.name, channel: channels.name })
        .from(environments)
        .innerJoin(channels, eq(channels.environmentId, environments.id))
        .where(eq(environments.appId, app.internalId))
        .orderBy(asc(channels.createdAt), asc(channels.name));
      return ENV_NAMES.map((name) => ({
        name,
        channels: rows.filter((r) => r.env === name).map((r) => ({ name: r.channel })),
      }));
    });
  }

  /** Adds a channel; a name taken in the environment is 409. */
  createChannel(
    ctx: RequestContext,
    path: { project: string; app: string; env: EnvName },
    name: string,
  ): Promise<{ name: string }> {
    return tenantTx(this.db, ctx, async (tx) => {
      const env = await resolveEnvironment(tx, ctx, path);
      const [row] = await tx
        .insert(channels)
        .values({ publicId: newPublicId('chn'), orgId: ctx.org!.id, environmentId: env.id, name })
        .onConflictDoNothing()
        .returning({ id: channels.publicId });
      if (!row) throw conflict('This environment already has a channel with this name.');
      await audit(
        tx,
        ctx,
        'channel.created',
        { type: 'channel', id: row.id },
        {
          name: { to: name },
          environment: { to: path.env },
        },
      );
      return { name };
    });
  }

  /** Removes a channel; `default` can't be removed (409). */
  deleteChannel(
    ctx: RequestContext,
    path: { project: string; app: string; env: EnvName },
    name: string,
  ): Promise<void> {
    return tenantTx(this.db, ctx, async (tx) => {
      const env = await resolveEnvironment(tx, ctx, path);
      const [row] = await tx
        .select({ id: channels.id, publicId: channels.publicId })
        .from(channels)
        .where(and(eq(channels.environmentId, env.id), eq(channels.name, name)))
        .for('update');
      if (!row) throw notFound('No such channel.');
      if (name === DEFAULT_CHANNEL) throw conflict('The default channel cannot be removed.');
      await tx.delete(channels).where(eq(channels.id, row.id));
      await audit(
        tx,
        ctx,
        'channel.deleted',
        { type: 'channel', id: row.publicId },
        {
          name: { from: name },
          environment: { from: path.env },
        },
      );
    });
  }
}

interface ProjectRow {
  id: string;
  publicId: string;
  slug: string;
  name: string;
}

/**
 * The project `slug` of the tenant transaction's organization, optionally locked for a change.
 * The one way `:project` routes (catalog, CI tokens) find their project: 404 when there is none,
 * and 404 when a CI token asks for a project other than its own (spec 5.8).
 */
export async function resolveProject(
  tx: Tx,
  ctx: RequestContext,
  slug: string,
  forUpdate = false,
): Promise<ProjectRow> {
  const query = tx
    .select({
      id: projects.id,
      publicId: projects.publicId,
      slug: projects.slug,
      name: projects.name,
    })
    .from(projects)
    .where(eq(projects.slug, slug));
  const [row] = forUpdate ? await query.for('update') : await query;
  if (!row || (ctx.principal.kind === 'ci' && row.id !== ctx.principal.projectId)) {
    throw notFound('No such project.');
  }
  return row;
}

export type AppRow = AppView & { internalId: string };

/** The app `appSlug` of project `projectSlug` (through `resolveProject`), or 404. */
export async function resolveApp(
  tx: Tx,
  ctx: RequestContext,
  projectSlug: string,
  appSlug: string,
  forUpdate = false,
): Promise<AppRow> {
  const project = await resolveProject(tx, ctx, projectSlug);
  const query = tx
    .select({ ...appColumns, internalId: apps.id })
    .from(apps)
    .where(and(eq(apps.projectId, project.id), eq(apps.slug, appSlug)));
  const [row] = forUpdate ? await query.for('update') : await query;
  if (!row) throw notFound('No such app.');
  return { ...toAppView(row), internalId: row.internalId };
}

/** The environment `env` of the app, or 404. */
export async function resolveEnvironment(
  tx: Tx,
  ctx: RequestContext,
  path: { project: string; app: string; env: EnvName },
): Promise<{ id: string; appId: string }> {
  const app = await resolveApp(tx, ctx, path.project, path.app);
  const [row] = await tx
    .select({ id: environments.id, appId: environments.appId })
    .from(environments)
    .where(and(eq(environments.appId, app.internalId), eq(environments.name, path.env)));
  if (!row) throw notFound('No such environment.');
  return row;
}

/** Turns a unique violation (a slug taken, maybe by a parallel request) into 409. */
async function onTakenSlug<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (err) {
    if (isUniqueViolation(err)) throw conflict('This slug is taken.');
    throw err;
  }
}

const toProjectView = (p: ProjectRow): ProjectView => ({
  id: p.publicId,
  slug: p.slug,
  name: p.name,
});

/** An `appColumns` row; the table's checks keep `framework` and `platforms` to the allowed values. */
const toAppView = (a: {
  id: string;
  slug: string;
  name: string;
  framework: string;
  platforms: string[];
  ingestKey: string;
}): AppView => ({
  id: a.id,
  slug: a.slug,
  name: a.name,
  framework: a.framework as Framework,
  platforms: a.platforms as Platform[],
  ingestKey: a.ingestKey,
});

const projectTarget = (p: ProjectView | ProjectRow) => ({
  type: 'project',
  id: 'publicId' in p ? p.publicId : p.id,
});

const appTarget = (a: AppView) => ({ type: 'app', id: a.id });
