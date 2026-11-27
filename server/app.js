const http = require('http');
const fs = require('fs');
const path = require('path');
const https = require('https');
const httpModule = require('http');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT || 3000);

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function parseFrontmatter(markdown) {
  if (!markdown.startsWith('---')) return { meta: {}, body: markdown };
  const end = markdown.indexOf('\n---', 3);
  if (end < 0) return { meta: {}, body: markdown };
  const raw = markdown.slice(3, end).trim();
  const meta = {};
  for (const line of raw.split('\n')) {
    const match = line.match(/^([\w-]+)\s*:\s*(.*?)\s*$/);
    if (!match) continue;
    let value = match[2];
    if (/^(true|false)$/i.test(value)) value = /^true$/i.test(value);
    else if (/^-?\d+(\.\d+)?$/.test(value)) value = Number(value);
    else if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    meta[match[1]] = value;
  }
  return { meta, body: markdown.slice(end + 4).trim() };
}

function parseBodyRules(body) {
  const result = { links: {}, fields: {}, attachments: {} };
  const linkMatch = body.match(/链接选择器\s*[：:]\s*([^\n]+)/);
  const fieldsMatch = body.match(/字段选择器\s*[：:]\s*([^\n]+)/);
  const attachmentMatch = body.match(/附件选择器\s*[：:]\s*([^\n]+)/);
  if (linkMatch) result.links.selector = linkMatch[1].trim();
  if (fieldsMatch) result.fields.selector = fieldsMatch[1].trim();
  if (attachmentMatch) result.attachments.selector = attachmentMatch[1].trim();
  return result;
}

function validateMarkdown(markdown) {
  const errors = [];
  const warnings = [];
  const { meta, body } = parseFrontmatter(markdown);
  if (!meta.id) errors.push({ path: 'frontmatter.id', level: 'error', message: '缺少数据源 ID' });
  else if (!/^[a-z0-9][a-z0-9_-]*$/i.test(meta.id)) errors.push({ path: 'frontmatter.id', level: 'error', message: 'ID 只能包含字母、数字、下划线和短横线' });
  if (!meta.name) errors.push({ path: 'frontmatter.name', level: 'error', message: '缺少数据源名称' });
  if (!meta.start_url) errors.push({ path: 'frontmatter.start_url', level: 'error', message: '缺少起始 URL' });
  else if (!/^https?:\/\//i.test(meta.start_url)) errors.push({ path: 'frontmatter.start_url', level: 'error', message: '起始 URL 必须以 http:// 或 https:// 开头' });
  if (!meta.timezone) warnings.push({ path: 'frontmatter.timezone', level: 'warning', message: '建议填写时区，例如 Asia/Shanghai' });
  if (!body.trim()) warnings.push({ path: 'body', level: 'warning', message: '正文采集规则为空，预览只能抓取入口页' });
  const rules = parseBodyRules(body);
  if (!rules.links.selector) warnings.push({ path: 'body.links', level: 'warning', message: '未配置链接选择器，无法发现详情页或附件链接' });
  return { valid: errors.length === 0, meta, rules, errors, warnings };
}

function getHtml(url, timeoutMs = 15000) {
  return new Promise((resolve) => {
    let target;
    try { target = new URL(url); } catch { resolve({ ok: false, error: 'URL 格式无效' }); return; }
    if (!['http:', 'https:'].includes(target.protocol)) { resolve({ ok: false, error: '仅允许 HTTP/HTTPS URL' }); return; }
    const started = Date.now();
    const client = target.protocol === 'https:' ? https : httpModule;
    const req = client.get(target, { headers: { 'User-Agent': 'DataSourceStudio/1.0 (public data preview)' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        const redirected = new URL(res.headers.location, target).toString();
        getHtml(redirected, timeoutMs).then(resolve);
        return;
      }
      let data = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { data += chunk; if (data.length > 3 * 1024 * 1024) res.destroy(); });
      res.on('end', () => {
        resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, elapsed: Date.now() - started, headers: res.headers, html: data, finalUrl: target.toString(), size: Buffer.byteLength(data) });
      });
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error('请求超时')));
    req.on('error', error => resolve({ ok: false, error: error.message, elapsed: Date.now() - started }));
  });
}

function absoluteLinks(html, baseUrl) {
  const links = [];
  const regex = /(?:href|src)=["']([^"'#]+)["']/gi;
  let match;
  while ((match = regex.exec(html)) && links.length < 500) {
    try {
      const href = match[1].trim();
      if (!href || href.startsWith('javascript:') || href.startsWith('mailto:')) continue;
      const url = new URL(href, baseUrl).toString();
      if (!links.includes(url)) links.push(url);
    } catch {}
  }
  return links;
}

function titleFromHtml(html) {
  const match = html.match(/<title[^>]*>(.*?)<\/title>/is);
  return match ? match[1].replace(/\s+/g, ' ').replace(/<[^>]+>/g, '').trim() : '';
}

async function readBody(req) {
  let body = '';
  for await (const chunk of req) body += chunk;
  try { return JSON.parse(body || '{}'); } catch { return {}; }
}

async function handleApi(req, res, pathname) {
  if (req.method === 'POST' && pathname === '/api/validate') {
    const body = await readBody(req);
    sendJson(res, 200, validateMarkdown(String(body.markdown || '')));
    return;
  }
  if (req.method === 'POST' && pathname === '/api/preview') {
    const body = await readBody(req);
    const markdown = String(body.markdown || '');
    const validation = validateMarkdown(markdown);
    if (!validation.valid) { sendJson(res, 400, { ...validation, success: false, message: '配置校验未通过' }); return; }
    const result = await getHtml(validation.meta.start_url);
    if (!result.ok) { sendJson(res, 200, { success: false, validation, result, message: '抓取失败：' + (result.error || ('HTTP ' + result.status)) }); return; }
    const allLinks = absoluteLinks(result.html, result.finalUrl);
    const attachmentExtensions = /\.(pdf|docx?|xlsx?|pptx?|zip|rar|7z|txt|csv|xml|json)$/i;
    const attachments = allLinks.filter(url => attachmentExtensions.test(new URL(url).pathname));
    const hash = crypto.createHash('sha256').update(result.html).digest('hex');
    sendJson(res, 200, {
      success: true,
      validation,
      result: { status: result.status, elapsed: result.elapsed, size: result.size, finalUrl: result.finalUrl, contentType: result.headers['content-type'] || '', title: titleFromHtml(result.html), sha256: hash },
      links: allLinks.slice(0, 100),
      attachments,
      preview: result.html.slice(0, 4000),
      message: '抓取成功，已发现 ' + allLinks.length + ' 个链接和 ' + attachments.length + ' 个附件候选'
    });
    return;
  }
  sendJson(res, 404, { error: 'API 不存在' });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname.startsWith('/api/')) { await handleApi(req, res, url.pathname); return; }
  const relative = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, '');
  const file = path.resolve(PUBLIC_DIR, relative);
  if (!file.startsWith(PUBLIC_DIR)) { res.writeHead(403); res.end('Forbidden'); return; }
  fs.readFile(file, (error, data) => {
    if (error) { res.writeHead(404); res.end('Not found'); return; }
    const ext = path.extname(file).toLowerCase();
    const type = { '.html':'text/html; charset=utf-8', '.css':'text/css; charset=utf-8', '.js':'application/javascript; charset=utf-8', '.json':'application/json; charset=utf-8' }[ext] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type });
    res.end(data);
  });
});

server.listen(PORT, () => console.log(`Data Source Studio running at http://localhost:${PORT}`));
