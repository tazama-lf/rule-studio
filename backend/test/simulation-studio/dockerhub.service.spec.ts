import { Test, TestingModule } from '@nestjs/testing';
import { InternalServerErrorException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DockerHubService } from '../../src/services/simulation-studio/dockerhub/dockerhub.service';
import { FeatureFlagsService } from '../../src/common/feature-flags/feature-flags.service';

// ─── helpers ─────────────────────────────────────────────────────────────────

const TENANT_ID = 'cbe';
const NAMESPACE = 'testns';

const LOGIN_BODY = { token: 'dh-jwt-token' };

const makeRepo = (name: string) => ({
  name,
  namespace: NAMESPACE,
  repository_type: 'image',
  pull_count: 0,
  last_updated: '2026-01-01T00:00:00Z',
});

const makeTag = (name: string) => ({
  name,
  last_updated: '2026-01-01T00:00:00Z',
  digest: `sha256:${name}`,
});

const okResp = (body: unknown, headers: Record<string, string> = {}) =>
  ({
    ok: true,
    status: 200,
    statusText: 'OK',
    headers: new Headers(headers),
    json: jest.fn().mockResolvedValue(body),
  } as unknown as Response);

const failResp = (status: number, statusText = 'Error') =>
  ({
    ok: false,
    status,
    statusText,
    json: jest.fn().mockResolvedValue({}),
  } as unknown as Response);

const mockConfigService = {
  get: (key: string) =>
  ({
    IMAGE_REGISTRY_TOKEN: 'dckr_pat_test',
    IMAGE_REGISTRY_USERNAME: 'testuser',
    IMAGE_NAMESPACE: NAMESPACE,
  }[key]),
};

const mockFeaturesEnabled = {
  isDockerPublishEnabled: () => true,
  isSimStudioEnabled: () => true,
} as unknown as FeatureFlagsService;

const mockFeaturesDisabled = {
  isDockerPublishEnabled: () => false,
  isSimStudioEnabled: () => false,
} as unknown as FeatureFlagsService;

// ─── suite ───────────────────────────────────────────────────────────────────

