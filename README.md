# ota-update

Universal mobile OTA update + observability platform. Currently in the **research and architecture phase**.

## Research

- [Final report](docs/research/ota-platform/REPORT.md): feasibility, architecture, roadmap, risks
- [Brief](docs/research/ota-platform/00-brief.md)
- Detailed notes:
  - [01 Frameworks, Zepto Delta source, store policy](docs/research/ota-platform/01-frameworks-delta-policy.md)
  - [02 Competitors, security, cost](docs/research/ota-platform/02-competitors-security-cost.md)
  - [03 Observability](docs/research/ota-platform/03-observability.md)
  - [04 Flutter](docs/research/ota-platform/04-flutter.md)
  - [05 MCP server, RAG and AI](docs/research/ota-platform/05-mcp-rag-ai.md)

## Develop locally

Everything runs on your machine; no cloud accounts are needed yet.

### 1. Prerequisites

Node 22.13+ (24 recommended, see `.nvmrc`), pnpm, Docker Desktop, plus Android Studio (JDK 17, Android SDK) and Xcode + CocoaPods for the native parts. For the POC 1 Expo update server you also need `bsdiff` (`brew install bsdiff`; macOS ships only `bspatch`). Check your machine with:

```bash
pnpm install
pnpm --filter @ota/cli build && node cli/dist/index.js doctor
```

### 2. Start the local platform

```bash
pnpm infra:up      # PostgreSQL, Valkey, S3 (SeaweedFS), ClickHouse
pnpm infra:check   # all four should report healthy
pnpm dev           # server on :4000 (GET /health), dashboard on :3000
```

**Port already taken?** Copy `infra/.env.example` to `infra/.env` and change it. Details in [infra/README.md](infra/README.md).

### 3. Everyday commands

| Command | What it does |
|---|---|
| `pnpm test` | Unit tests for all TypeScript packages and the RN demo |
| `pnpm lint` / `pnpm typecheck` / `pnpm build` | Across the monorepo (Turborepo) |
| `pnpm sdk:android:test` | Kotlin SDK tests + ktlint |
| `pnpm sdk:ios:test` | Swift SDK tests (host + iOS simulator) |

### 4. Demo apps (test hosts for every phase)

| App | Run |
|---|---|
| Expo (`examples/expo-app`) | `cd examples/expo-app && npx expo run:android` or `npx expo run:ios` (native folders are generated, not committed) |
| Bare React Native (`examples/rn-app`) | `cd examples/rn-app && pnpm start`, then `pnpm android` or `pnpm ios` (run `pod install` in `ios/` first) |

### Repo layout

```
server/            API server (NestJS + Fastify)
cli/               `ota` command-line tool
dashboard/         web dashboard (Next.js)
sdk/android/       Kotlin update engine (library)
sdk/ios/           Swift update engine (package)
sdk/react-native/  React Native binding
examples/          demo apps used as test hosts
infra/             local Docker Compose infrastructure
poc/               throwaway proof-of-concept code
docs/              research, roadmap, designs, plans
```
