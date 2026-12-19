// 轻量 API 封装：统一错误信息提取。

async function parseResponse(res) {
  const text = await res.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!res.ok) {
    const detail = data && (data.detail || data.message);
    const fallback = text ? text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160) : '';
    const message = typeof detail === 'string' && detail
      ? detail
      : (fallback ? `请求失败（${res.status}）：${fallback}` : `请求失败（${res.status}）`);
    const error = new Error(message);
    error.status = res.status;
    throw error;
  }
  return data;
}

export async function apiGet(path) {
  const res = await fetch(path, { headers: { Accept: 'application/json' } });
  return parseResponse(res);
}

export async function apiSend(path, method, body) {
  const res = await fetch(path, {
    method,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return parseResponse(res);
}

export async function apiUploadFile(file) {
  const filename = encodeURIComponent(file.name || '未命名文件');
  const res = await fetch(`/api/extract/file?filename=${filename}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      Accept: 'application/json',
    },
    body: file,
  });
  return parseResponse(res);
}

export async function apiUploadBlob(path, blob, contentType = 'application/octet-stream') {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': contentType, Accept: 'application/json' },
    body: blob,
  });
  return parseResponse(res);
}

export const api = {
  health: () => apiGet('/api/health'),
  uploadFile: (file) => apiUploadFile(file),
  samples: () => apiGet('/api/samples'),
  sample: (id) => apiGet(`/api/samples/${encodeURIComponent(id)}`),
  createMaterial: (payload) => apiSend('/api/materials', 'POST', payload),
  generatePack: (materialId, options) => apiSend('/api/packs/generate', 'POST', { material_id: materialId, options }),
  listPacks: () => apiGet('/api/packs'),
  getPack: (id) => apiGet(`/api/packs/${encodeURIComponent(id)}`),
  updatePack: (id, patch) => apiSend(`/api/packs/${encodeURIComponent(id)}`, 'PATCH', patch),
  deletePack: (id) => apiSend(`/api/packs/${encodeURIComponent(id)}`, 'DELETE'),
  grade: (packId, questionId, payload) => apiSend(`/api/packs/${encodeURIComponent(packId)}/questions/${encodeURIComponent(questionId)}/grade`, 'POST', payload),
  stats: (packId) => apiGet(`/api/packs/${encodeURIComponent(packId)}/stats`),
  llmSettings: () => apiGet('/api/llm/settings'),
  saveLlmSettings: (payload) => apiSend('/api/llm/settings', 'PUT', payload),
  clearLlmSettings: () => apiSend('/api/llm/settings', 'DELETE'),
  testLlm: (payload) => apiSend('/api/llm/test', 'POST', payload),
  getProgress: (packId) => apiGet(`/api/packs/${encodeURIComponent(packId)}/progress`),
  saveProgress: (packId, progress) => apiSend(`/api/packs/${encodeURIComponent(packId)}/progress`, 'PUT', progress),
  dataInfo: () => apiGet('/api/data/info'),
  restoreBackup: (file) => apiUploadBlob('/api/data/restore', file, 'application/zip'),
  openDataFolder: () => apiSend('/api/data/open-folder', 'POST', {}),
};
