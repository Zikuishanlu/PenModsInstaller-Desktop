/**
 * 插件市场：读取内置清单里各仓库的 metadata.json（PenMods 插件清单）
 *
 * 市场内容 = FEATURED_PLUGINS 里的仓库（不再扫某个账号下的全部仓库）。
 * GitHub 没有插件话题（topics）时，只能靠内容识别，因此这里做了两级探测：
 *   1. 仓库根目录 metadata.json
 *   2. 一级子目录（plugin/ plugins/ src/ app/）里的 metadata.json
 * 插件放在更深的目录、或者仓库里还有别的 metadata.json 时，在清单里用
 * `owner/repo#目录` 直接指定插件目录，跳过探测。
 */
import {
  getRepo, listContents, readRepoText, rawUrl, repoZipUrl,
  type GhRepo, type GhContent,
} from './github';
import { dirname, resolveName, type PluginMeta } from './plugin-install';

/** 市场清单里的一项 */
export interface PluginSpec {
  owner: string;
  repo: string;
  /** 插件目录（相对仓库根）；未指定时自动探测 */
  dir: string;
}

/**
 * 解析清单项：`owner/repo` 或 `owner/repo#插件目录`。
 * 目录两端的斜杠会被去掉；格式不对返回 null。
 */
export function parsePluginSpec(spec: string): PluginSpec | null {
  const m = /^\s*([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)(?:#(.*))?\s*$/.exec(spec);
  if (!m) return null;
  return { owner: m[1], repo: m[2], dir: (m[3] || '').replace(/^\/+|\/+$/g, '') };
}

export interface MarketPlugin {
  key: string;
  owner: string;
  repo: string;
  branch: string;
  name: string;
  installName: string;
  version: string;
  author: string;
  description: string;
  stars: number;
  updatedAt: string;
  zipUrl: string;
  iconUrl?: string;
  metaDir: string;
  meta: PluginMeta;
}

/**
 * 插件市场的内容就是这些仓库，想加减插件改这个数组。
 * 每项写 `owner/repo`；插件不在仓库根目录（或一级子目录）时写成
 * `owner/repo#插件目录`。来自不同作者的插件也能在同一个市场里看到。
 */
export const FEATURED_PLUGINS = [
  'skdkzzx/youdao-pen-reader',
  'Haikure/BiliPocket',
  'fjw2664658647-source/penmods-qqmusic',
  // QQ 插件放在本仓库的二级目录下，直接指定目录
  'Zikuishanlu/PenModsInstaller-Desktop#plugins/qq/com.penmodsplugin.qq',
];

const pluginCache = new Map<string, { at: number; data: MarketPlugin[] }>();
const CACHE_TTL = 5 * 60 * 1000;

async function mapLimit<T, R>(items: T[], limit: number, fn: (t: T) => Promise<R>): Promise<(R | null)[]> {
  const out: (R | null)[] = new Array(items.length).fill(null);
  let idx = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const i = idx++;
      if (i >= items.length) return;
      try { out[i] = await fn(items[i]); } catch { out[i] = null; }
    }
  });
  await Promise.all(workers);
  return out;
}

/**
 * 探测单个仓库是不是插件仓库。dir 是清单里显式指定的插件目录，传了就不再探测。
 */
export async function inspectPlugin(owner: string, repo: GhRepo, dir = ''): Promise<MarketPlugin | null> {
  let metaPath = '';
  let metaText = '';

  if (dir) {
    metaPath = dir + '/metadata.json';
  } else {
    let root: GhContent[];
    try {
      root = await listContents(owner, repo.name);
    } catch (e) {
      console.warn('[market] listContents 失败', repo.name, e instanceof Error ? e.message : String(e));
      return null;
    }
    const hasRootMeta = root.some(c => c.type === 'file' && c.name === 'metadata.json');

    if (hasRootMeta) {
      metaPath = 'metadata.json';
    } else {
      const candidates = root
        .filter(c => c.type === 'dir')
        .filter(c => /^(plugin|plugins|src|app|source)$/i.test(c.name) || /plugin/i.test(c.name));
      for (const sub of candidates.slice(0, 2)) {
        let listing: GhContent[] = [];
        try { listing = await listContents(owner, repo.name, sub.name); } catch { continue; }
        const hit = listing.find(c => c.type === 'file' && c.name === 'metadata.json');
        if (hit) { metaPath = sub.name + '/metadata.json'; break; }
      }
      if (!metaPath) return null;
    }
  }

  try {
    metaText = await readRepoText(owner, repo.name, repo.default_branch, metaPath);
  } catch (e) {
    console.warn('[market] 读取 metadata 失败', repo.name, metaPath, e instanceof Error ? e.message : String(e));
    return null;
  }
  let meta: PluginMeta;
  try {
    meta = JSON.parse(metaText) as PluginMeta;
  } catch (e) {
    console.warn('[market] metadata 解析失败', repo.name, metaText.slice(0, 80));
    return null;
  }

  const metaDir = dirname(metaPath);
  const iconFile = /plugins\/[^/]+\/(.+)$/i.exec(String(meta.icon || ''))?.[1] || 'icon.png';
  const iconUrl = rawUrl(owner, repo.name, repo.default_branch, metaDir ? `${metaDir}/${iconFile}` : iconFile);

  return {
    key: `${owner}/${repo.name}`,
    owner,
    repo: repo.name,
    branch: repo.default_branch,
    name: String(meta.name || repo.name),
    // 与真正安装时用的规则保持一致（icon 里的目录 → metadata 所在目录名 → id），
    // 否则装完以后市场会因为它算出来的目录名和设备上的对不上而显示「未安装」
    installName: resolveName(meta, metaDir),
    version: String(meta.version || ''),
    author: String(meta.author || owner),
    description: String(meta.description || repo.description || ''),
    stars: repo.stargazers_count,
    updatedAt: repo.pushed_at || repo.updated_at,
    zipUrl: repoZipUrl(owner, repo.name, repo.default_branch),
    iconUrl,
    metaDir,
    meta,
  };
}

export async function discoverPlugins(
  force = false,
  onProgress?: (msg: string) => void,
): Promise<MarketPlugin[]> {
  const cacheKey = 'featured';
  const cached = pluginCache.get(cacheKey);
  if (!force && cached && Date.now() - cached.at < CACHE_TTL) return cached.data;

  onProgress?.(`正在读取内置插件清单（${FEATURED_PLUGINS.length} 个仓库）…`);
  const failures: string[] = [];
  const found = await mapLimit(FEATURED_PLUGINS, 3, async (item) => {
    const spec = parsePluginSpec(item);
    if (!spec) return null;
    try {
      return await inspectPlugin(spec.owner, await getRepo(spec.owner, spec.repo), spec.dir);
    } catch (e) {
      failures.push(`${item}：${e instanceof Error ? e.message : String(e)}`);
      return null;
    }
  });

  // 全部仓库都没读成功时不要假装「市场是空的」——把原因抛出去，页面才能显示错误
  if (failures.length >= FEATURED_PLUGINS.length) {
    throw new Error(`读不到内置插件清单，${failures.length} 个仓库全部失败。${failures[0]}`);
  }

  const data = found
    .filter((x): x is MarketPlugin => !!x)
    .sort((a, b) => b.stars - a.stars || a.name.localeCompare(b.name));
  pluginCache.set(cacheKey, { at: Date.now(), data });
  return data;
}
