import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  CLI_NAME,
  CONFIG_DIR_NAME,
  CONTRACT_VERSION,
  DEFAULT_CDN_URL,
  HOME_DIR_NAME,
  MANIFEST_PATH,
  PACKAGE_NAME,
  getCdnUrl,
  getClientRoot,
  getConfigDir,
  getCurrentClientDir,
  getDaiHome,
  getLocalClientPath,
  getManifestUrl,
  isAutoUpdateDisabled,
} from '../config/brand.js';

describe('brand config', () => {
  it('exposes canonical defaults', () => {
    expect(CLI_NAME).toBe('dai');
    expect(PACKAGE_NAME).toBe('dai');
    expect(HOME_DIR_NAME).toBe('.dai');
    expect(CONFIG_DIR_NAME).toBe('dai');
    expect(DEFAULT_CDN_URL).toBe('https://cli-cdn.documentation.ai');
    expect(CONTRACT_VERSION).toBe(1);
    expect(MANIFEST_PATH).toBe('v1/latest.json');
  });

  it('uses default paths when env overrides are unset', () => {
    const env: NodeJS.ProcessEnv = {};
    expect(getCdnUrl(env)).toBe(DEFAULT_CDN_URL);
    expect(getManifestUrl(env)).toBe(`${DEFAULT_CDN_URL}/${MANIFEST_PATH}`);
    expect(getDaiHome(env)).toBe(path.join(os.homedir(), HOME_DIR_NAME));
    expect(getClientRoot(env)).toBe(path.join(os.homedir(), HOME_DIR_NAME, 'client'));
    expect(getCurrentClientDir(env)).toBe(
      path.join(os.homedir(), HOME_DIR_NAME, 'client', 'current'),
    );
    expect(getConfigDir(env)).toBe(path.join(os.homedir(), '.config', CONFIG_DIR_NAME));
    expect(getLocalClientPath(env)).toBeUndefined();
    expect(isAutoUpdateDisabled(env)).toBe(false);
  });

  it('respects env overrides and trims trailing slashes from CDN URL', () => {
    const env: NodeJS.ProcessEnv = {
      DAI_CDN_URL: 'http://127.0.0.1:4567///',
      DAI_HOME: '/tmp/custom-dai-home',
      DAI_CONFIG_DIR: '/tmp/custom-dai-config',
      DAI_LOCAL_CLIENT_PATH: '/tmp/local-client',
    };
    expect(getCdnUrl(env)).toBe('http://127.0.0.1:4567');
    expect(getManifestUrl(env)).toBe('http://127.0.0.1:4567/v1/latest.json');
    expect(getDaiHome(env)).toBe(path.resolve('/tmp/custom-dai-home'));
    expect(getClientRoot(env)).toBe(path.join(path.resolve('/tmp/custom-dai-home'), 'client'));
    expect(getConfigDir(env)).toBe(path.resolve('/tmp/custom-dai-config'));
    expect(getLocalClientPath(env)).toBe('/tmp/local-client');
  });

  it('respects XDG_CONFIG_HOME when DAI_CONFIG_DIR is unset', () => {
    const env: NodeJS.ProcessEnv = { XDG_CONFIG_HOME: '/tmp/xdg-config' };
    expect(getConfigDir(env)).toBe(path.join(path.resolve('/tmp/xdg-config'), CONFIG_DIR_NAME));
  });

  it('disables auto-update for DAI_DISABLE_AUTOUPDATE, DO_NOT_TRACK, or CI', () => {
    expect(isAutoUpdateDisabled({ DAI_DISABLE_AUTOUPDATE: '1' })).toBe(true);
    expect(isAutoUpdateDisabled({ DO_NOT_TRACK: '1' })).toBe(true);
    expect(isAutoUpdateDisabled({ CI: 'true' })).toBe(true);
    expect(isAutoUpdateDisabled({ DAI_DISABLE_AUTOUPDATE: '0' })).toBe(false);
  });
});
