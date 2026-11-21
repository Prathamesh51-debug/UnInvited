# Requirements Document

## Introduction

The first Render deploy crashed with `ERR_MODULE_NOT_FOUND: Cannot find package '@uninvited/scenarios'` because the run stage never installs dependencies, and CI only builds the image. This spec fixes the run stage, verifies it, makes CI start the image, and records the Render settings.

## Glossary

- **Image**: the container image built from `Dockerfile`.
- **Run_Stage**: the final `run` stage of the `Dockerfile`.
- **Dashboard_Server**: `node apps/dashboard-server/dist/main.js`, the image entry point.
- **CI_Docker_Job**: the `docker` job in `.github/workflows/ci.yml`.
- **Deploy_Doc**: `docs/deploy.md`.

## Requirements

### Requirement 1: Run stage installs dependencies

**User Story:** As an operator, I want the Image to start, so that deploys stop crashing.

#### Acceptance Criteria

1. THE Run_Stage SHALL install production dependencies with `pnpm install --frozen-lockfile --prod --filter @uninvited/dashboard-server...` before the `dist` COPY lines.
2. IF the filtered install does not resolve every workspace package imported at runtime, THEN THE Run_Stage SHALL use `pnpm install --frozen-lockfile && pnpm prune --prod` instead.
3. THE Run_Stage SHALL contain `@biscuit-auth/biscuit-wasm` in the installed production dependencies.
4. THE Run_Stage SHALL leave every copied `dist` folder intact after the install.
5. THE Image SHALL run as the non-root user `app` and keep the existing `HEALTHCHECK`.
6. WHEN the install method is verified, THE Dockerfile SHALL have the `UNVERIFIED` comment removed.

### Requirement 2: Verified startup

**User Story:** As a maintainer, I want evidence that the fixed Image runs, so that I do not deploy a second crash.

#### Acceptance Criteria

1. WHERE Docker is installed, THE verification SHALL build and run the Image with `ALLOWED_HOSTS=localhost:8080,127.0.0.1:8080` and confirm `/healthz` returns 200 and the page loads.
2. WHERE Docker is not installed, THE verification SHALL install in a clean temporary directory holding only the files the Run_Stage copies, start the Dashboard_Server with `HOST=127.0.0.1` and `ALLOWED_HOSTS=127.0.0.1`, and confirm `/healthz` returns 200 and one scenario request succeeds.

### Requirement 3: CI starts the image

**User Story:** As a maintainer, I want CI to start the Image, so that a startup crash fails the build.

#### Acceptance Criteria

1. WHEN the image build succeeds, THE CI_Docker_Job SHALL run the Image detached with `ALLOWED_HOSTS` set.
2. THE CI_Docker_Job SHALL poll `/healthz` at most 30 times, one second apart, until it returns 200.
3. IF `/healthz` does not return 200 within the bounded retries, THEN THE CI_Docker_Job SHALL print the container logs and fail.
4. THE CI_Docker_Job SHALL stop the container whether the poll passes or fails.
5. THE CI_Docker_Job SHALL keep `permissions: contents: read` and `timeout-minutes: 15`.

### Requirement 4: Render settings

**User Story:** As an operator, I want exact Render settings, so that I configure the service once.

#### Acceptance Criteria

1. THE Deploy_Doc SHALL state the Render service name `UnInvited`, `ALLOWED_HOSTS=uninvited.onrender.com`, and health check path `/healthz`.
2. THE Deploy_Doc SHALL state that the Free instance sleeps and that the Starter instance type is needed before judging.
