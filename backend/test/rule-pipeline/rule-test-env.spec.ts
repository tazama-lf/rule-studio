import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

interface Spec {
  image: string;
  name?: string;
  network?: string;
  aliases: string[];
  labels?: Record<string, string>;
  environment?: Record<string, string>;
  command?: string[];
  ports: number[];
  files: Array<{ content: string; target: string }>;
}

const mockStarted: Spec[] = [];
const mockFailing = new Set<string>();
const mockDelayed = new Map<string, Promise<void>>();
const mockExec = jest.fn<(command: string[]) => Promise<{ stdout: string; stderr: string; exitCode: number }>>();
const mockRemoved: string[] = [];
const mockDockerode = {
  createNetwork: jest.fn<(options: unknown) => Promise<void>>(),
  listContainers: jest.fn<(options: { filters: { label: string[] } }) => Promise<Array<{ Id: string; Labels: Record<string, string> }>>>(),
  listNetworks: jest.fn<(options: unknown) => Promise<Array<{ Labels: Record<string, string> }>>>(),
  getContainer: jest.fn<(id: string) => unknown>(),
  getNetwork: jest.fn<(name: string) => unknown>(),
};

jest.mock('testcontainers', () => {
  class GenericContainer {
    private readonly spec: Spec;
    constructor(image: string) {
      this.spec = { image, aliases: [], ports: [], files: [] };
    }
    withName(name: string): this {
      this.spec.name = name;
      return this;
    }
    withNetworkMode(network: string): this {
      this.spec.network = network;
      return this;
    }
    withNetworkAliases(...aliases: string[]): this {
      this.spec.aliases.push(...aliases);
      return this;
    }
    withLabels(labels: Record<string, string>): this {
      this.spec.labels = labels;
      return this;
    }
    withEnvironment(environment: Record<string, string>): this {
      this.spec.environment = environment;
      return this;
    }
    withCommand(command: string[]): this {
      this.spec.command = command;
      return this;
    }
    withCopyContentToContainer(files: Array<{ content: string; target: string }>): this {
      this.spec.files.push(...files);
      return this;
    }
    withExposedPorts(...ports: number[]): this {
      this.spec.ports.push(...ports);
      return this;
    }
    withWaitStrategy(): this {
      return this;
    }
    async start(): Promise<unknown> {
      await mockDelayed.get(this.spec.aliases[0]);
      if (mockFailing.has(this.spec.aliases[0])) throw new Error('Log stream ended and message "/Connected to nats/" was not received');
      mockStarted.push(this.spec);
      return { getHost: () => 'host.docker.internal', getMappedPort: (port: number) => 30_000 + port, exec: mockExec };
    }
  }
  return {
    GenericContainer,
    Wait: { forLogMessage: () => ({}) },
    getContainerRuntimeClient: async () => ({ container: { dockerode: mockDockerode } }),
  };
});
jest.mock('../../src/services/rule-pipeline/rule-pipeline.service', () => ({ pullImage: jest.fn() }));
jest.mock('../../src/services/simulation-studio/ephemeral-env/sql-migrations', () => ({ loadCoreSchema: jest.fn() }));

import { loadArtifactProfile } from '../../src/services/rule-pipeline/artifact-profile';
import { pullImage } from '../../src/services/rule-pipeline/rule-pipeline.service';
import { RuleTestEnvs, seedSql, TEST_ENV_LABEL } from '../../src/services/rule-pipeline/rule-test-env';
import { loadCoreSchema } from '../../src/services/simulation-studio/ephemeral-env/sql-migrations';

const config = { id: '021@4.0.0', cfg: '4.0.0', desc: "Debtor's history", config: { bands: [{ subRuleRef: '.01' }], exitConditions: [{ subRuleRef: '.x01' }] } };
const target = { ruleId: '021', version: '4.0.0', tenantId: 'tenant-1', txtp: 'pacs.002.001.12', config };
const other = { ...target, ruleId: '901', config: { ...config, id: '901@4.0.0' } };
const image = 'localhost:5055/tazama/tenant-1-rule-021@sha256:aaa';
const profile = loadArtifactProfile({});
const envs = (limit = 2): RuleTestEnvs => new RuleTestEnvs({ ...profile.testEnv, limit }, profile.image, true);
const networks = (): string[] => mockDockerode.createNetwork.mock.calls.map(([options]) => (options as { Name: string }).Name);
const idOf = (network: string): string => network.replace('trs-test-', '');
const flush = async (): Promise<void> => await new Promise((resolve) => setImmediate(resolve));
const settle = async (): Promise<void> => {
  for (let tick = 0; tick < 10; tick += 1) await flush();
};
const removed = (network: string): string[] => [`${idOf(network)}-container`, network];
const gate = (): { wait: Promise<void>; open: () => void } => {
  let open = (): void => undefined;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
};

