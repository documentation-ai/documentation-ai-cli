import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { getClientRoot, getDaiHome, getPreviewAppPath, getSpecCacheDir, isUpdateCheckDisabled } from '../config/brand.js';

describe('brand config', () => {
  it('keeps everything in ~/.dai unless DAI_HOME names another folder', () => {
    expect(getDaiHome({})).toBe(path.join(os.homedir(), '.dai'));
    const env: NodeJS.ProcessEnv = { DAI_HOME: '/tmp/custom-dai-home', DAI_PREVIEW_APP_PATH: '/tmp/preview-app' };
    expect(getClientRoot(env)).toBe(path.resolve('/tmp/custom-dai-home/client'));
    expect(getSpecCacheDir(env)).toBe(path.resolve('/tmp/custom-dai-home/specs'));
    expect(getPreviewAppPath(env)).toBe('/tmp/preview-app');
  });

  it('disables the update check for DAI_NO_UPDATE_CHECK, DO_NOT_TRACK, or CI', () => {
    expect(isUpdateCheckDisabled({ DAI_NO_UPDATE_CHECK: '1' })).toBe(true);
    expect(isUpdateCheckDisabled({ DO_NOT_TRACK: '1' })).toBe(true);
    expect(isUpdateCheckDisabled({ CI: 'true' })).toBe(true);
    expect(isUpdateCheckDisabled({ DAI_NO_UPDATE_CHECK: '0' })).toBe(false);
  });
});
