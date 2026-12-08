import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const api = '/api/reviews';
const keyPattern = /^[a-f0-9]{48}$/;
const commentIdPattern = /^[a-f0-9]{32}$/;
const limitSnapshot = 8 * 1024 * 1024;
const hash = (value) => createHash('sha256').update(value).digest('hex');

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function readJson(req, limit) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') {
    throw new RequestError(415, '请求须使用 JSON');
  }
  if (Number(req.headers['content-length']) > limit) throw new RequestError(413, '内容超过大小限制');
  let size = 0;
  const chunks = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) {
      req.resume();
      throw new RequestError(413, '内容超过大小限制');
    }
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (body && typeof body === 'object') return body;
  } catch {}
  throw new RequestError(400, 'JSON 格式无效');
}

function validSnapshot(snapshot) {
  const release = snapshot?.release;
  return snapshot?.format === 'productspace-share-v1' &&
    typeof snapshot.projectName === 'string' && typeof release?.id === 'string' &&
    typeof release.name === 'string' && typeof release.version === 'string' &&
    typeof release.createdAt === 'string' && Array.isArray(snapshot.pages) &&
    snapshot.pages.length > 0 &&
    new Set(snapshot.pages.map((page) => page?.pageId)).size === snapshot.pages.length &&
    snapshot.pages.every((page) => page && ['id', 'pageId', 'revisionId', 'pageName', 'versionLabel', 'html'].every((key) =>
      typeof page[key] === 'string') && page.releaseId === release.id &&
      (page.documentation === undefined || typeof page.documentation === 'string') &&
      (page.documentBindings === undefined || (Array.isArray(page.documentBindings) && page.documentBindings.every(binding =>
        binding && ['sectionId', 'elementId', 'selector', 'label'].every(key => typeof binding[key] === 'string')))));
}

async function readStored(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function saveStored(file, value) {
  const temporary = file + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temporary, JSON.stringify(value), { mode: 0o600 });
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
}

function reply(res, status, body) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff'
  });
  res.end(JSON.stringify(body));
}

