
import puppeteer from 'puppeteer-core';
import http from 'node:http';
let captured = '';
const server = http.createServer((req, res) => {
  if (req.method === 'OPTIONS') { res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }); res.end(); return; }
  let body = ''; req.on('data', (c) => (body += c));
  req.on('end', () => {
    if (!captured) captured = body;
    res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' });
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '好，按结算规则处理。' } }] }));
  });
});
await new Promise((r) => server.listen(8803, '127.0.0.1', r));

const browser = await puppeteer.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: 'new', protocolTimeout: 180000, userDataDir: '/tmp/ps-kb', args: ['--no-sandbox','--disable-gpu','--no-first-run','--disable-dev-shm-usage'] });
const page = await browser.newPage();
await page.setViewport({ width: 1600, height: 1000 });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BASE = 'http://127.0.0.1:4173/#';
const dump = (store) => page.evaluate(async (s) => { const req = indexedDB.open('productspace'); const db = await new Promise((r) => { req.onsuccess = () => r(req.result); }); return await new Promise((res) => { const g = db.transaction(s, 'readonly').objectStore(s).getAll(); g.onsuccess = () => res(g.result); }); }, store);

await page.goto(BASE + '/projects', { waitUntil: 'networkidle2' });
await sleep(600);
await page.evaluate(async () => { const dbs = await indexedDB.databases(); for (const d of dbs) { if (d.name) await new Promise((r) => { const q = indexedDB.deleteDatabase(d.name); q.onsuccess = () => r(); q.onerror = () => r(); q.onblocked = () => r(); }); } });
await page.reload({ waitUntil: 'networkidle2' });
await sleep(1800);
/* 建个项目 */
await page.evaluate(() => { const b = Array.from(document.querySelectorAll('button')).find((x) => x.textContent.includes('新建项目')); if (b) b.click(); });
await sleep(500);
await page.evaluate(() => { const i = document.querySelector('.modal input'); const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set; set.call(i, '土方运输'); i.dispatchEvent(new Event('input', { bubbles: true })); const btn = Array.from(document.querySelectorAll('.modal button')).find((b) => b.textContent.includes('创建')); if (btn) btn.click(); });
await sleep(1500);
const proj = (await dump('projects'))[0];
const ws = (await dump('workspaces'))[0];

/* 写一条知识库文档 + 配一个 provider */
await page.evaluate(async ({ wsId }) => {
  const req = indexedDB.open('productspace'); const db = await new Promise((r) => { req.onsuccess = () => r(req.result); });
  await new Promise((res) => {
    const tx = db.transaction(['providers', 'knowledge'], 'readwrite');
    tx.objectStore('providers').put({ id: 'prv_mock', workspaceId: wsId, name: 'Mock', kind: 'openai', baseUrl: 'http://127.0.0.1:8803/v1', model: 'mock-1', apiKey: 'sk-mock', isDefault: true, createdAt: new Date().toISOString() });
    tx.objectStore('knowledge').put({ id: 'k1', projectId: null, title: '土方结算规则 v2', source: 'paste', url: null, content: '土方运输按吨公里计价：单价 0.85 元/吨公里。空驶补贴为运费的 30%。异常运单需人工复核后才能结算，超载部分不计费。', chars: 60, tags: ['结算'], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
    tx.oncomplete = () => res();
  });
}, { wsId: ws.id });
await page.reload({ waitUntil: 'networkidle2' });
await sleep(2000);
/* 打开编辑器（需要页面：新建项目时可能自带页面） */
await page.evaluate(async ({ pid }) => {
  const req = indexedDB.open('productspace'); const db = await new Promise((r) => { req.onsuccess = () => r(req.result); });
  await new Promise((res) => {
    const tx = db.transaction('pages', 'readwrite');
    tx.objectStore('pages').put({ id: 'pg_test', projectId: pid, moduleId: null, name: '首页', path: '', draftHtml: '<!DOCTYPE html><html><head><meta charset="utf-8"><title>首页</title></head><body><h1>首页</h1><button class="btn">结算</button></body></html>', draftUpdatedAt: null, sortOrder: 0, currentRevisionId: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
    tx.oncomplete = () => res();
  });
}, { pid: proj.id });
const pages0 = await dump('pages');
console.log('页面数:', pages0.length, pages0.map((p) => p.name).join(','));
await page.goto(BASE + '/projects/' + proj.id + '/editor/' + pages0[0].id, { waitUntil: 'networkidle2' });
await page.reload({ waitUntil: 'networkidle2' });
await sleep(4000);
await page.evaluate(() => { const ta = document.querySelector('.chat textarea'); const set = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set; set.call(ta, '结算单价和空驶补贴怎么算'); ta.dispatchEvent(new Event('input', { bubbles: true })); });
await sleep(200);
await page.evaluate(() => document.querySelector('.chat__send').click());
await sleep(5000);
const hasKb = captured.includes('# 知识库摘录');
const idx = captured.indexOf('# 知识库摘录');
console.log('请求体含知识库段落:', hasKb);
console.log('注入内容:', JSON.stringify(captured.slice(idx, idx + 260)));
await browser.close(); server.close();
