import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadCoreSchema } from '../../src/services/simulation-studio/ephemeral-env/sql-migrations';

describe('loadCoreSchema', () => {
  const cwd = process.cwd();
  const sqlDir = process.env.TAZAMA_SQL_DIR;
  let root: string;
  let fetchMock: jest.SpiedFunction<typeof fetch>;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'core-schema-spec-'));
    mkdirSync(join(root, 'rule-pipeline'));
    mkdirSync(join(root, 'sql', 'base'), { recursive: true });
    writeFileSync(join(root, 'sql', 'base', '00-CREATE.sql'), 'from TAZAMA_SQL_DIR');
    process.chdir(root);
    fetchMock = jest.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('from GitHub'));
    delete process.env.TAZAMA_SQL_DIR;
  });

  afterEach(() => {
    process.chdir(cwd);
    jest.restoreAllMocks();
    if (sqlDir === undefined) delete process.env.TAZAMA_SQL_DIR;
    else process.env.TAZAMA_SQL_DIR = sqlDir;
    rmSync(root, { recursive: true, force: true });
  });

  it('uses the schema bundled in the backend image, without GitHub', async () => {
    writeFileSync(join(root, 'rule-pipeline', 'core-schema.sql'), 'bundled');

    expect(await loadCoreSchema()).toBe('bundled');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('prefers TAZAMA_SQL_DIR', async () => {
    writeFileSync(join(root, 'rule-pipeline', 'core-schema.sql'), 'bundled');
    process.env.TAZAMA_SQL_DIR = join(root, 'sql');

    expect(await loadCoreSchema()).toBe('from TAZAMA_SQL_DIR');
  });

  it('falls back to GitHub outside the image', async () => {
    expect(await loadCoreSchema()).toBe('from GitHub');
  });
});
