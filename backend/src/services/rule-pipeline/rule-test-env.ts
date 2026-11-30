import { Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { GenericContainer, getContainerRuntimeClient, type StartedTestContainer, Wait } from 'testcontainers';
import { loadCoreSchema } from '../simulation-studio/ephemeral-env/sql-migrations';
import type { ImageProfile, TestEnvImages, TestEnvProfile } from './artifact-profile';
import { ruleNetworkMap, ruleRef, type RuleTarget, ruleTypology, within } from './rule-target';
import { pullImage } from './rule-pipeline.service';
import type { RuleAlert, RuleTestEnvStatus } from './rule-pipeline.types';
import type { TazamaEndpoints } from './rule-runs';

export const TEST_ENV_LABEL = 'tazama.trs.test-env';
const TENANT = 'DEFAULT';
const EVENT_FLOW_VERSION = '4.0.0';
const EVENT_FLOW = { id: `EFRuP@${EVENT_FLOW_VERSION}`, cfg: 'none' };
const POSTGRES_PASSWORD = 'test-env';
const CONNECTED = /Connected to nats/;
const SWEEP_MS = 60_000;
const PULL_TIMEOUT_MS = 5 * 60_000;

export interface TestEnv extends TazamaEndpoints {
  msgId?: string;
}

interface Env {
  id: string;
  key: string;
  ruleKey: string;
  owner: string;
  rule: string;
  image: string;
  seed: string;
  startedAt: number;
  usedAt: number;
  ready: Promise<TestEnv>;
  running?: TestEnv;
}

interface ServiceSpec {
  alias: string;
  image: string;
  ready: RegExp;
  port?: number;
  environment: Record<string, string>;
}

type RuleKey = Pick<RuleTarget, 'ruleId' | 'tenantId'>;

const ruleKeyOf = (target: RuleKey): string => `${target.tenantId}:${target.ruleId}`;
const keyOf = (target: RuleKey, owner: string): string => `${ruleKeyOf(target)}:${owner}`;
const networkOf = (id: string): string => `trs-test-${id}`;

const NATS_CLIENT = {
  NODE_ENV: 'dev',
  LOG_LEVEL: 'info',
  MAX_CPU: '1',
  APM_ACTIVE: 'false',
  APM_URL: 'http://apm:8200',
  APM_SECRET_TOKEN: '',
  STARTUP_TYPE: 'nats',
  SERVER_URL: 'nats:4222',
  ACK_POLICY: 'Explicit',
  PRODUCER_STORAGE: 'File',
  PRODUCER_RETENTION_POLICY: 'Workqueue',
};

const CACHE = {
  REDIS_SERVERS: '[{"host":"valkey","port":6379}]',
  REDIS_AUTH: '',
  REDIS_DATABASE: '0',
  REDIS_IS_CLUSTER: 'false',
  LOCAL_CACHE_ENABLED: 'false',
  LOCAL_CACHETTL: '300',
  DISTRIBUTED_CACHE_ENABLED: 'false',
  DISTRIBUTED_CACHETTL: '300',
  SUPPRESS_ALERTS: 'true',
};

const INTERDICTION = { INTERDICTION_PRODUCER: 'interdiction-service', INTERDICTION_DESTINATION: 'global' };

const database = (...names: string[]): Record<string, string> =>
  Object.fromEntries(
    names.flatMap((name) => {
      const key = name.toUpperCase();
      return [
        [`${key}_DATABASE`, name],
        [`${key}_DATABASE_HOST`, 'postgres'],
        [`${key}_DATABASE_PORT`, '5432'],
        [`${key}_DATABASE_USER`, 'postgres'],
        [`${key}_DATABASE_PASSWORD`, POSTGRES_PASSWORD],
        [`${key}_DATABASE_CERT_PATH`, ''],
      ];
    }),
  );

const serviceChannel = (name: string): Record<string, string> => ({
  SERVICE_CHANNEL_CLASS: name,
  SERVICE_CHANNEL_CONSUMER: 'service-channel',
  SERVICE_CHANNEL_PRODUCER: 'service-channel-ack',
});

function services(target: RuleTarget, ruleImage: string, images: TestEnvImages): ServiceSpec[] {
  const tazama = { ...NATS_CLIENT, ...CACHE };
  return [
    {
      alias: 'tms',
      image: images.tms,
      ready: /listening on/,
      port: 3000,
      environment: {
        ...tazama,
        ...database('event_history', 'raw_history'),
        FUNCTION_NAME: 'transaction-monitoring-service',
        PORT: '3000',
        AUTHENTICATED: 'false',
        PRODUCER_STREAM: 'event-director',
        QUOTING: 'false',
      },
    },
    {
      alias: 'nats-utilities',
      image: images.natsUtilities,
      ready: /listening on PORT/,
      port: 4000,
      environment: { ...NATS_CLIENT, FUNCTION_NAME: 'nats-utilities', PORT: '4000', ORIGIN: '*', prefix_logs: 'false' },
    },
    {
      alias: 'event-director',
      image: images.eventDirector,
      ready: CONNECTED,
      environment: {
        ...tazama,
        ...database('configuration'),
        ...serviceChannel('event-director'),
        FUNCTION_NAME: 'event-director',
        CONSUMER_STREAM: 'event-director',
        STREAM_SUBJECT: 'event-director',
      },
    },
    {
      alias: 'event-flow',
      image: images.eventFlow,
      ready: CONNECTED,
      environment: {
        ...tazama,
        ...database('configuration'),
        ...INTERDICTION,
        FUNCTION_NAME: 'event-flow-rule-processor',
        RULE_NAME: 'EFRuP',
        RULE_VERSION: EVENT_FLOW_VERSION,
      },
    },
    {
      alias: 'rule',
      image: ruleImage,
      ready: CONNECTED,
      environment: {
        ...tazama,
        ...database('configuration', 'event_history', 'raw_history'),
        LOCAL_CACHE_ENABLED: 'true',
        FUNCTION_NAME: `rule-${target.ruleId}`,
        RULE_NAME: target.ruleId,
        RULE_VERSION: target.version,
      },
    },
    {
      alias: 'typology-processor',
      image: images.typologyProcessor,
      ready: CONNECTED,
      environment: {
        ...tazama,
        ...database('configuration'),
        ...serviceChannel('typology-processor'),
        ...INTERDICTION,
        FUNCTION_NAME: 'typology-processor',
      },
    },
    {
      alias: 'event-adjudicator',
      image: images.eventAdjudicator,
      ready: CONNECTED,
      environment: {
        ...tazama,
        ...database('configuration', 'evaluation', 'raw_history'),
        ...serviceChannel('event-adjudicator'),
        FUNCTION_NAME: 'event-adjudicator',
        ALERT_PRODUCER: 'investigation-service',
        ALERT_DESTINATION: 'global',
        ALERTS_ONLY: 'false',
      },
    },
  ];
}

export function seedSql(target: RuleTarget): string {
  const local = { ...target, tenantId: TENANT };
  const typology = ruleTypology(local, EVENT_FLOW);
  const eventFlow = {
    ...EVENT_FLOW,
    tenantId: TENANT,
    desc: 'Event-Flow Rule Processor',
    config: {
      exitConditions: [
        { subRuleRef: 'none', reason: 'No entity or account condition in effect' },
        { subRuleRef: 'override', reason: 'An entity or account override condition is in effect' },
        { subRuleRef: 'block', reason: 'An entity or account block condition is in effect' },
      ],
    },
  };
  const insert = (table: string, configuration: unknown): string =>
    `insert into ${table} (configuration) values ('${JSON.stringify(configuration).replace(/'/g, '$&$&')}');`;
  return [
    '\\connect configuration',
    insert('rule', { ...target.config, tenantId: TENANT }),
    insert('rule', eventFlow),
    insert('typology', typology),
    insert('network_map', ruleNetworkMap(local, typology)),
  ].join('\n');
}

async function allStarted<T>(starts: Array<Promise<T>>): Promise<T[]> {
  const results = await Promise.allSettled(starts);
  const failed = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
  if (failed) throw failed.reason as Error;
  return results.map((result) => (result as PromiseFulfilledResult<T>).value);
}

async function evaluationOf(postgres: StartedTestContainer, msgId: string): Promise<RuleAlert | undefined> {
  if (!/^[\w-]+$/.test(msgId)) throw new Error(`${msgId} is not a message id`);
  const query = `select evaluation from evaluation where messageid = '${msgId}'`;
  const { stdout, stderr, exitCode } = await postgres.exec(['psql', '-U', 'postgres', '-d', 'evaluation', '-At', '-c', query]);
  if (exitCode !== 0) throw new Error(`Reading the evaluation of ${msgId} failed: ${stderr.trim()}`);
  return stdout.trim() ? (JSON.parse(stdout) as RuleAlert) : undefined;
}

export class RuleTestEnvs implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RuleTestEnvs.name);
  private readonly envs = new Map<string, Env>();
  private sweeper?: NodeJS.Timeout;

  constructor(
    private readonly profile: TestEnvProfile,
    private readonly image: ImageProfile,
    private readonly enabled: boolean,
  ) {}

  async onModuleInit(): Promise<void> {
    if (!this.enabled) return;
    await this.sweep();
    this.sweeper = setInterval(() => {
      this.sweep().catch(() => undefined);
    }, SWEEP_MS);
    this.sweeper.unref();
  }

  async onModuleDestroy(): Promise<void> {
    clearInterval(this.sweeper);
    await this.stopAll([...this.envs.values()]);
  }

  async acquire(target: RuleTarget, image: string, owner: string): Promise<TestEnv> {
    const key = keyOf(target, owner);
    const seed = seedSql(target);
    const current = this.envs.get(key);
    if (current?.image === image && current.seed === seed && Date.now() < this.expiresAt(current)) {
      current.usedAt = Date.now();
      return await current.ready;
    }
    const replaced = [...this.envs.values()].filter((env) => env.owner === owner);
    const others = [...this.envs.values()].filter((env) => !replaced.includes(env));
    if (others.length >= this.profile.limit) {
      const free = new Date(Math.min(...others.map((env) => this.expiresAt(env)))).toISOString();
      throw new Error(`${others.length} test environments are running (${others.map((env) => env.rule).join(', ')}); one stops by ${free}`);
    }
    replaced.forEach((env) => this.envs.delete(env.key));
    const id = randomUUID().slice(0, 8);
    const own = (): Env | undefined => (this.envs.get(key)?.id === id ? this.envs.get(key) : undefined);
    const ready = Promise.all(
      replaced.map(async (old) => {
        await this.stop(old);
      }),
    )
      .then(async () => await this.start(id, target, image, seed))
      .then((running) => {
        const env = own();
        if (!env) throw new Error('The test environment was stopped before it was ready');
        Object.assign(env, { running, usedAt: Date.now() });
        return running;
      })
      .catch(async (err: unknown) => {
        if (own()) this.envs.delete(key);
        await this.remove(id);
        throw err;
      });
    const now = Date.now();
    const ruleKey = ruleKeyOf(target);
    this.envs.set(key, { id, key, ruleKey, owner, rule: ruleRef(target), image, seed, startedAt: now, usedAt: now, ready });
    return await ready;
  }

  status(target: RuleKey, owner: string): RuleTestEnvStatus | undefined {
    const env = this.envs.get(keyOf(target, owner));
    if (!env) return undefined;
    return {
      state: env.running ? 'running' : 'starting',
      image: env.image,
      startedAt: new Date(env.startedAt).toISOString(),
      expiresAt: new Date(this.expiresAt(env)).toISOString(),
    };
  }

  async stopRule(target: RuleKey, owner: string): Promise<boolean> {
    const env = this.envs.get(keyOf(target, owner));
    if (!env) return false;
    await this.stop(env);
    return true;
  }

  async stopAllOfRule(target: RuleKey): Promise<void> {
    await this.stopAll([...this.envs.values()].filter((env) => env.ruleKey === ruleKeyOf(target)));
  }

  async sweep(): Promise<void> {
    const now = Date.now();
    await this.stopAll([...this.envs.values()].filter((env) => env.running && now >= this.expiresAt(env)));
    try {
      const { dockerode } = (await getContainerRuntimeClient()).container;
      const filters = { label: [TEST_ENV_LABEL] };
      const [containers, networks] = await Promise.all([
        dockerode.listContainers({ all: true, filters }),
        dockerode.listNetworks({ filters }),
      ]);
      const known = new Set([...this.envs.values()].map((env) => env.id));
      const orphans = new Set(
        [...containers, ...networks].map((item) => item.Labels?.[TEST_ENV_LABEL]).filter((id): id is string => !!id && !known.has(id)),
      );
      await Promise.all(
        [...orphans].map(async (id) => {
          await this.remove(id);
        }),
      );
    } catch (err) {
      this.logger.warn(`Sweeping test environments failed: ${(err as Error).message}`);
    }
  }

  private expiresAt(env: Env): number {
    return Math.min(env.usedAt + this.profile.idleMs, env.startedAt + this.profile.maxLifetimeMs);
  }

  private async stopAll(envs: Env[]): Promise<void> {
    await Promise.all(
      envs.map(async (env) => {
        await this.stop(env);
      }),
    );
  }

  private async stop(env: Env): Promise<void> {
    if (this.envs.get(env.key) === env) this.envs.delete(env.key);
    this.logger.log(`Stopping test environment ${env.id} of ${env.rule}`);
    await env.ready.catch(() => undefined);
    await this.remove(env.id);
  }

  private async remove(id: string): Promise<void> {
    const { dockerode } = (await getContainerRuntimeClient()).container;
    const containers = await dockerode.listContainers({ all: true, filters: { label: [`${TEST_ENV_LABEL}=${id}`] } });
    await Promise.all(
      containers.map(
        async ({ Id }) =>
          await dockerode
            .getContainer(Id)
            .remove({ force: true, v: true })
            .catch(() => undefined),
      ),
    );
    await dockerode
      .getNetwork(networkOf(id))
      .remove()
      .catch(() => undefined);
  }

  private async start(id: string, target: RuleTarget, ruleImage: string, seed: string): Promise<TestEnv> {
    const began = Date.now();
    const { images } = this.profile;
    const network = networkOf(id);
    await within(pullImage(this.image, ruleImage), PULL_TIMEOUT_MS, `Pulling ${ruleImage} took longer than 5 minutes`);
    const { dockerode } = (await getContainerRuntimeClient()).container;
    await dockerode.createNetwork({ Name: network, Labels: { [TEST_ENV_LABEL]: id } });
    const container = (alias: string, image: string): GenericContainer =>
      new GenericContainer(image)
        .withName(`${network}-${alias}`)
        .withNetworkMode(network)
        .withNetworkAliases(alias)
        .withLabels({ [TEST_ENV_LABEL]: id });
    const started = async (alias: string, pending: Promise<StartedTestContainer>): Promise<StartedTestContainer> =>
      await pending.catch(async (err: unknown) => {
        const logs = await dockerode
          .getContainer(`${network}-${alias}`)
          .logs({ stdout: true, stderr: true, tail: 15 })
          .catch(() => '');
        throw new Error(`${alias} did not start: ${(err as Error).message}\n${logs.toString()}`);
      });

    const [postgres] = await allStarted([
      started(
        'postgres',
        container('postgres', images.postgres)
          .withEnvironment({ POSTGRES_PASSWORD })
          .withCopyContentToContainer([
            { content: await loadCoreSchema(), target: '/docker-entrypoint-initdb.d/00-CREATE.sql' },
            { content: seed, target: '/docker-entrypoint-initdb.d/01-SEED.sql' },
          ])
          .withWaitStrategy(Wait.forLogMessage(/database system is ready to accept connections/, 2))
          .start(),
      ),
      started(
        'nats',
        container('nats', images.nats)
          .withCommand(['--jetstream'])
          .withWaitStrategy(Wait.forLogMessage(/Server is ready/))
          .start(),
      ),
      started(
        'valkey',
        container('valkey', images.valkey)
          .withWaitStrategy(Wait.forLogMessage(/Ready to accept connections/))
          .start(),
      ),
    ]);
    const [tms, natsUtilities] = await allStarted(
      services(target, ruleImage, images).map(async ({ alias, image, ready, port, environment }) => {
        const service = container(alias, image)
          .withEnvironment({ APM_SERVICE_NAME: alias, ...environment })
          .withWaitStrategy(Wait.forLogMessage(ready));
        return await started(alias, (port ? service.withExposedPorts(port) : service).start());
      }),
    );
    const url = (service: StartedTestContainer, port: number): string => `http://${service.getHost()}:${service.getMappedPort(port)}`;
    this.logger.log(`Test environment ${id} of ${ruleRef(target)} started in ${Date.now() - began} ms`);
    return {
      tmsUrl: url(tms, 3000),
      natsUtilsUrl: url(natsUtilities, 4000),
      evaluation: async (msgId) => await evaluationOf(postgres, msgId),
    };
  }
}