describe('seedSql', () => {
  it("seeds only this rule, the event-flow rule, a typology of the two and a network map that routes the rule's transaction type to it", () => {
    const sql = seedSql(target);
    const inserted = [...sql.matchAll(/insert into (\w+) \(configuration\) values \('(.*)'\);/g)].map(([, table, json]) => ({
      table,
      row: JSON.parse(json.replace(/''/g, "'")) as Record<string, any>,
    }));

    expect(sql.startsWith('\\connect configuration\n')).toBe(true);
    expect(inserted.map(({ table, row }) => `${table} ${row.id ?? row.cfg}`)).toEqual([
      'rule 021@4.0.0',
      'rule EFRuP@4.0.0',
      'typology typology-processor',
      'network_map 1.0.0',
    ]);
    expect(inserted.every(({ row }) => row.tenantId === 'DEFAULT')).toBe(true);
    expect(inserted[0].row.desc).toBe("Debtor's history");
    expect(inserted[2].row).toMatchObject({ cfg: 'trs-021@4.0.0', workflow: { flowProcessor: 'EFRuP@4.0.0' } });
    expect(inserted[3].row).toMatchObject({
      active: true,
      messages: [
        {
          txTp: 'pacs.002.001.12',
          typologies: [{ cfg: 'trs-021@4.0.0', rules: [{ id: '021@4.0.0', cfg: '4.0.0' }, { id: 'EFRuP@4.0.0', cfg: 'none' }] }],
        },
      ],
    });
  });
});