export function reviewMiddleware() {
  const directory = resolve(process.env.PRODUCTSPACE_REVIEW_DIR || join(homedir(), '.productspace', 'reviews'));
  const writes = new Map();
  const rateLimits = new Map();

  function writeInOrder(id, work) {
    const next = (writes.get(id) ?? Promise.resolve()).catch(() => {}).then(work);
    writes.set(id, next);
    return next.finally(() => {
      if (writes.get(id) === next) writes.delete(id);
    });
  }

  function checkWrite(req) {
    const origin = req.headers.origin;
    const fetchSite = req.headers['sec-fetch-site'];
    if ((origin && URL.canParse(origin) && new URL(origin).host !== req.headers.host) ||
        (origin && !URL.canParse(origin)) || (fetchSite && fetchSite !== 'same-origin')) {
      throw new RequestError(403, '请从评审页面提交');
    }
    const now = Date.now();
    const bucket = now - now % 60_000;
    if (rateLimits.get('bucket') !== bucket) {
      rateLimits.clear();
      rateLimits.set('bucket', bucket);
    }
    const key = req.method + ':' + req.socket.remoteAddress;
    const count = (rateLimits.get(key) ?? 0) + 1;
    rateLimits.set(key, count);
    if (count > (req.method === 'PUT' ? 15 : 120)) {
      throw new RequestError(429, '操作太频繁，请稍后重试');
    }
  }

  async function handle(req, res, url) {
    const [id, resource, extra] = url.pathname.slice(api.length + 1).split('/');
    if (!keyPattern.test(id) || extra !== undefined || (resource !== undefined && !['comments', 'latest'].includes(resource))) {
      throw new RequestError(404, '评审链接不存在');
    }
    const aliasFile = join(directory, id + '.latest.json');
    if (resource === 'latest') {
      if (req.method === 'GET') {
        const alias = await readStored(aliasFile);
        if (!alias) throw new RequestError(404, '最新发布链接不存在');
        if (!await readStored(join(directory,alias.target + '.json'))) throw new RequestError(404, '当前发布的评审链接已撤销');
        return reply(res,200,{reviewId:alias.target});
      }
      if (req.method === 'DELETE') {
        const owner = req.headers['x-review-owner'];
        await writeInOrder(id,async () => {
          const alias = await readStored(aliasFile);
          if (!alias) return;
          if (!keyPattern.test(owner ?? '') || alias.owner !== hash(owner)) throw new RequestError(403,'链接管理凭据无效');
          await rm(aliasFile);
        });
        return reply(res,200,{id});
      }
      if (req.method !== 'PUT') throw new RequestError(405,'不支持的操作');
      const owner = req.headers['x-review-owner'];
      const body = await readJson(req,4096);
      if (!keyPattern.test(owner ?? '') || !keyPattern.test(body.target ?? '') || !keyPattern.test(body.targetOwner ?? '')) throw new RequestError(400,'链接凭据无效');
      await writeInOrder(id,async () => {
        const target = await readStored(join(directory,body.target + '.json'));
        if (!target || target.owner !== hash(body.targetOwner)) throw new RequestError(403,'无法关联此评审版本');
        const existing = await readStored(aliasFile);
        if (existing && existing.owner !== hash(owner)) throw new RequestError(403,'链接管理凭据无效');
        await mkdir(directory,{recursive:true,mode:0o700});
        await saveStored(aliasFile,{owner:hash(owner),target:body.target});
      });
      return reply(res,200,{reviewId:body.target});
    }
    const snapshotFile = join(directory, id + '.json');
    const commentsFile = join(directory, id + '.comments.json');
    if (req.method === 'PUT' && !resource) {
      const owner = req.headers['x-review-owner'];
      if (!keyPattern.test(owner ?? '')) throw new RequestError(400, '链接管理凭据无效');
      const snapshot = await readJson(req, limitSnapshot);
      if (!validSnapshot(snapshot)) throw new RequestError(400, '快照格式无效');
      await writeInOrder(id, async () => {
        await mkdir(directory, { recursive: true, mode: 0o700 });
        const saved = await readStored(snapshotFile);
        if (saved) {
          if (saved.owner !== hash(owner) || saved.snapshot.release.id !== snapshot.release.id) {
            throw new RequestError(409, '链接标识冲突');
          }
        } else {
          await saveStored(snapshotFile, { owner: hash(owner), snapshot });
        }
      });
      return reply(res, 200, { id });
    }
    if (req.method === 'DELETE' && !resource) {
      await writeInOrder(id, async () => {
        const saved = await readStored(snapshotFile);
        if (!saved) return;
        const owner = req.headers['x-review-owner'];
        if (!keyPattern.test(owner ?? '') || hash(owner) !== saved.owner) {
          throw new RequestError(403, '只有链接创建者可以撤销评审链接');
        }
        await rm(commentsFile, { force: true });
        await rm(snapshotFile);
      });
      return reply(res, 200, { id });
    }

    const saved = await readStored(snapshotFile);
    if (!saved) throw new RequestError(404, '评审链接已失效或不存在');
    if (req.method === 'GET' && !resource) return reply(res, 200, saved.snapshot);

    const pageId = url.searchParams.get('page');
    if (!resource || !saved.snapshot.pages.some((page) => page.pageId === pageId)) {
      throw new RequestError(404, '评审页面不存在');
    }
    if (req.method === 'GET') {
      const comments = await readStored(commentsFile) ?? [];
      return reply(res, 200, comments.filter((comment) => comment.pageId === pageId));
    }
    if (req.method === 'PATCH') {
      const owner = req.headers['x-review-owner'];
      if (!keyPattern.test(owner ?? '') || hash(owner) !== saved.owner) throw new RequestError(403,'只有链接创建者可以处理评论');
      const body = await readJson(req,4096);
      if (!commentIdPattern.test(body.id ?? '') || !['Open','Resolved'].includes(body.status)) throw new RequestError(400,'评论状态无效');
      const updated = await writeInOrder(id,async () => {
        if (!await readStored(snapshotFile)) throw new RequestError(404,'评审链接已撤销');
        const comments = await readStored(commentsFile) ?? [];
        const comment = comments.find(item => item.id === body.id && item.pageId === pageId);
        if (!comment) throw new RequestError(404,'评论不存在');
        comment.status = body.status;
        await saveStored(commentsFile,comments);
        return comment;
      });
      return reply(res,200,updated);
    }
    if (req.method !== 'POST') throw new RequestError(405, '不支持的操作');
    const body = await readJson(req, 24 * 1024);
    const author = typeof body.author === 'string' ? body.author.trim() : '';
    const content = typeof body.content === 'string' ? body.content.trim() : '';
    if (typeof body.id !== 'string' || !commentIdPattern.test(body.id) ||
        !author || author.length > 40 || !content || content.length > 2000) {
      throw new RequestError(400, '请填写昵称（最多 40 字）和评论（最多 2000 字）');
    }
    const comment = await writeInOrder(id, async () => {
      if (!await readStored(snapshotFile)) throw new RequestError(404, '评审链接已撤销');
      const comments = await readStored(commentsFile) ?? [];
      const existing = comments.find((comment) => comment.id === body.id);
      if (existing) {
        if (existing.pageId !== pageId || existing.author !== author || existing.content !== content) {
          throw new RequestError(409, '评论标识冲突');
        }
        return existing;
      }
      if (comments.length >= 1000) throw new RequestError(409, '此版本的评论已达上限');
      const created = { id: body.id, pageId, author, content, status: 'Open', releaseId: saved.snapshot.release.id, version: saved.snapshot.release.version, createdAt: new Date().toISOString() };
      await saveStored(commentsFile, [...comments, created]);
      return created;
    });
    return reply(res, 201, comment);
  }

  return (req, res, next) => {
    const url = new URL(req.url || '/', 'http://localhost');
    if (url.pathname !== api && !url.pathname.startsWith(api + '/')) return next();
    if (url.pathname === api && req.method === 'GET') return reply(res, 200, { reviews: true });
    Promise.resolve().then(() => {
      if (['POST', 'PUT', 'DELETE', 'PATCH'].includes(req.method)) checkWrite(req);
      return handle(req, res, url);
    }).catch((error) => {
      if (!(error instanceof RequestError)) console.error('Review storage:', error);
      if (!res.destroyed) reply(res, error.status ?? 500, error.status ? error.message : '评审服务暂时无法保存或读取数据');
    });
  };
}