describe('DockerHubService', () => {
  let service: DockerHubService;

  const bootService = async (
    loginResp: Response = okResp(LOGIN_BODY),
    features: FeatureFlagsService = mockFeaturesEnabled,
  ) => {
    global.fetch = jest.fn().mockResolvedValueOnce(loginResp);
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        DockerHubService,
        { provide: ConfigService, useValue: mockConfigService },
        { provide: FeatureFlagsService, useValue: features },
      ],
    }).compile();

    service = module.get(DockerHubService);
    await service.onModuleInit();
  };

  afterEach(() => {
    jest.restoreAllMocks();
  });

  // ─── onModuleInit / login ───────────────────────────────────────────────────

  describe('onModuleInit', () => {
    it('exchanges the PAT for a JWT at /v2/users/login when enabled', async () => {
      await bootService();

      const call = (global.fetch as jest.Mock).mock.calls[0];
      const [url, init] = call as [string, RequestInit];
      expect(url).toContain('/v2/users/login');
      expect(init.method).toBe('POST');
      expect(JSON.parse(init.body as string)).toEqual({
        username: 'testuser',
        password: 'dckr_pat_test',
      });
    });

    it('does not throw when Docker Hub login fails at boot; feature is marked disabled', async () => {
      global.fetch = jest.fn().mockResolvedValueOnce(failResp(401, 'Unauthorized'));
      const module: TestingModule = await Test.createTestingModule({
        providers: [
          DockerHubService,
          { provide: ConfigService, useValue: mockConfigService },
          { provide: FeatureFlagsService, useValue: mockFeaturesEnabled },
        ],
      }).compile();

      const svc = module.get(DockerHubService);
      await expect(svc.onModuleInit()).resolves.toBeUndefined();
      expect(svc.isReady()).toBe(false);
      await expect(svc.getPublishedRules(TENANT_ID)).rejects.toThrow(ServiceUnavailableException);
    });
  });

  // ─── disabled by feature flag ───────────────────────────────────────────────

  describe('when DOCKER_PUBLISH is false', () => {
    it('does not perform any Docker Hub network call at boot', async () => {
      global.fetch = jest.fn();
      const module: TestingModule = await Test.createTestingModule({
        providers: [
          DockerHubService,
          { provide: ConfigService, useValue: mockConfigService },
          { provide: FeatureFlagsService, useValue: mockFeaturesDisabled },
        ],
      }).compile();
      const svc = module.get(DockerHubService);
      await svc.onModuleInit();
      expect(global.fetch).not.toHaveBeenCalled();
      expect(svc.isReady()).toBe(false);
    });

    it('getPublishedRules throws ServiceUnavailableException', async () => {
      const module: TestingModule = await Test.createTestingModule({
        providers: [
          DockerHubService,
          { provide: ConfigService, useValue: mockConfigService },
          { provide: FeatureFlagsService, useValue: mockFeaturesDisabled },
        ],
      }).compile();
      const svc = module.get(DockerHubService);
      await svc.onModuleInit();
      await expect(svc.getPublishedRules(TENANT_ID)).rejects.toThrow(ServiceUnavailableException);
    });

    it('getTagsForRule throws ServiceUnavailableException', async () => {
      const module: TestingModule = await Test.createTestingModule({
        providers: [
          DockerHubService,
          { provide: ConfigService, useValue: mockConfigService },
          { provide: FeatureFlagsService, useValue: mockFeaturesDisabled },
        ],
      }).compile();
      const svc = module.get(DockerHubService);
      await svc.onModuleInit();
      await expect(svc.getTagsForRule(TENANT_ID, 'case105')).rejects.toThrow(ServiceUnavailableException);
    });
  });

  // ─── getPublishedRules ──────────────────────────────────────────────────────

  describe('getPublishedRules', () => {
    beforeEach(async () => {
      await bootService();
    });

    it('returns mapped rules for a single page', async () => {
      const repos = [makeRepo('cbe-case105'), makeRepo('cbe-case106')];
      (global.fetch as jest.Mock).mockResolvedValueOnce(
        okResp({ count: 2, next: null, results: repos }),
      );

      const result = await service.getPublishedRules(TENANT_ID);

      expect(result.count).toBe(2);
      expect(result.rules).toHaveLength(2);
      expect(result.rules[0].name).toBe('cbe-case105');
      expect(result.rules[1].name).toBe('cbe-case106');
    });

    it('filters out rules that do not match tenant prefix', async () => {
      const repos = [makeRepo('cbe-case105'), makeRepo('abc-case105'), makeRepo('cbe-case106')];
      (global.fetch as jest.Mock).mockResolvedValueOnce(
        okResp({ count: 3, next: null, results: repos }),
      );

      const result = await service.getPublishedRules(TENANT_ID);

      expect(result.count).toBe(2);
      expect(result.rules.map((r) => r.name)).toEqual(['cbe-case105', 'cbe-case106']);
    });

    it('follows pagination and returns all repos across pages', async () => {
      const page1Repos = [makeRepo('cbe-repo-a')];
      const page2Repos = [makeRepo('cbe-repo-b')];

      (global.fetch as jest.Mock)
        .mockResolvedValueOnce(
          okResp({ count: 2, next: 'https://hub.docker.com/v2/next-page', results: page1Repos }),
        )
        .mockResolvedValueOnce(
          okResp({ count: 2, next: null, results: page2Repos }),
        );

      const result = await service.getPublishedRules(TENANT_ID);

      expect(result.count).toBe(2);
      expect(result.rules.map((r) => r.name)).toEqual(['cbe-repo-a', 'cbe-repo-b']);
    });

    it('re-logins and retries once when the API returns 401', async () => {
      const repos = [makeRepo('cbe-case105')];
      (global.fetch as jest.Mock)
        .mockResolvedValueOnce(failResp(401, 'Unauthorized'))
        .mockResolvedValueOnce(okResp({ token: 'dh-jwt-refreshed' }))
        .mockResolvedValueOnce(okResp({ count: 1, next: null, results: repos }));

      const result = await service.getPublishedRules(TENANT_ID);

      expect(result.count).toBe(1);
      // boot login + first call (401) + re-login + retry = 4 fetches total
      expect((global.fetch as jest.Mock).mock.calls).toHaveLength(4);
    });

    it('throws InternalServerErrorException when repo fetch fails with 500', async () => {
      (global.fetch as jest.Mock).mockResolvedValueOnce(failResp(500, 'Internal Server Error'));

      await expect(service.getPublishedRules(TENANT_ID)).rejects.toThrow(InternalServerErrorException);
    });

    it('returns count equal to rules array length', async () => {
      const repos = [makeRepo('cbe-only-one')];
      (global.fetch as jest.Mock).mockResolvedValueOnce(
        okResp({ count: 1, next: null, results: repos }),
      );

      const result = await service.getPublishedRules(TENANT_ID);
      expect(result.count).toBe(result.rules.length);
    });

    it('sends the JWT as a Bearer token on API calls', async () => {
      const repos = [makeRepo('cbe-case105')];
      (global.fetch as jest.Mock).mockResolvedValueOnce(
        okResp({ count: 1, next: null, results: repos }),
      );

      await service.getPublishedRules(TENANT_ID);

      const apiCall = (global.fetch as jest.Mock).mock.calls[1];
      const [, init] = apiCall as [string, RequestInit];
      expect((init.headers as Record<string, string>).Authorization).toBe('Bearer dh-jwt-token');
    });
  });

  // ─── getTagsForRule ─────────────────────────────────────────────────────────

  describe('getTagsForRule', () => {
    const RULE = 'case105';
    const PREFIXED_RULE = `${TENANT_ID}-${RULE}`;

    beforeEach(async () => {
      await bootService();
    });

    it('returns mapped tags for a single page', async () => {
      const tags = [makeTag('latest'), makeTag('1.0.0')];
      (global.fetch as jest.Mock).mockResolvedValueOnce(
        okResp({ count: 2, next: null, results: tags }),
      );

      const result = await service.getTagsForRule(TENANT_ID, RULE);

      // service filters out 'latest'; only versioned tags are returned
      expect(result.rule).toBe(PREFIXED_RULE);
      expect(result.count).toBe(1);
      expect(result.tags[0].name).toBe('1.0.0');
    });

    it('follows pagination and returns all tags across pages', async () => {
      (global.fetch as jest.Mock)
        .mockResolvedValueOnce(
          okResp({ count: 2, next: 'https://hub.docker.com/v2/next-tags', results: [makeTag('v1')] }),
        )
        .mockResolvedValueOnce(
          okResp({ count: 2, next: null, results: [makeTag('v2')] }),
        );

      const result = await service.getTagsForRule(TENANT_ID, RULE);

      expect(result.count).toBe(2);
      expect(result.tags.map((t) => t.name)).toEqual(['v1', 'v2']);
    });

    it('throws NotFoundException when the rule repository does not exist (404)', async () => {
      (global.fetch as jest.Mock).mockResolvedValueOnce(failResp(404, 'Not Found'));

      await expect(service.getTagsForRule(TENANT_ID, RULE)).rejects.toThrow(NotFoundException);
    });

    it('NotFoundException message contains rule name and namespace', async () => {
      (global.fetch as jest.Mock).mockResolvedValueOnce(failResp(404, 'Not Found'));

      await expect(service.getTagsForRule(TENANT_ID, RULE)).rejects.toThrow(
        new RegExp(`${PREFIXED_RULE}.*${NAMESPACE}`, 's'),
      );
    });

    it('throws InternalServerErrorException on non-404 tags fetch error', async () => {
      (global.fetch as jest.Mock).mockResolvedValueOnce(failResp(500, 'Server Error'));

      await expect(service.getTagsForRule(TENANT_ID, RULE)).rejects.toThrow(InternalServerErrorException);
    });

    it('encodes special characters in rule name in the URL', async () => {
      const specialRule = 'rule/with spaces';
      (global.fetch as jest.Mock).mockResolvedValueOnce(
        okResp({ count: 0, next: null, results: [] }),
      );

      await service.getTagsForRule(TENANT_ID, specialRule);

      const tagCallUrl = (global.fetch as jest.Mock).mock.calls[1][0] as string;
      expect(tagCallUrl).not.toContain(' ');
      expect(tagCallUrl).toContain(encodeURIComponent(`${TENANT_ID}-${specialRule}`));
    });

    it('does not double-prefix a rule that is already tenant-prefixed', async () => {
      (global.fetch as jest.Mock).mockResolvedValueOnce(
        okResp({ count: 0, next: null, results: [] }),
      );

      await service.getTagsForRule(TENANT_ID, PREFIXED_RULE);

      const tagCallUrl = (global.fetch as jest.Mock).mock.calls[1][0] as string;
      expect(tagCallUrl).toContain(encodeURIComponent(PREFIXED_RULE));
    });

    it('maps each tag fields correctly (name, last_updated, digest)', async () => {
      const rawTag = { name: 'v3', last_updated: '2026-05-01T00:00:00Z', digest: 'sha256:abc' };
      (global.fetch as jest.Mock).mockResolvedValueOnce(
        okResp({ count: 1, next: null, results: [rawTag] }),
      );

      const result = await service.getTagsForRule(TENANT_ID, RULE);
      expect(result.tags[0]).toEqual({ name: 'v3', last_updated: '2026-05-01T00:00:00Z', digest: 'sha256:abc' });
    });
  });

  describe('with a registry other than Docker Hub', () => {
    const bootRegistry = async (responses: Response[], settings: Record<string, string> = {}) => {
      const fetchMock = jest.fn();
      responses.forEach((r) => fetchMock.mockResolvedValueOnce(r));
      global.fetch = fetchMock;
      const config = { get: (key: string) => ({ IMAGE_REGISTRY: 'localhost:5055', IMAGE_NAMESPACE: NAMESPACE, ...settings })[key] };
      const module: TestingModule = await Test.createTestingModule({
        providers: [
          DockerHubService,
          { provide: ConfigService, useValue: config },
          { provide: FeatureFlagsService, useValue: mockFeaturesEnabled },
        ],
      }).compile();
      service = module.get(DockerHubService);
      await service.onModuleInit();
      return fetchMock;
    };

    it('checks the registry API instead of logging in to Docker Hub', async () => {
      const fetchMock = await bootRegistry([okResp({})]);
      expect(service.isReady()).toBe(true);
      expect(fetchMock.mock.calls[0][0]).toMatch(/^https?:\/\/[^/]+:5055\/v2\/$/);
    });

    it('lists the tenant rules in the namespace from the catalog', async () => {
      await bootRegistry([
        okResp({}),
        okResp({ repositories: [`${NAMESPACE}/${TENANT_ID}-rule-021`, `${NAMESPACE}/other-rule-021`, `elsewhere/${TENANT_ID}-rule-002`] }),
      ]);
      const result = await service.getPublishedRules(TENANT_ID);
      expect(result.rules.map((r) => r.name)).toEqual([`${TENANT_ID}-rule-021`]);
      expect(result.count).toBe(1);
    });

    it('follows the catalog pages the registry links to', async () => {
      const fetchMock = await bootRegistry([
        okResp({}),
        okResp({ repositories: [`${NAMESPACE}/${TENANT_ID}-rule-001`] }, { Link: `</v2/_catalog?last=${NAMESPACE}%2F${TENANT_ID}-rule-001&n=1000>; rel="next"` }),
        okResp({ repositories: [`${NAMESPACE}/${TENANT_ID}-rule-002`] }),
      ]);
      const result = await service.getPublishedRules(TENANT_ID);
      expect(fetchMock.mock.calls[1][0]).toContain('/v2/_catalog?n=1000');
      expect(fetchMock.mock.calls[2][0]).toContain('/v2/_catalog?last=');
      expect(result.rules.map((r) => r.name)).toEqual([`${TENANT_ID}-rule-001`, `${TENANT_ID}-rule-002`]);
    });

    it('lists the tags of a rule without latest', async () => {
      const fetchMock = await bootRegistry([okResp({}), okResp({ name: `${NAMESPACE}/${TENANT_ID}-rule-021`, tags: ['4.0.0', 'latest'] })]);
      const result = await service.getTagsForRule(TENANT_ID, 'rule-021');
      expect(fetchMock.mock.calls[1][0]).toContain(`/v2/${NAMESPACE}/${TENANT_ID}-rule-021/tags/list`);
      expect(result.tags.map((t) => t.name)).toEqual(['4.0.0']);
    });

    it('follows the next page of tags', async () => {
      const next = `</v2/${NAMESPACE}/${TENANT_ID}-rule-021/tags/list?last=4.0.0&n=1>; rel="next"`;
      const fetchMock = await bootRegistry([okResp({}), okResp({ tags: ['4.0.0'] }, { Link: next }), okResp({ tags: ['5.0.0'] })]);
      const result = await service.getTagsForRule(TENANT_ID, 'rule-021');
      expect(fetchMock.mock.calls[2][0]).toContain('/tags/list?last=4.0.0&n=1');
      expect(result.tags.map((t) => t.name)).toEqual(['4.0.0', '5.0.0']);
    });

    it('follows an unquoted or relative next link from the page it came with', async () => {
      const tagsUrl = `https://harbor.corp/v2/${NAMESPACE}/${TENANT_ID}-rule-021/tags/list`;
      const first = { ...okResp({ tags: ['4.0.0'] }, { Link: '<?last=4.0.0&n=1>; rel=next' }), url: tagsUrl } as Response;
      const fetchMock = await bootRegistry([okResp({}), first, okResp({ tags: ['5.0.0'] })]);
      const result = await service.getTagsForRule(TENANT_ID, 'rule-021');
      expect(fetchMock.mock.calls[2][0]).toBe(`${tagsUrl}?last=4.0.0&n=1`);
      expect(result.tags.map((t) => t.name)).toEqual(['4.0.0', '5.0.0']);
    });

    it('reports an unknown rule as not found', async () => {
      await bootRegistry([okResp({}), failResp(404, 'Not Found')]);
      await expect(service.getTagsForRule(TENANT_ID, 'rule-999')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('uses the namespace without surrounding spaces', async () => {
      const fetchMock = await bootRegistry(
        [okResp({}), okResp({ repositories: [`${NAMESPACE}/${TENANT_ID}-rule-021`] }), okResp({ tags: ['4.0.0'] })],
        { IMAGE_NAMESPACE: ` ${NAMESPACE} ` },
      );
      expect((await service.getPublishedRules(TENANT_ID)).rules.map((r) => r.name)).toEqual([`${TENANT_ID}-rule-021`]);
      await service.getTagsForRule(TENANT_ID, 'rule-021');
      expect(fetchMock.mock.calls[2][0]).toContain(`/v2/${NAMESPACE}/${TENANT_ID}-rule-021/tags/list`);
    });

    it('answers a Bearer challenge with a token from its realm, got with the configured credentials', async () => {
      const challenge = {
        ok: false,
        status: 401,
        statusText: 'Unauthorized',
        headers: new Headers({ 'WWW-Authenticate': 'Bearer realm="https://harbor.corp/service/token",service="harbor-registry",scope="registry:catalog:*"' }),
      } as unknown as Response;
      const fetchMock = await bootRegistry([challenge, okResp({ token: 'bearer-1' }), okResp({})], {
        IMAGE_REGISTRY: 'harbor.corp',
        IMAGE_REGISTRY_USERNAME: 'robot',
        IMAGE_REGISTRY_TOKEN: 'secret',
      });
      const basic = `Basic ${Buffer.from('robot:secret').toString('base64')}`;

      expect(service.isReady()).toBe(true);
      expect(fetchMock.mock.calls[0][1].headers).toEqual({ Authorization: basic });
      expect(String(fetchMock.mock.calls[1][0])).toBe('https://harbor.corp/service/token?service=harbor-registry&scope=registry%3Acatalog%3A*');
      expect(fetchMock.mock.calls[1][1].headers).toEqual({ Authorization: basic });
      expect(fetchMock.mock.calls[2]).toEqual(['https://harbor.corp/v2/', expect.objectContaining({ headers: { Authorization: 'Bearer bearer-1' } })]);
    });

    it('stays disabled when the registry refuses the credentials without a Bearer challenge', async () => {
      const refused = { ok: false, status: 401, statusText: 'Unauthorized', headers: new Headers({ 'WWW-Authenticate': 'Basic realm="registry"' }) } as unknown as Response;
      const fetchMock = await bootRegistry([refused]);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(service.isReady()).toBe(false);
    });

    it('stays disabled when the registry does not answer', async () => {
      await bootRegistry([failResp(503, 'Unavailable')]);
      expect(service.isReady()).toBe(false);
      await expect(service.getPublishedRules(TENANT_ID)).rejects.toBeInstanceOf(ServiceUnavailableException);
    });
  });
});