describe('RuleTestEnvs', () => {
  beforeEach(() => {
    mockStarted.length = 0;
    mockRemoved.length = 0;
    mockFailing.clear();
    mockDelayed.clear();
    mockDockerode.createNetwork.mockReset().mockResolvedValue(undefined);
    mockDockerode.getContainer.mockImplementation((id) => ({
      remove: async () => {
        mockRemoved.push(id);
      },
      logs: async () => Buffer.from('Error: boom'),
    }));
    mockDockerode.getNetwork.mockImplementation((name) => ({
      remove: async () => {
        mockRemoved.push(name);
      },
    }));
    mockDockerode.listContainers.mockImplementation(async ({ filters }) => {
      const [, id] = filters.label[0].split('=');
      return id ? [{ Id: `${id}-container`, Labels: { [TEST_ENV_LABEL]: id } }] : [];
    });
    mockDockerode.listNetworks.mockResolvedValue([]);
    (loadCoreSchema as jest.Mock<() => Promise<string>>).mockResolvedValue('create database configuration;');
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('starts a labelled Tazama on its own network with only this rule in it, and hands its endpoints to the run', async () => {
    const endpoints = await envs().run(target, image, async (env) => env);

    expect(pullImage).toHaveBeenCalledWith(profile.image, image);
    const [network] = networks();
    expect(network).toMatch(/^trs-test-[0-9a-f]{8}$/);
    const id = idOf(network);
    expect(mockDockerode.createNetwork).toHaveBeenCalledWith({ Name: network, Labels: { [TEST_ENV_LABEL]: id } });
    expect(mockStarted.map((s) => s.aliases[0])).toEqual([
      'postgres',
      'nats',
      'valkey',
      'tms',
      'nats-utilities',
      'event-director',
      'event-flow',
      'rule',
      'typology-processor',
      'event-adjudicator',
    ]);
    expect(mockStarted.every((s) => s.network === network && s.labels?.[TEST_ENV_LABEL] === id && s.name === `${network}-${s.aliases[0]}`)).toBe(true);
    expect(mockStarted.filter((s) => s.ports.length).map((s) => `${s.aliases[0]}:${s.ports.join()}`)).toEqual(['tms:3000', 'nats-utilities:4000']);
    const byAlias = Object.fromEntries(mockStarted.map((s) => [s.aliases[0], s]));
    expect(byAlias.postgres.files.map((f) => f.target)).toEqual(['/docker-entrypoint-initdb.d/00-CREATE.sql', '/docker-entrypoint-initdb.d/01-SEED.sql']);
    expect(byAlias.postgres.files[1].content).toBe(seedSql(target));
    expect(byAlias.rule).toMatchObject({ image, environment: expect.objectContaining({ RULE_NAME: '021', RULE_VERSION: '4.0.0', APM_SERVICE_NAME: 'rule' }) });
    expect(byAlias.tms.environment).toMatchObject({ AUTHENTICATED: 'false', PRODUCER_STREAM: 'event-director', EVENT_HISTORY_DATABASE_HOST: 'postgres' });
    expect(byAlias.tms.image).toBe('tazamaorg/tms-service:rc');
    expect(endpoints).toMatchObject({ tmsUrl: 'http://host.docker.internal:33000', natsUtilsUrl: 'http://host.docker.internal:34000' });
  });

  it('reads an evaluation from its own database', async () => {
    mockExec.mockResolvedValueOnce({ stdout: '{"report":{"status":"NALT"}}\n', stderr: '', exitCode: 0 }).mockResolvedValueOnce({ stdout: '', stderr: '', exitCode: 0 });

    await envs().run(target, image, async (env) => {
      await expect(env.evaluation('abc123')).resolves.toEqual({ report: { status: 'NALT' } });
      await expect(env.evaluation('missing')).resolves.toBeUndefined();
      await expect(env.evaluation("x' or '1'='1")).rejects.toThrow('is not a message id');
    });
    expect(mockExec).toHaveBeenCalledWith(['psql', '-U', 'postgres', '-d', 'evaluation', '-At', '-c', "select evaluation from evaluation where messageid = 'abc123'"]);
  });

  it('removes the environment right after each run, whether the run passed or failed, and starts a fresh one every time', async () => {
    const testEnvs = envs();
    await expect(testEnvs.run(target, image, async () => 'done')).resolves.toBe('done');
    await settle();
    expect(mockRemoved).toEqual(expect.arrayContaining(removed(networks()[0])));

    await expect(
      testEnvs.run(target, image, async () => {
        throw new Error('No evaluation for m1 within 60 s');
      }),
    ).rejects.toThrow('No evaluation for m1 within 60 s');
    await settle();
    expect(networks()).toHaveLength(2);
    expect(mockRemoved).toEqual(expect.arrayContaining(removed(networks()[1])));
  });

  it('counts an environment until it is removed, and refuses a run over the limit', async () => {
    const testEnvs = envs(1);
    const work = gate();
    const networkRemoved = gate();
    const first = testEnvs.run(other, image, async () => await work.wait);
    await settle();

    await expect(testEnvs.run(target, image, async () => 'second')).rejects.toThrow('1 test environments are running (901@4.0.0); try again in a minute');
    mockDockerode.getNetwork.mockImplementationOnce(() => ({ remove: async () => await networkRemoved.wait }));
    work.open();
    await first;
    await settle();
    await expect(testEnvs.run(target, image, async () => 'second')).rejects.toThrow('1 test environments are running');

    networkRemoved.open();
    await settle();
    await expect(testEnvs.run(target, image, async () => 'second')).resolves.toBe('second');
  });

  it('waits for every container of a group to start or fail before it removes the environment', async () => {
    const natsStarted = gate();
    mockDelayed.set('nats', natsStarted.wait);
    mockFailing.add('postgres');
    const running = envs().run(target, image, async () => 'never');
    await flush();
    expect(mockRemoved).toEqual([]);

    natsStarted.open();
    await expect(running).rejects.toThrow('postgres did not start');
    await settle();
    expect(mockStarted.map((s) => s.aliases[0])).toEqual(['valkey', 'nats']);
    expect(mockRemoved).toEqual(expect.arrayContaining(removed(networks()[0])));
  });

  it('removes everything it started when a service does not start, and says which one', async () => {
    mockFailing.add('event-adjudicator');
    const work = jest.fn<() => Promise<void>>();

    await expect(envs().run(target, image, work)).rejects.toThrow(/event-adjudicator did not start: Log stream ended.*\nError: boom/s);
    await settle();
    expect(work).not.toHaveBeenCalled();
    expect(mockRemoved).toEqual(expect.arrayContaining(removed(networks()[0])));
  });

  it('sweeps away what no running environment owns, but not one that starts while it lists the leftovers', async () => {
    const testEnvs = envs();
    mockDockerode.listContainers.mockResolvedValueOnce([{ Id: 'old', Labels: { [TEST_ENV_LABEL]: 'deadbeef' } }]);
    mockDockerode.listNetworks.mockResolvedValueOnce([{ Labels: { [TEST_ENV_LABEL]: 'cafebabe' } }]);
    await testEnvs.sweep();
    expect(mockRemoved).toEqual(expect.arrayContaining(['deadbeef-container', 'trs-test-deadbeef', 'cafebabe-container', 'trs-test-cafebabe']));

    mockRemoved.length = 0;
    const work = gate();
    let running: Promise<unknown> | undefined;
    mockDockerode.listContainers.mockImplementationOnce(async () => {
      running = testEnvs.run(target, image, async () => await work.wait);
      await settle();
      return [{ Id: 'new', Labels: { [TEST_ENV_LABEL]: idOf(networks()[0]) } }];
    });
    await testEnvs.sweep();
    expect(mockRemoved).toEqual([]);
    work.open();
    await running;
  });

  it('only sweeps when the pipeline is on, and removes running environments on shutdown', async () => {
    await new RuleTestEnvs(profile.testEnv, profile.image, false).onModuleInit();
    expect(mockDockerode.listContainers).not.toHaveBeenCalled();

    const testEnvs = envs();
    await testEnvs.onModuleInit();
    expect(mockDockerode.listContainers).toHaveBeenCalledWith({ all: true, filters: { label: [TEST_ENV_LABEL] } });
    const work = gate();
    const running = testEnvs.run(target, image, async () => await work.wait);
    await settle();
    await testEnvs.onModuleDestroy();
    expect(mockRemoved).toEqual(expect.arrayContaining(removed(networks()[0])));
    work.open();
    await running;
  });
});
