const editor = document.querySelector('#markdownEditor');
const validationPanel = document.querySelector('#validationPanel');
const resultPanel = document.querySelector('#resultPanel');

async function postJson(path, data) {
  const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  return { status: response.status, body: await response.json() };
}

function escapeHtml(value) {
  const div = document.createElement('div');
  div.textContent = value;
  return div.innerHTML;
}

async function validate() {
  validationPanel.innerHTML = '<div class="loading">正在校验配置…</div>';
  const { body } = await postJson('/api/validate', { markdown: editor.value });
  renderValidation(body);
  return body;
}

function renderValidation(body) {
  const items = [...body.errors || [], ...body.warnings || []];
  if (body.valid && items.length === 0) {
    validationPanel.innerHTML = '<div class="check success"><span>✓</span><div><strong>配置校验通过</strong><p>数据源结构完整，可以进行抓取预览。</p></div></div>';
    return;
  }
  validationPanel.innerHTML = items.map(item => `<div class="check ${item.level}"><span>${item.level === 'error' ? '!' : 'i'}</span><div><strong>${escapeHtml(item.path)}</strong><p>${escapeHtml(item.message)}</p></div></div>`).join('') || '<div class="check success"><span>✓</span><div><strong>配置校验通过</strong></div></div>';
}

async function preview() {
  await validate();
  resultPanel.innerHTML = '<div class="loading"><span class="spinner"></span>正在请求入口页并解析内容…</div>';
  const response = await postJson('/api/preview', { markdown: editor.value });
  const body = response.body;
  if (!body.success) {
    resultPanel.innerHTML = `<div class="failure"><span class="status-icon">×</span><div><h3>抓取未成功</h3><p>${escapeHtml(body.message || '未知错误')}</p></div></div>${renderValidationCompact(body.validation)}`;
    return;
  }
  const r = body.result;
  resultPanel.innerHTML = `
    <div class="success-banner"><span class="status-icon">✓</span><div><h3>抓取成功</h3><p>${escapeHtml(body.message)}</p></div></div>
    <div class="metric-grid">
      <div class="metric"><span>状态码</span><strong>${r.status}</strong></div>
      <div class="metric"><span>响应耗时</span><strong>${r.elapsed} ms</strong></div>
      <div class="metric"><span>内容大小</span><strong>${formatSize(r.size)}</strong></div>
      <div class="metric"><span>发现链接</span><strong>${body.links.length}</strong></div>
    </div>
    <div class="detail-grid">
      <section class="card"><h3>页面信息</h3><dl><dt>标题</dt><dd>${escapeHtml(r.title || '—')}</dd><dt>最终地址</dt><dd class="break">${escapeHtml(r.finalUrl)}</dd><dt>类型</dt><dd>${escapeHtml(r.contentType)}</dd><dt>SHA-256</dt><dd class="break mono">${r.sha256}</dd></dl></section>
      <section class="card"><h3>附件候选 <span class="count">${body.attachments.length}</span></h3><div class="list">${body.attachments.length ? body.attachments.slice(0, 20).map(link => `<a href="${escapeHtml(link)}" target="_blank">${escapeHtml(link)}</a>`).join('') : '<p class="empty">未发现附件格式链接</p>'}</div></section>
    </div>
    <section class="card links-card"><h3>发现的链接 <span class="count">${body.links.length}</span></h3><div class="link-table">${body.links.slice(0, 50).map(link => `<a href="${escapeHtml(link)}" target="_blank">${escapeHtml(link)}</a>`).join('')}</div></section>
    <section class="card"><h3>原始 HTML 预览</h3><pre class="html-preview">${escapeHtml(body.preview)}</pre></section>`;
}

function renderValidationCompact(validation) {
  if (!validation) return '';
  const items = [...(validation.errors || []), ...(validation.warnings || [])];
  return items.length ? `<div class="compact-validation">${items.map(item => `<div><strong>${escapeHtml(item.path)}</strong>：${escapeHtml(item.message)}</div>`).join('')}</div>` : '';
}

function formatSize(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / 1024 / 1024).toFixed(1) + ' MB';
}

document.querySelector('#validateButton').addEventListener('click', validate);
document.querySelector('#previewButton').addEventListener('click', preview);
document.querySelector('#resetButton').addEventListener('click', () => {
  editor.value = `---\nid: example-source\nname: 示例数据源\nenabled: true\nstart_url: https://example.com\nschedule: "0 0 6 * * *"\ntimezone: Asia/Shanghai\nversion: 1\n---\n\n## 页面流程\n\n入口页：保存入口页面 HTML。\n\n链接选择器：a[href]\n附件选择器：a[href$=".pdf"]\n字段选择器：h1, title`;
  validate();
});

validate();
