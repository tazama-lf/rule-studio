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
  let now: number;

  beforeEach(() => {
    mockStarted.length = 0;
    mockRemoved.length = 0;
    mockFailing.clear();
    mockDelayed.clear();
    now = Date.parse('2026-11-29T10:00:00Z');
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    mockDockerode.createNetwork.mockResolvedValue(undefined);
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

  it('starts a labelled Tazama on its own network with only this rule in it, and returns its endpoints', async () => {
    const env = await envs().acquire(target, image, 'u1');

    expect(pullImage).toHaveBeenCalledWith(profile.image, image);
    const [network] = networks();
    expect(network).toMatch(/^trs-test-[0-9a-f]{8}$/);
    const id = network.replace('trs-test-', '');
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
    expect(env).toMatchObject({ tmsUrl: 'http://host.docker.internal:33000', natsUtilsUrl: 'http://host.docker.internal:34000' });
  });

  it('reads an evaluation from its own database', async () => {
    const env = await envs().acquire(target, image, 'u1');
    mockExec.mockResolvedValueOnce({ stdout: '{"report":{"status":"NALT"}}\n', stderr: '', exitCode: 0 }).mockResolvedValueOnce({ stdout: '', stderr: '', exitCode: 0 });

    await expect(env.evaluation('abc123')).resolves.toEqual({ report: { status: 'NALT' } });
    await expect(env.evaluation('missing')).resolves.toBeUndefined();
    expect(mockExec).toHaveBeenCalledWith(['psql', '-U', 'postgres', '-d', 'evaluation', '-At', '-c', "select evaluation from evaluation where messageid = 'abc123'"]);
    await expect(env.evaluation("x' or '1'='1")).rejects.toThrow('is not a message id');
  });

  it('reuses a running environment for the same image, and replaces it for a new image or another rule of the same user', async () => {
    const testEnvs = envs();
    const first = await testEnvs.acquire(target, image, 'u1');
    now += 60_000;
    await expect(testEnvs.acquire(target, image, 'u1')).resolves.toBe(first);
    expect(networks()).toHaveLength(1);
    expect(testEnvs.status(target, 'u1')).toMatchObject({ state: 'running', image, expiresAt: new Date(now + 15 * 60_000).toISOString() });

    const [firstNetwork] = networks();
    await testEnvs.acquire(target, `${image}b`, 'u1');
    expect(mockRemoved).toEqual(expect.arrayContaining([`${firstNetwork.replace('trs-test-', '')}-container`, firstNetwork]));

    await testEnvs.acquire(other, image, 'u1');
    expect(testEnvs.status(target, 'u1')).toBeUndefined();
    expect(testEnvs.status(other, 'u1')).toMatchObject({ state: 'running' });
    expect(networks()).toHaveLength(3);
  });

  it("gives each user their own environment of a rule, and stops a user's own or, after a new build, all of them", async () => {
    const testEnvs = envs(3);
    const first = await testEnvs.acquire(target, image, 'u1');
    await expect(testEnvs.acquire(target, image, 'u2')).resolves.not.toBe(first);
    expect(networks()).toHaveLength(2);

    await expect(testEnvs.stopRule(target, 'u1')).resolves.toBe(true);
    expect(testEnvs.status(target, 'u1')).toBeUndefined();
    expect(testEnvs.status(target, 'u2')).toMatchObject({ state: 'running' });

    await testEnvs.acquire(target, image, 'u1');
    await testEnvs.acquire(other, image, 'u3');
    await testEnvs.stopAllOfRule(target);
    expect(testEnvs.status(target, 'u1')).toBeUndefined();
    expect(testEnvs.status(target, 'u2')).toBeUndefined();
    expect(testEnvs.status(other, 'u3')).toMatchObject({ state: 'running' });
  });

  it('replaces an environment when the rule config changed since it started', async () => {
    const testEnvs = envs();
    const first = await testEnvs.acquire(target, image, 'u1');
    const changed = { ...target, config: { ...config, config: { ...config.config, bands: [{ subRuleRef: '.02' }] } } };

    await expect(testEnvs.acquire(changed, image, 'u1')).resolves.not.toBe(first);
    expect(networks()).toHaveLength(2);
    expect(mockStarted.filter((s) => s.aliases[0] === 'postgres').at(-1)?.files[1].content).toBe(seedSql(changed));
  });

  it('stops an environment that is still starting only once what it created is removed, and fails its run', async () => {
    const testEnvs = envs();
    const pulled = gate();
    (pullImage as jest.Mock<() => Promise<void>>).mockReturnValueOnce(pulled.wait);
    const starting = testEnvs.acquire(target, image, 'u1');
    const failed = expect(starting).rejects.toThrow('The test environment was stopped before it was ready');
    let stopped = false;
    const stopping = testEnvs.stopRule(target, 'u1').then((result) => {
      stopped = true;
      return result;
    });
    await flush();
    expect(stopped).toBe(false);
    expect(testEnvs.status(target, 'u1')).toBeUndefined();

    pulled.open();
    await expect(stopping).resolves.toBe(true);
    const [network] = networks();
    expect(mockRemoved).toEqual(expect.arrayContaining([`${idOf(network)}-container`, network]));
    await failed;
  });

  it('waits for every container of a group to start or fail before it removes the environment', async () => {
    const testEnvs = envs();
    const natsStarted = gate();
    mockDelayed.set('nats', natsStarted.wait);
    mockFailing.add('postgres');
    const starting = testEnvs.acquire(target, image, 'u1');
    await flush();
    expect(mockRemoved).toEqual([]);

    natsStarted.open();
    await expect(starting).rejects.toThrow('postgres did not start');
    expect(mockStarted.map((s) => s.aliases[0])).toEqual(['valkey', 'nats']);
    expect(mockRemoved).toEqual(expect.arrayContaining([`${idOf(networks()[0])}-container`, networks()[0]]));
  });

  it('refuses a new environment while the limit of other users runs, and says when one stops', async () => {
    const testEnvs = envs(1);
    await testEnvs.acquire(other, image, 'u2');

    await expect(testEnvs.acquire(target, image, 'u1')).rejects.toThrow('1 test environments are running (901@4.0.0); one stops by 2026-11-29T10:15:00.000Z');
    expect(networks()).toHaveLength(1);
  });

  it('removes everything it started when a service does not start, and says which one', async () => {
    const testEnvs = envs();
    mockFailing.add('event-adjudicator');

    await expect(testEnvs.acquire(target, image, 'u1')).rejects.toThrow(/event-adjudicator did not start: Log stream ended.*\nError: boom/s);
    const [network] = networks();
    expect(mockRemoved).toEqual(expect.arrayContaining([`${network.replace('trs-test-', '')}-container`, network]));
    expect(testEnvs.status(target, 'u1')).toBeUndefined();
  });

  it('stops an environment when asked, after 15 idle minutes or after an hour, and removes what no environment owns', async () => {
    const testEnvs = envs();
    await testEnvs.acquire(target, image, 'u1');
    await expect(testEnvs.stopRule(target, 'u1')).resolves.toBe(true);
    await expect(testEnvs.stopRule(target, 'u1')).resolves.toBe(false);

    await testEnvs.acquire(target, image, 'u1');
    now += 14 * 60_000;
    await testEnvs.sweep();
    expect(testEnvs.status(target, 'u1')).toBeDefined();
    now += 2 * 60_000;
    await testEnvs.sweep();
    expect(testEnvs.status(target, 'u1')).toBeUndefined();

    await testEnvs.acquire(target, image, 'u1');
    for (let run = 0; run < 4; run += 1) {
      now += 12 * 60_000;
      await testEnvs.acquire(target, image, 'u1');
    }
    expect(networks()).toHaveLength(3);
    now += 13 * 60_000;
    await testEnvs.sweep();
    expect(testEnvs.status(target, 'u1')).toBeUndefined();
    await testEnvs.acquire(target, image, 'u1');
    expect(networks()).toHaveLength(4);

    mockRemoved.length = 0;
    mockDockerode.listContainers.mockResolvedValueOnce([{ Id: 'old', Labels: { [TEST_ENV_LABEL]: 'deadbeef' } }]);
    mockDockerode.listNetworks.mockResolvedValueOnce([{ Labels: { [TEST_ENV_LABEL]: 'cafebabe' } }]);
    await testEnvs.sweep();
    expect(mockRemoved).toEqual(expect.arrayContaining(['deadbeef-container', 'trs-test-deadbeef', 'cafebabe-container', 'trs-test-cafebabe']));
  });

  it('does not sweep away an environment that starts while it lists the leftovers', async () => {
    const testEnvs = envs();
    let starting: Promise<unknown> | undefined;
    mockDockerode.listContainers.mockImplementationOnce(async () => {
      starting = testEnvs.acquire(target, image, 'u1');
      await flush();
      return [{ Id: 'new', Labels: { [TEST_ENV_LABEL]: idOf(networks()[0]) } }];
    });

    await testEnvs.sweep();
    await starting;
    expect(mockRemoved).toEqual([]);
    expect(testEnvs.status(target, 'u1')).toMatchObject({ state: 'running' });
  });

  it('only sweeps when the pipeline is on', async () => {
    await new RuleTestEnvs(profile.testEnv, profile.image, false).onModuleInit();
    expect(mockDockerode.listContainers).not.toHaveBeenCalled();

    const testEnvs = envs();
    await testEnvs.onModuleInit();
    expect(mockDockerode.listContainers).toHaveBeenCalledWith({ all: true, filters: { label: [TEST_ENV_LABEL] } });
    await testEnvs.acquire(target, image, 'u1');
    await testEnvs.onModuleDestroy();
    expect(testEnvs.status(target, 'u1')).toBeUndefined();
  });
});
