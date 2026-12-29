import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { getClientRoot, getDaiHome, getLocalClientPath, getSpecCacheDir, isAutoUpdateDisabled } from '../config/brand.js';

describe('brand config', () => {
  it('keeps everything in ~/.dai unless DAI_HOME names another folder', () => {
    expect(getDaiHome({})).toBe(path.join(os.homedir(), '.dai'));
    const env: NodeJS.ProcessEnv = { DAI_HOME: '/tmp/custom-dai-home', DAI_LOCAL_CLIENT_PATH: '/tmp/local-client' };
    expect(getClientRoot(env)).toBe(path.resolve('/tmp/custom-dai-home/client'));
    expect(getSpecCacheDir(env)).toBe(path.resolve('/tmp/custom-dai-home/specs'));
    expect(getLocalClientPath(env)).toBe('/tmp/local-client');
  });

  it('disables the update check for DAI_DISABLE_AUTOUPDATE, DO_NOT_TRACK, or CI', () => {
    expect(isAutoUpdateDisabled({ DAI_DISABLE_AUTOUPDATE: '1' })).toBe(true);
    expect(isAutoUpdateDisabled({ DO_NOT_TRACK: '1' })).toBe(true);
    expect(isAutoUpdateDisabled({ CI: 'true' })).toBe(true);
    expect(isAutoUpdateDisabled({ DAI_DISABLE_AUTOUPDATE: '0' })).toBe(false);
  });
});
