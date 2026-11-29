import { resolve } from 'node:path';
import { imageRef, isDockerHub, loadImageRegistry, tenantRepository } from '../../common/image-registry';

export type NpmSource = 'public' | 'mirror' | 'offline';

export interface NpmProfile {
  source: NpmSource;
  url: string;
  scopeUrl: string;
  token?: string;
  scopes: string[];
  cacheDir?: string;
}

export interface ImageProfile {
  build: boolean;
  registry: string;
  namespace: string;
  username?: string;
  password?: string;
}

export interface DeployProfile {
  network: string;
  envFile?: string;
  adminUrl: string;
  authUrl: string;
  username: string;
  password: string;
}

export interface TestEnvImages {
  postgres: string;
  nats: string;
  valkey: string;
  natsUtilities: string;
  tms: string;
  eventDirector: string;
  eventFlow: string;
  typologyProcessor: string;
  eventAdjudicator: string;
}

export interface TestEnvProfile {
  images: TestEnvImages;
  idleMs: number;
  maxLifetimeMs: number;
  limit: number;
}

export type GitProviderKind = 'gitea' | 'github' | 'none';

export interface GitProfile {
  kind: GitProviderKind;
  apiUrl: string;
  owner: string;
  token?: string;
  branch: string;
}

export interface BaseImages {
  node: string;
  runtime: string;
}

export interface PipelineSources {
  templateDir: string;
  executerDir: string;
}

export interface BuilderSettings {
  network?: string;
  stepTimeoutMs?: number;
}

export interface ArtifactProfile {
  npm: NpmProfile;
  image: ImageProfile;
  git: GitProfile;
  baseImages: BaseImages;
  sources: PipelineSources;
  builder: BuilderSettings;
  deploy?: DeployProfile;
  testEnv: TestEnvProfile;
}

const NPMJS = 'https://registry.npmjs.org';
const GITHUB_PACKAGES = 'https://npm.pkg.github.com';

function oneOf<T extends string>(value: string | undefined, fallback: T, allowed: readonly T[], name: string): T {
  const chosen = (value ?? fallback) as T;
  if (!allowed.includes(chosen)) throw new Error(`${name} must be one of ${allowed.join(', ')} (got '${value}')`);
  return chosen;
}

function required(value: string | undefined, name: string, reason: string): string {
  if (!value) throw new Error(`${name} is required ${reason}`);
  return value;
}

const trimSlash = (url: string): string => url.replace(/\/$/, '');

const setting = (value?: string): string | undefined => {
  const trimmed = value?.trim();
  return trimmed === '' ? undefined : trimmed;
};

function loadNpm(env: NodeJS.ProcessEnv): NpmProfile {
  const source = oneOf(env.RULE_NPM_SOURCE, 'public', ['public', 'mirror', 'offline'], 'RULE_NPM_SOURCE');
  const url = source === 'mirror' ? required(env.RULE_NPM_REGISTRY_URL, 'RULE_NPM_REGISTRY_URL', 'when RULE_NPM_SOURCE=mirror') : NPMJS;
  return {
    source,
    url: trimSlash(url),
    scopeUrl: trimSlash(env.RULE_NPM_SCOPE_REGISTRY_URL ?? (source === 'mirror' ? url : GITHUB_PACKAGES)),
    token: env.RULE_NPM_TOKEN,
    scopes: (env.RULE_NPM_SCOPES ?? '@tazama-lf,@frmscoe')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    cacheDir: source === 'offline' ? required(env.RULE_NPM_CACHE, 'RULE_NPM_CACHE', 'when RULE_NPM_SOURCE=offline') : undefined,
  };
}

function loadImage(env: NodeJS.ProcessEnv): ImageProfile {
  const target = loadImageRegistry(env);
  return {
    build: env.RULE_IMAGE_BUILD !== 'false',
    registry: target.registry,
    namespace: target.namespace,
    username: target.username,
    password: target.token,
  };
}

