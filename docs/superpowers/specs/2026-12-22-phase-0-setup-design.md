# Phase 0: Setup — Design

- **Date:** 2026-12-22 · **Status:** approved by the user on 2026-12-22
- **Roadmap:** [Phase 0](../../ROADMAP.md#phase-0-setup-12-weeks)

## Intent
Give the two-person team (the user + Claude) a repo where the whole local platform starts with one command, and where demo apps build in CI. This is the base every later phase builds on. No product features.

## Goals
- A pnpm monorepo with the agreed layout and shared tooling.
- A local platform in Docker Compose: PostgreSQL, Valkey, MinIO (S3 API), open-source ClickHouse.
- Skeletons that build and are tested: server (`/health`), CLI (`ota --version`, `ota doctor`), dashboard shell, Android SDK, iOS SDK, RN SDK stub.
- Demo apps: Expo (latest SDK) and bare React Native, running on the Android emulator and the iOS simulator.
- GitHub Actions CI: TypeScript, Android and iOS jobs.

## Non-goals
Any OTA logic, auth, database schema, signing, or cloud hosting.

## Anti-goals
- Tooling so heavy it slows down a two-person team.
- Anything that needs AWS or other cloud accounts.

## Approaches
1. **pnpm workspaces + Turborepo (chosen):** light setup; cached tasks; fits a TS-heavy repo with native folders alongside.
2. Nx: more powerful, but heavier configuration and opinions; not needed at our size.
3. Separate repos per package: costly to coordinate for two people; rejected.

## Decisions
| Area | Decision |
|---|---|
| Layout | `server/ cli/ dashboard/ sdk/{android,ios,react-native}/ examples/{expo-app,rn-app}/ poc/ infra/ docs/` |
| Package scope | `@ota/*` (placeholder until the product is named) |
| Server | NestJS on FastifyAdapter, Vitest |
| CLI | Node, TypeScript, one command framework with plugin support |
| Dashboard | Next.js + React + TypeScript |
| Android SDK | Kotlin library module, Gradle wrapper, ktlint |
| iOS SDK | Swift Package, SwiftLint where available |
| Lint/format | TypeScript strict, ESLint, Prettier |
| CI | GitHub Actions; the repo is public, so macOS minutes are free |

## Done when
- `docker compose up` brings up all four services healthy.
- `GET /health` returns OK.
- `ota doctor` runs and reports the local environment.
- Both demo apps launch on the Android emulator and the iOS simulator.
- CI is green on `main`.

## Left to the builder
Exact library versions (latest stable at build time), the CLI command framework choice, config file formats, and the checks `ota doctor` runs.
