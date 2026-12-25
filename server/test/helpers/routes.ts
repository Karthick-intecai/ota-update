import { RequestMethod, type INestApplication } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { DiscoveryService, MetadataScanner, ModulesContainer, Reflector } from '@nestjs/core';
import type { Permission } from '../../src/authz/permissions';
import { IS_PUBLIC, REQUIRES, type Requirement } from '../../src/authz/requires.decorator';

export interface DiscoveredRoute {
  method: string;
  /** Controller and handler paths joined, e.g. `/v1/me/sessions/:id`. */
  path: string;
  permission?: Permission;
  /** The route parameter that names the environment, when `@Requires` gives one. */
  envParam?: string;
  public: boolean;
}

const join = (...parts: (string | undefined)[]) =>
  '/' +
  parts
    .flatMap((p) => (p ?? '').split('/'))
    .filter(Boolean)
    .join('/');

/** Every Nest route the app registered, with what it declares (`@Requires` or `@Public`). */
export function discoverRoutes(app: INestApplication): DiscoveredRoute[] {
  const discovery = new DiscoveryService(app.get(ModulesContainer));
  const reflector = new Reflector();
  const scanner = new MetadataScanner();
  const routes: DiscoveredRoute[] = [];
  for (const wrapper of discovery.getControllers()) {
    const type = wrapper.metatype as (new (...args: never[]) => object) | null;
    if (!type) continue;
    const base = Reflect.getMetadata(PATH_METADATA, type) as string | undefined;
    for (const name of scanner.getAllMethodNames(type.prototype)) {
      const handler = (type.prototype as Record<string, unknown>)[name] as object;
      const path = Reflect.getMetadata(PATH_METADATA, handler) as string | undefined;
      if (path === undefined) continue;
      const method = Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod;
      const targets = [handler as () => void, type];
      const requirement = reflector.getAllAndOverride<Requirement | undefined>(REQUIRES, targets);
      routes.push({
        method: RequestMethod[method],
        path: join(base, path),
        permission: requirement?.permission,
        envParam: requirement?.envParam,
        public: reflector.getAllAndOverride<boolean | undefined>(IS_PUBLIC, targets) ?? false,
      });
    }
  }
  return routes;
}