function loadDeploy(env: NodeJS.ProcessEnv): DeployProfile | undefined {
  const network = setting(env.RULE_DEPLOY_NETWORK);
  if (!network) return undefined;
  const reason = 'when RULE_DEPLOY_NETWORK is set';
  return {
    network,
    envFile: setting(env.RULE_DEPLOY_ENV_FILE),
    adminUrl: trimSlash(required(env.ADMIN_SERVICE_URL, 'ADMIN_SERVICE_URL', reason)),
    authUrl: trimSlash(required(env.TAZAMA_AUTH_URL, 'TAZAMA_AUTH_URL', reason)),
    username: required(env.TAZAMA_API_USERNAME, 'TAZAMA_API_USERNAME', reason),
    password: required(env.TAZAMA_API_PASSWORD, 'TAZAMA_API_PASSWORD', reason),
  };
}

const minutes = (value: string | undefined, fallback: number): number => (Number(value) || fallback) * 60_000;

function loadTestEnv(env: NodeJS.ProcessEnv): TestEnvProfile {
  const namespace = trimSlash(env.TAZAMA_IMAGE_NAMESPACE ?? 'tazamaorg');
  const tazama = (name: string): string => `${namespace}/${name}:${env.TAZAMA_IMAGE_TAG ?? 'rc'}`;
  return {
    images: {
      postgres: env.POSTGRES_IMAGE ?? 'postgres:18',
      nats: env.NATS_IMAGE ?? 'nats:2',
      valkey: env.VALKEY_IMAGE ?? 'valkey/valkey:7.2.5',
      natsUtilities: env.NATS_UTILITIES_IMAGE ?? tazama('nats-utilities'),
      tms: tazama('tms-service'),
      eventDirector: tazama('event-director'),
      eventFlow: tazama('event-flow'),
      typologyProcessor: tazama('typology-processor'),
      eventAdjudicator: tazama('event-adjudicator'),
    },
    idleMs: minutes(env.RULE_TEST_ENV_IDLE_MINUTES, 15),
    maxLifetimeMs: minutes(env.RULE_TEST_ENV_MAX_MINUTES, 60),
    limit: Number(env.RULE_TEST_ENV_LIMIT) || 2,
  };
}

function loadGit(env: NodeJS.ProcessEnv): GitProfile {
  const kind = oneOf(env.RULE_GIT_KIND, 'none', ['none', 'gitea', 'github'], 'RULE_GIT_KIND');
  const defaultUrl = kind === 'github' ? 'https://api.github.com' : undefined;
  return {
    kind,
    apiUrl: kind === 'none' ? '' : trimSlash(required(env.RULE_GIT_API_URL ?? defaultUrl, 'RULE_GIT_API_URL', `for RULE_GIT_KIND=${kind}`)),
    owner: env.RULE_GIT_OWNER ?? 'tazama-rules',
    token: env.RULE_GIT_TOKEN,
    branch: env.RULE_GIT_BRANCH ?? 'staging',
  };
}

export function loadArtifactProfile(env: NodeJS.ProcessEnv = process.env): ArtifactProfile {
  const mirror = env.RULE_BASE_IMAGE_MIRROR ? `${trimSlash(env.RULE_BASE_IMAGE_MIRROR)}/` : '';
  return {
    npm: loadNpm(env),
    image: loadImage(env),
    git: loadGit(env),
    baseImages: {
      node: env.RULE_BUILDER_NODE_IMAGE ?? `${mirror}node:20-slim`,
      runtime: env.RULE_RUNTIME_IMAGE ?? `${mirror || 'gcr.io/'}distroless/nodejs20-debian11:nonroot`,
    },
    sources: {
      templateDir: resolve(env.RULE_TEMPLATE_DIR ?? 'rule-pipeline/template'),
      executerDir: resolve(env.RULE_EXECUTER_DIR ?? 'rule-pipeline/executer'),
    },
    builder: {
      network: env.RULE_BUILDER_NETWORK === '' ? undefined : env.RULE_BUILDER_NETWORK,
      stepTimeoutMs: env.RULE_STEP_TIMEOUT_SECONDS ? Number(env.RULE_STEP_TIMEOUT_SECONDS) * 1000 : undefined,
    },
    deploy: loadDeploy(env),
    testEnv: loadTestEnv(env),
  };
}

export function ruleImageRef(image: ImageProfile, ruleId: string, version: string, tenantId = 'DEFAULT'): string {
  return imageRef(
    { registry: image.registry, namespace: image.namespace, dockerHub: isDockerHub(image.registry) },
    tenantRepository(tenantId, `rule-${ruleId}`),
    version,
  );
}
