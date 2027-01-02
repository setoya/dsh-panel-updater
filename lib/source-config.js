import { messageOf, tail } from './util.js';

export const githubSegment = (value) => {
  try {
    const decoded = decodeURIComponent(value);
    if (!decoded || decoded === '.' || decoded === '..' || /[/\\]/.test(decoded)) return null;
    return encodeURIComponent(decoded);
  } catch {
    return null;
  }
};
export const rawGithubUrl = (owner, repo, ref, pathParts = [], appendIndex = true) => {
  const parts = [owner, repo, ref, ...pathParts].map(githubSegment);
  if (parts.some((item) => !item)) return null;
  const tail = appendIndex ? [...parts.slice(3), 'index.json'] : parts.slice(3);
  return `https://raw.githubusercontent.com/${parts[0]}/${parts[1]}/${parts[2]}/${tail.join('/')}`;
};
export const normalizeSource = (raw) => {
  let value = String(raw ?? '').trim();
  if (!value) return { ok: false, error: '请填写插件源地址' };
  value = value.replace(/^[<('"]+/, '').replace(/[>)'",，；;]+$/, '').trim();
  if (!value) return { ok: false, error: '请填写插件源地址' };
  if (/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/i.test(value) && !/\.(json|ya?ml)$/i.test(value)) {
    const [owner, repo] = value.split('/');
    const url = rawGithubUrl(owner, repo, 'HEAD');
    return url ? { ok: true, url, shorthand: 'github' } : { ok: false, error: 'GitHub 仓库名格式不正确' };
  }
  if (/^(www\.)?github\.com\//i.test(value)) value = `https://${value}`;
  else if (/^[a-z0-9.-]+\.[a-z]{2,}(?::\d+)?(?:[/?#]|$)/i.test(value) && !/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
    value = `https://${value}`;
  }
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return { ok: false, error: `无法识别这个地址：${String(raw).slice(0, 120)}` };
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, error: '插件源必须是 http(s) 地址或 GitHub 仓库' };
  }
  if (parsed.username || parsed.password) return { ok: false, error: '地址里不要包含用户名或密码' };
  parsed.hash = '';
  if (/^www\.github\.com$/i.test(parsed.hostname)) parsed.hostname = 'github.com';
  if (/^github\.com$/i.test(parsed.hostname)) {
    const parts = parsed.pathname.split('/').filter(Boolean);
    if (parts.length === 2) {
      const url = rawGithubUrl(parts[0], parts[1], 'HEAD');
      return url ? { ok: true, url, shorthand: 'github' } : { ok: false, error: 'GitHub 仓库名格式不正确' };
    }
    if (parts.length >= 4 && parts[2] === 'tree') {
      const rest = parts.slice(4);
      const pointsToFile = rest.length > 0 && /\.(json|ya?ml)$/i.test(rest[rest.length - 1]);
      const url = rawGithubUrl(parts[0], parts[1], parts[3], rest, !pointsToFile);
      return url ? { ok: true, url, shorthand: 'github' } : { ok: false, error: 'GitHub 地址格式不正确' };
    }
    if (parts.length >= 5 && parts[2] === 'blob') {
      const url = rawGithubUrl(parts[0], parts[1], parts[3], parts.slice(4), false);
      return url ? { ok: true, url, shorthand: 'github' } : { ok: false, error: 'GitHub 地址格式不正确' };
    }
    return { ok: false, error: 'GitHub 地址请填仓库链接、tree/blob 链接或 owner/repo' };
  }
  if (/^raw\.githubusercontent\.com$/i.test(parsed.hostname)) {
    const parts = parsed.pathname.split('/').filter(Boolean);
    const clean = parts.map(githubSegment);
    if (parts.length < 3 || clean.some((item) => !item)) return { ok: false, error: 'GitHub 文件地址格式不正确' };
    const last = parts[parts.length - 1] ?? '';
    if (!/\.[a-z0-9]+$/i.test(last)) clean.push('index.json');
    parsed.pathname = `/${clean.join('/')}`;
  }
  return { ok: true, url: parsed.href };
};
export const sourceKey = (url) => {
  try {
    return new URL(url).href;
  } catch {
    return String(url ?? '');
  }
};


export const manageSources = async (ctx, action, url, urls) => {
  const market = ctx.get('pluginMarket');
  if (!market) return { ok: false, error: '市场服务不可用' };
  let current = [];
  try {
    const listed = market.listIndexes();
    if (!Array.isArray(listed)) throw new Error('pluginMarket.listIndexes() did not return an array');
    current = listed.filter((item) => item && typeof item.url === 'string').map((item) => item.url);
  } catch (error) {
    return { ok: false, error: messageOf(error) };
  }
  const rawList = Array.isArray(urls) ? urls : url === undefined ? [] : [url];
  const inputs = rawList
    .flatMap((item) => String(item ?? '').split(/[\s,，;；]+/))
    .map((item) => item.trim())
    .filter(Boolean);
  if (inputs.length === 0) return { ok: false, error: '请填写插件源地址' };
  if (inputs.length > 32) return { ok: false, error: '一次最多添加 32 个源' };
  const normalized = [];
  for (const input of inputs) {
    const parsed = normalizeSource(input);
    if (!parsed.ok) return parsed;
    normalized.push(parsed.url);
  }
  const existing = new Set(current.map(sourceKey));
  let added = [];
  let removed = [];
  let next;
  if (action === 'add') {
    added = [...new Set(normalized)].filter((item) => !existing.has(sourceKey(item)));
    if (added.length === 0) {
      return { ok: false, error: inputs.length === 1 ? '这个源已经在列表里了' : '这些源都已在列表里了' };
    }
    if (current.length + added.length > 32) return { ok: false, error: '插件源最多保留 32 个' };
    next = [...current, ...added];
  } else if (action === 'remove') {
    const wanted = new Set(normalized.map(sourceKey));
    removed = current.filter((item) => wanted.has(sourceKey(item)));
    next = current.filter((item) => !wanted.has(sourceKey(item)));
    if (removed.length === 0) return { ok: false, error: '没有找到这个源' };
  } else {
    return { ok: false, error: '未知操作' };
  }
  try {
    await market.setIndexes(next);
  } catch (error) {
    return { ok: false, error: messageOf(error) };
  }
  return { ok: true, sources: next, added, removed };
};
