import { describe, it, expect } from 'vitest';
import { parsePluginSpec, FEATURED_PLUGINS } from '../market';

// 清单项的格式决定市场能不能找到插件，写错一个字符插件就会从市场里悄悄消失

describe('market 清单（FEATURED_PLUGINS）', () => {
  it('每一项都能被解析', () => {
    for (const item of FEATURED_PLUGINS) {
      expect(parsePluginSpec(item), item).not.toBeNull();
    }
  });

  it('包含 QQ 插件，并显式指定了它的目录', () => {
    const qq = FEATURED_PLUGINS.map(parsePluginSpec)
      .find(s => s?.repo === 'PenModsInstaller-Desktop');
    expect(qq).toEqual({
      owner: 'Zikuishanlu',
      repo: 'PenModsInstaller-Desktop',
      dir: 'plugins/qq/com.penmodsplugin.qq',
    });
  });
});

describe('parsePluginSpec', () => {
  it('解析 owner/repo', () => {
    expect(parsePluginSpec('skdkzzx/youdao-pen-reader')).toEqual({
      owner: 'skdkzzx', repo: 'youdao-pen-reader', dir: '',
    });
  });

  it('解析 owner/repo#目录，并去掉目录两端的斜杠', () => {
    expect(parsePluginSpec('a/b#plugins/qq/x/')).toEqual({ owner: 'a', repo: 'b', dir: 'plugins/qq/x' });
  });

  it('容忍首尾空格', () => {
    expect(parsePluginSpec('  a/b  ')?.repo).toBe('b');
  });

  it('缺少 owner 或 repo 时返回 null', () => {
    expect(parsePluginSpec('only-repo')).toBeNull();
    expect(parsePluginSpec('/repo')).toBeNull();
    expect(parsePluginSpec('')).toBeNull();
  });

  it('目录含多个层级时保留完整路径', () => {
    expect(parsePluginSpec('a/b#x/y/z')?.dir).toBe('x/y/z');
  });
});
