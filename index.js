#!/usr/bin/env node
/*
 * Aliyun Packages uploader Action entry
 * - Compatible with GitHub Actions and Gitea Actions (node20 runtime)
 * - Inputs via action.yml, with env fallbacks
 * - Produces outputs via GITHUB_OUTPUT
 */
/* eslint-disable no-console */
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const { URL } = require('url');

function getInput(name, required = false) {
  const key = `INPUT_${name.replace(/ /g, '_').toUpperCase()}`;
  const v = process.env[key];
  if ((v === undefined || v === '') && required) {
    console.error(`Missing required input: ${name}`);
    process.exit(2);
  }
  return v;
}

function setOutput(k, v) {
  const file = process.env.GITHUB_OUTPUT;
  if (!file) {
    // Gitea Actions also supports GITHUB_OUTPUT
    console.warn('GITHUB_OUTPUT not set; printing outputs to console only');
    console.log(`::set-output name=${k}::${v}`); // legacy fallback
    return;
  }
  fs.appendFileSync(file, `${k}=${v}\n`);
}

function base64(s) {
  return Buffer.from(s, 'utf8').toString('base64');
}

function tryParseJson(text) {
  try { return JSON.parse(text); } catch (e) {
    const i = text.indexOf('{');
    const j = text.lastIndexOf('}');
    if (i !== -1 && j !== -1 && j > i) {
      try { return JSON.parse(text.slice(i, j + 1)); } catch (_) {}
    }
  }
  return undefined;
}

function pickFile(distDir, platform, version, override) {
  if (override) {
    if (!fs.existsSync(override)) {
      console.error(`File not found: ${override}`);
      process.exit(3);
    }
    return path.resolve(override);
  }
  const dir = path.resolve(distDir || 'applications/electron/dist');
  if (!fs.existsSync(dir)) {
    console.error(`Dist directory not found: ${dir}`);
    process.exit(4);
  }
  const list = fs.readdirSync(dir).filter(n => fs.statSync(path.join(dir, n)).isFile());
  const matchers = {
    windows: [
      n => n.endsWith('.exe') && n.includes(`-${version}-win32-x64.exe`),
      n => n.endsWith('.exe') && n.includes(version),
      n => n.endsWith('.exe'),
      n => n.endsWith('.msi') && n.includes(version),
      n => n.endsWith('.msi'),
    ],
    linux: [
      n => n.endsWith('.AppImage') && n.includes(version),
      n => n.endsWith('.AppImage'),
    ],
    macos: [
      n => n.endsWith('.dmg') && n.includes(version),
      n => n.endsWith('.dmg'),
    ],
  };
  const candidates = matchers[platform];
  if (!candidates) {
    console.error(`Unsupported platform: ${platform}`);
    process.exit(5);
  }
  for (const pred of candidates) {
    const found = list.filter(pred);
    if (found.length > 0) {
      const sorted = found.map(n => ({ n, s: fs.statSync(path.join(dir, n)).size })).sort((a, b) => b.s - a.s);
      return path.join(dir, sorted[0].n);
    }
  }
  console.error(`No artifact found for platform=${platform} in ${dir}`);
  process.exit(6);
}

function encode(s) { return encodeURIComponent(s); }

function buildUrl(repoId, repoName, platform, version, fileName, versionDesc) {
  const base = `https://packages.aliyun.com/api/protocol/${repoId}/generic/${repoName}/files`;
  const remotePath = `${platform}/${version}/${fileName}`;
  const qp = `version=${encode(version)}&fileName=${encode(fileName)}&versionDescription=${encode(versionDesc || '')}`;
  return { base, remotePath, uploadUrl: `${base}/${remotePath}`, fullUrl: `${base}/${remotePath}?${qp}` };
}

function uploadMultipart({ username, password, fullUrl, filePath, fieldName = 'file', timeoutMs = 300000 }) {
  return new Promise((resolve, reject) => {
    let u; try { u = new URL(fullUrl); } catch (e) { return reject(e); }
    const isHttps = u.protocol === 'https:'; const client = isHttps ? https : http;
    const boundary = '----yunxiao_boundary_' + Math.random().toString(16).slice(2);
    const fileName = path.basename(filePath);
    let stat; try { stat = fs.statSync(filePath); } catch (e) { return reject(e); }
    const preamble = `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="${fieldName}"; filename="${fileName}"\r\n` +
      'Content-Type: application/octet-stream\r\n\r\n';
    const epilogue = `\r\n--${boundary}--\r\n`;
    const contentLength = Buffer.byteLength(preamble) + stat.size + Buffer.byteLength(epilogue);
    const options = {
      method: 'POST', hostname: u.hostname, port: u.port || (isHttps ? 443 : 80), path: u.pathname + (u.search || ''),
      headers: {
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
        'Content-Length': contentLength,
        'Accept': 'application/json',
        'Authorization': `Basic ${base64(`${username}:${password}`)}`
      },
    };
    const req = client.request(options, res => { let body = ''; res.on('data', d => body += d.toString()); res.on('end', () => resolve({ status: res.statusCode || 0, headers: res.headers, body })); });
    req.on('error', reject);
    req.setTimeout(timeoutMs, () => { try { req.destroy(new Error('Request timeout')); } catch (_) {} reject(new Error('Request timeout')); });
    try {
      req.write(preamble); const stream = fs.createReadStream(filePath);
      stream.on('error', err => { try { req.destroy(err); } catch (_) {} });
      stream.on('end', () => { try { req.write(epilogue); req.end(); } catch (e) { try { req.destroy(e); } catch (_) {} } });
      stream.pipe(req, { end: false });
    } catch (e) { try { req.destroy(e); } catch (_) {} reject(e); }
  });
}

