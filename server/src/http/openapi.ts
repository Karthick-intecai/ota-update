import { Controller, Get, Inject, RequestMethod } from '@nestjs/common';
import {
  HTTP_CODE_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
  ROUTE_ARGS_METADATA,
} from '@nestjs/common/constants';
import { RouteParamtypes } from '@nestjs/common/enums/route-paramtypes.enum';
import { DiscoveryService, MetadataScanner, Reflector } from '@nestjs/core';
import * as z from 'zod';
import { version } from '../../package.json';
import { IS_PUBLIC, Public } from '../authz/requires.decorator';
import { ZodPipe } from './zod.pipe';

type JsonSchema = Record<string, unknown>;

interface Parameter {
  name: string;
  in: 'path' | 'query';
  required: boolean;
  schema: JsonSchema;
}

interface Operation {
  operationId: string;
  tags: string[];
  parameters?: Parameter[];
  requestBody?: { required: true; content: { 'application/json': { schema: JsonSchema } } };
  responses: Record<string, JsonSchema>;
  security: Record<string, string[]>[];
}

export interface OpenApiDocument {
  openapi: '3.1.1';
  info: { title: string; version: string };
  paths: Record<string, Record<string, Operation>>;
  components: Record<string, Record<string, JsonSchema>>;
}

/** What request bodies and queries look like on the wire (before transforms). */
const toSchema = (schema: z.ZodType): JsonSchema => {
  const { $schema: _dialect, ...json } = z.toJSONSchema(schema, {
    io: 'input',
    unrepresentable: 'any',
  });
  return json;
};

const errorBody: JsonSchema = {
  type: 'object',
  required: ['error'],
  properties: {
    error: {
      type: 'object',
      required: ['code', 'message'],
      properties: {
        code: { type: 'string' },
        message: { type: 'string' },
        fields: {
          type: 'array',
          items: {
            type: 'object',
            required: ['path', 'message'],
            properties: { path: { type: 'string' }, message: { type: 'string' } },
          },
        },
      },
    },
  },
};

/** The zod schema of the handler's `@Body` or `@Query`, from its `ZodPipe`. */
function zodArgument(
  args: Record<string, { pipes?: unknown[] }>,
  type: RouteParamtypes,
): z.ZodType | undefined {
  for (const [key, arg] of Object.entries(args)) {
    if (Number(key.split(':')[0]) !== type) continue;
    const pipe = arg.pipes?.find((p): p is ZodPipe<z.ZodType> => p instanceof ZodPipe);
    if (pipe) return pipe.schema;
  }
  return undefined;
}

/** One query parameter per property of the query's (object) schema. */
function queryParameters(schema: z.ZodType): Parameter[] {
  const json = toSchema(schema) as { properties?: Record<string, JsonSchema>; required?: string[] };
  return Object.entries(json.properties ?? {}).map(([name, property]) => ({
    name,
    in: 'query',
    required: json.required?.includes(name) ?? false,
    schema: property,
  }));
}

function operation(
  controller: string,
  name: string,
  method: RequestMethod,
  path: string,
  handler: object,
  args: Record<string, { pipes?: unknown[] }>,
  isPublic: boolean,
): Operation {
  const body = zodArgument(args, RouteParamtypes.BODY);
  const query = zodArgument(args, RouteParamtypes.QUERY);
  const parameters: Parameter[] = [
    ...[...path.matchAll(/:(\w+)/g)].map(([, param]) => ({
      name: param!,
      in: 'path' as const,
      required: true,
      schema: { type: 'string' },
    })),
    ...(query ? queryParameters(query) : []),
  ];
  const status =
    (Reflect.getMetadata(HTTP_CODE_METADATA, handler) as number | undefined) ??
    (method === RequestMethod.POST ? 201 : 200);
  return {
    operationId: `${controller}.${name}`,
    tags: [controller],
    ...(parameters.length > 0 && { parameters }),
    ...(body && {
      requestBody: { required: true, content: { 'application/json': { schema: toSchema(body) } } },
    }),
    responses: {
      [String(status)]: { description: status === 204 ? 'No content' : 'Success' },
      default: {
        description: 'An error',
        content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
      },
    },
    security: isPublic ? [] : [{ session: [] }, { bearer: [] }],
  };
}

const join = (...parts: (string | undefined)[]) =>
  '/' +
  parts
    .flatMap((p) => (p ?? '').split('/'))
    .filter(Boolean)
    .join('/');

/**
 * The OpenAPI 3.1 document of every Nest route (spec 5.9), generated from the routes themselves:
 * paths and methods from their decorators, bodies and queries from the zod schemas of their
 * `ZodPipe`s (zod's own JSON Schema output), credentials from `@Public`. Responses name the
 * success status and the shared error body.
 */
export function buildOpenApiDocument(
  discovery: DiscoveryService,
  scanner: MetadataScanner,
): OpenApiDocument {
  const reflector = new Reflector();
  const paths: OpenApiDocument['paths'] = {};
  for (const wrapper of discovery.getControllers()) {
    const type = wrapper.metatype as (new (...args: never[]) => object) | null;
    if (!type) continue;
    const base = Reflect.getMetadata(PATH_METADATA, type) as string | undefined;
    const controller = type.name.replace(/Controller$/, '');
    for (const name of scanner.getAllMethodNames(type.prototype)) {
      const handler = (type.prototype as Record<string, unknown>)[name] as () => void;
      const route = Reflect.getMetadata(PATH_METADATA, handler) as string | undefined;
      if (route === undefined) continue;
      const method = Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod;
      const path = join(base, route);
      const args =
        (Reflect.getMetadata(ROUTE_ARGS_METADATA, type, name) as
          Record<string, { pipes?: unknown[] }> | undefined) ?? {};
      const isPublic = reflector.getAllAndOverride<boolean>(IS_PUBLIC, [handler, type]) ?? false;
      const openApiPath = path.replace(/:(\w+)/g, '{$1}');
      paths[openApiPath] = {
        ...paths[openApiPath],
        [RequestMethod[method].toLowerCase()]: operation(
          controller,
          name,
          method,
          path,
          handler,
          args,
          isPublic,
        ),
      };
    }
  }
  return {
    openapi: '3.1.1',
    info: { title: 'OTA API', version },
    paths,
    components: {
      schemas: { Error: errorBody },
      securitySchemes: {
        session: {
          type: 'apiKey',
          in: 'cookie',
          name: 'better-auth.session_token',
          description: 'The browser session (`__Secure-` prefixed over HTTPS).',
        },
        bearer: {
          type: 'http',
          scheme: 'bearer',
          description: 'A personal token (`ota_pat_…`) or a CI token (`ota_ci_…`).',
        },
      },
    },
  };
}

/** Serves the document at `/v1/openapi.json`, built once on first request. */
@Controller('v1/openapi.json')
export class OpenApiController {
  private document?: OpenApiDocument;

  constructor(
    @Inject(DiscoveryService) private readonly discovery: DiscoveryService,
    @Inject(MetadataScanner) private readonly scanner: MetadataScanner,
  ) {}

  @Get()
  @Public()
  get(): OpenApiDocument {
    this.document ??= buildOpenApiDocument(this.discovery, this.scanner);
    return this.document;
  }
}
