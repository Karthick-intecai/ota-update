/** Who a request acts as: the credential the guard resolved (spec 5.5). */

export type Role = 'owner' | 'admin' | 'developer' | 'viewer';

export type EnvName = 'development' | 'staging' | 'production';

export const ENV_NAMES: readonly EnvName[] = ['development', 'staging', 'production'];

export type CiAction = 'read' | 'publish';

/** One environment a CI token may act on, and what it may do there. */
export interface CiScope {
  env: EnvName;
  actions: CiAction[];
}

/**
 * A browser session (Better Auth), a personal token acting as its user, or a CI token acting as
 * itself within one project. Tokens carry the first 8 characters of their value (`prefix`), which
 * the audit log records with the token ID (spec 5.7).
 */
export type Principal =
  | { kind: 'session'; userId: string; sessionId: string; createdAt: Date }
  | { kind: 'pat'; userId: string; tokenId: string; prefix: string }
  | {
      kind: 'ci';
      tokenId: string;
      prefix: string;
      orgId: string;
      projectId: string;
      scopes: CiScope[];
    };

/** The user a session or personal token acts as. Callers have ruled out CI tokens. */
export function userIdOf(principal: Principal): string {
  if (principal.kind === 'ci') throw new Error('A CI token acts as no user');
  return principal.userId;
}