function sleep(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }

async function main() {
  const username = getInput('username') || process.env.ALIYUN_PACKAGES_USERNAME;
  const password = getInput('password') || process.env.ALIYUN_PACKAGES_PASSWORD;
  const repoId = getInput('repository_id') || process.env.ALIYUN_PACKAGES_REPOSITORY_ID;
  const repoName = getInput('repository_name') || 'kvpac';
  const platform = getInput('platform', true);
  const version = getInput('version', true);
  const fileOverride = getInput('file');
  const distDir = getInput('dist_dir') || 'applications/electron/dist';
  const versionDesc = getInput('version_description') || `kVPAC IDE ${version} for ${platform}`;
  const timeoutMs = parseInt(getInput('timeout_ms') || '300000', 10);
  const retries = parseInt(getInput('retries') || '5', 10);
  const publicBase = getInput('public_base');

  if (!username || !password || !repoId) {
    console.error('Missing credentials or repository_id. Provide inputs or environment variables:');
    console.error('  ALIYUN_PACKAGES_USERNAME, ALIYUN_PACKAGES_PASSWORD, ALIYUN_PACKAGES_REPOSITORY_ID');
    process.exit(10);
  }

  const file = pickFile(distDir, platform, version, fileOverride);
  const fileName = path.basename(file);
  const fileStat = fs.statSync(file);
  const fileSize = fileStat.size;
  if (!fileSize || fileSize <= 0) {
    console.error(`Refuse to upload empty file: ${file}`);
    process.exit(12);
  }
  const { fullUrl, remotePath } = buildUrl(repoId, repoName, platform, version, fileName, versionDesc);

  console.log('Aliyun Upload:');
  console.log(`  Platform : ${platform}`);
  console.log(`  Version  : ${version}`);
  console.log(`  File     : ${file} (${fileSize} bytes)`);
  console.log(`  Endpoint : ${fullUrl}`);

  let attempt = 0; let last; let json;
  while (attempt < retries) {
    attempt++;
    console.log(`Attempt ${attempt}/${retries} ...`);
    try {
      last = await uploadMultipart({ username, password, fullUrl, filePath: file, timeoutMs });
      if (last.status >= 200 && last.status < 300) {
        console.log('Upload successful');
        if (last.body) console.log((last.body || '').trim());
        json = tryParseJson((last.body || '').trim());
        break;
      } else {
        console.warn(`Upload failed with status ${last.status}`);
        if (last.body) console.warn((last.body || '').slice(0, 2000));
      }
    } catch (e) {
      console.warn('Error:', e.message);
    }
    const backoff = Math.min(16000, 1000 * Math.pow(2, attempt));
    console.log(`Retry in ${backoff} ms`);
    sleep(backoff);
  }
  if (!last || !(last.status >= 200 && last.status < 300)) {
    console.error('Aliyun upload failed after retries.');
    process.exit(11);
  }

  let downloadUrl = '';
  let md5 = '', sha1 = '', sha256 = '', size = '';
  let serverPath = '';
  const raw = (last.body || '').trim();
  if (!json) json = tryParseJson(raw);
  if (json && json.data) {
    const d = json.data; downloadUrl = d.downloadUrl || ''; md5 = d.md5 || ''; sha1 = d.sha1 || ''; sha256 = d.sha256 || ''; size = `${d.size || ''}`;
  } else if (json && json.object) {
    const o = json.object; downloadUrl = o.url || downloadUrl; md5 = o.fileMd5 || md5; sha1 = o.fileSha1 || sha1; sha256 = o.fileSha256 || sha256; size = `${o.fileSize || size}`; serverPath = o.module || serverPath;
  } else if (json && (json.url || json.fileMd5 || json.fileSha1 || json.fileSha256 || json.fileSize || json.module)) {
    downloadUrl = json.url || downloadUrl; md5 = json.fileMd5 || md5; sha1 = json.fileSha1 || sha1; sha256 = json.fileSha256 || sha256; size = `${json.fileSize || size}`; serverPath = json.module || serverPath;
  } else {
    const m = raw.match(/\"downloadUrl\"\s*:\s*\"([^\"]+)\"/);
    if (m) downloadUrl = m[1];
  }

  let computedUrl = '';
  if (!downloadUrl && publicBase) {
    computedUrl = `${publicBase.replace(/\/$/, '')}/${serverPath || remotePath}`;
  }

  if (downloadUrl) console.log('Download URL:', downloadUrl);
  if (computedUrl) console.log('Computed URL:', computedUrl);

  setOutput('download_url', downloadUrl);
  setOutput('computed_url', computedUrl);
  const filePathOut = serverPath || remotePath;
  setOutput('file_path', filePathOut);
  if (md5) setOutput('md5', md5);
  if (sha1) setOutput('sha1', sha1);
  if (sha256) setOutput('sha256', sha256);
  if (size) setOutput('size', size);
  // 兼容现有工作流: 输出 file-urls (JSON 数组或空串)
  const urls = downloadUrl ? [downloadUrl] : (computedUrl ? [computedUrl] : []);
  setOutput('file-urls', urls.length ? JSON.stringify(urls) : '');
}

main().catch(e => { console.error(e); process.exit(1); });
