/* ===== 全站备份 / 恢复 backup-restore.js =====
 *
 * 入口：门户首页（index.html）右上角「🗄 备份 / 恢复」按钮。
 *
 *   备份：把云端 app_data_store 整表（所有应用的所有数据集）导出成一个 JSON，
 *         上传到云存储「系统备份/」目录，文件名带时间戳。
 *   恢复：列出「系统备份/」下的历史备份，选一个时间点，覆盖整表恢复所有应用数据。
 *         必须输入密码 + 二次确认；执行前会自动再生成一份"恢复前快照"，便于回滚。
 *
 * 只依赖两样东西（都在门户页已加载的兼容层里）：
 *   - CloudBase RDB REST：https://{env}.api.tcloudbasegateway.com/v1/rdb/rest/app_data_store
 *   - window.supabase.storage.from(bucket)：上传 / 列目录 / 签名下载
 *
 * 恢复完成后会在本机写入标记 __cb_restore_at__，
 * cloudbase-sync.js 下次启动时看到该标记会丢弃本机缓存与版本号，强制以云端为准，
 * 避免"本机旧数据版本更新"把刚恢复出来的数据又顶回去。
 */
(function () {
  'use strict';

  var TABLE = 'app_data_store';
  var BACKUP_DIR = '系统备份';
  var SCHEMA = 'office-backup-v1';
  var PASSWORD = window.OFFICE_BACKUP_PASSWORD || '2601'; // 与云端数据管理工具一致，可被全局变量覆盖
  var PAGE = 200;
  var TIMEOUT = 30000;
  var PART_BYTES = 3 * 1024 * 1024; // 单个分片字节数（云存储单文件默认上限 5MB，留足余量）

  function pad3(n) { return n < 10 ? '00' + n : (n < 100 ? '0' + n : String(n)); }

  // ===== 基础工具 =====
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function withTimeout(p, ms, msg) {
    return Promise.race([p, new Promise(function (_, rej) {
      setTimeout(function () { rej(new Error(msg || '请求超时')); }, ms);
    })]);
  }
  function env() { return window.CLOUDBASE_ENV || ''; }
  function restBase() { return 'https://' + env() + '.api.tcloudbasegateway.com/v1/rdb/rest/' + TABLE; }
  function stamp() {
    var d = new Date();
    function p(n) { return (n < 10 ? '0' : '') + n; }
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' +
      p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
  }
  function fmtTime(v) {
    if (!v) return '时间未知';
    var d = new Date(v);
    if (isNaN(d.getTime())) return String(v);
    function p(n) { return (n < 10 ? '0' : '') + n; }
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' +
      p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }
  function fmtSize(n) {
    n = Number(n) || 0;
    if (n < 1024) return n + ' B';
    if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1048576).toFixed(2) + ' MB';
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  // ===== 登录态 / REST =====
  async function getToken() {
    for (var i = 0; i < 40; i++) {
      try {
        if (typeof window.CloudbaseGetAccessToken === 'function') {
          var t = await window.CloudbaseGetAccessToken();
          if (t) return t;
        }
      } catch (e) {}
      await sleep(250);
    }
    throw new Error('云端登录态未就绪，请刷新页面后重试');
  }
  async function rest(path, opts) {
    var token = await getToken();
    var headers = Object.assign({
      'Authorization': 'Bearer ' + token,
      'Content-Type': 'application/json'
    }, (opts && opts.headers) || {});
    var res = await withTimeout(fetch(restBase() + (path || ''), Object.assign({}, opts, { headers: headers })), TIMEOUT, '云端请求超时');
    var text = await res.text();
    if (!res.ok) throw new Error('HTTP ' + res.status + (text ? '：' + text.slice(0, 180) : ''));
    if (!text) return null;
    try { return JSON.parse(text); } catch (e) { return null; }
  }

  // 兼容两种返回：展平行的 {store_key,payload,updated_at} 与物理结构 {id,data:{...}}
  function normalizeRow(r) {
    var d = (r && typeof r.data === 'object' && r.data) || {};
    var sk = d.store_key || (r && r.store_key) || (r && r.id) || '';
    var payload = (d.payload !== undefined) ? d.payload : (r ? r.payload : null);
    var ts = d.updated_at || (r && r.updated_at) || new Date().toISOString();
    return { store_key: sk, payload: payload, updated_at: ts };
  }

  // 读取整表（分页），同一 store_key 只保留 updated_at 最新的一行
  async function fetchAllRows(onProgress) {
    var map = {};
    var offset = 0;
    for (var i = 0; i < 500; i++) {
      var data = await rest('?select=id,data&offset=' + offset + '&limit=' + PAGE);
      var rows = Array.isArray(data) ? data : (data && Array.isArray(data.data) ? data.data : []);
      for (var j = 0; j < rows.length; j++) {
        var row = normalizeRow(rows[j]);
        if (!row.store_key) continue;
        var prev = map[row.store_key];
        if (!prev || new Date(row.updated_at).getTime() >= new Date(prev.updated_at).getTime()) {
          map[row.store_key] = row;
        }
      }
      if (onProgress) onProgress(Object.keys(map).length, offset + rows.length);
      if (rows.length < PAGE) break;
      offset += PAGE;
    }
    return Object.keys(map).map(function (k) { return map[k]; });
  }

  // 每个应用的记录数（store_key 形如 appid__key，裸键单独归组）
  function appStats(rows) {
    var m = {};
    rows.forEach(function (r) {
      var sk = String(r.store_key || '');
      var p = sk.indexOf('__') > 0 ? sk.substring(0, sk.indexOf('__')) : '裸键（wage / 服装系统等）';
      m[p] = (m[p] || 0) + 1;
    });
    return m;
  }

  // ===== 云存储 =====
  function storageRef() {
    var bucket = window.STORAGE_BUCKET || 'app-photos';
    if (!window.supabase || !window.supabase.storage) throw new Error('云存储未就绪，请刷新页面后重试');
    return window.supabase.storage.from(bucket);
  }

  async function createBackup(onProgress) {
    onProgress && onProgress({ phase: 'read', count: 0 });
    var rows = await fetchAllRows(function (n) { onProgress && onProgress({ phase: 'read', count: n }); });
    if (!rows.length) throw new Error('云端当前没有任何数据，已取消备份');
    var obj = {
      schema: SCHEMA,
      version: 1,
      createdAt: new Date().toISOString(),
      env: env(),
      rowCount: rows.length,
      rows: rows
    };
    var json = JSON.stringify(obj);
    var bytes = new TextEncoder().encode(json);
    var base = BACKUP_DIR + '/office-backup-' + stamp();
    var ref = storageRef();
    // 云存储单文件有大小上限（默认 5MB），整表备份通常远超，所以切成多个分片，
    // 再写一个清单（.json）记录分片顺序；列表只显示清单，分片对用户不可见。
    var totalParts = Math.max(1, Math.ceil(bytes.byteLength / PART_BYTES));
    var parts = [];
    for (var i = 0; i < totalParts; i++) {
      var start = i * PART_BYTES;
      var end = Math.min(bytes.byteLength, start + PART_BYTES);
      var partPath = base + '.part' + pad3(i + 1) + '.bin';
      onProgress && onProgress({ phase: 'upload', part: i + 1, parts: totalParts, count: rows.length });
      var blob = new Blob([bytes.subarray(start, end)], { type: 'application/octet-stream' });
      var r;
      try {
        r = await withTimeout(ref.upload(partPath, blob, { contentType: 'application/octet-stream', upsert: true }), 180000, '上传分片超时');
      } catch (e) {
        throw new Error('上传第 ' + (i + 1) + ' 个分片失败：' + (e && e.message ? e.message : e));
      }
      if (r && r.error) throw new Error('上传第 ' + (i + 1) + ' 个分片失败：' + (r.error.message || r.error));
      parts.push(partPath);
    }
    var manifest = {
      schema: SCHEMA,
      version: 2,
      createdAt: obj.createdAt,
      env: env(),
      rowCount: rows.length,
      totalBytes: bytes.byteLength,
      parts: parts
    };
    var mres;
    try {
      mres = await withTimeout(ref.upload(base + '.json', new Blob([JSON.stringify(manifest)], { type: 'application/json' }), { contentType: 'application/json', upsert: true }), 60000, '上传备份清单超时');
    } catch (e) {
      throw new Error('上传备份清单失败：' + (e && e.message ? e.message : e));
    }
    if (mres && mres.error) throw new Error('上传备份清单失败：' + (mres.error.message || mres.error));
    return { name: base + '.json', rowCount: rows.length, bytes: bytes.byteLength, at: obj.createdAt, stats: appStats(rows), parts: totalParts };
  }

  async function listBackups() {
    var res = await withTimeout(storageRef().list(BACKUP_DIR, { limit: 200 }), 30000, '读取备份列表超时');
    if (res && res.error) throw new Error('读取备份列表失败：' + (res.error.message || res.error));
    var arr = (res && (res.data || res.files || res.list)) || [];
    var out = [];
    for (var i = 0; i < arr.length; i++) {
      var it = arr[i] || {};
      var name = it.name || it.Key || '';
      if (!/\.json$/i.test(name)) continue;
      var meta = it.metadata || it.Metadata || {};
      var size = it.size || meta.size || (it.raw && it.raw.Size) || 0;
      out.push({
        path: BACKUP_DIR + '/' + name.replace(/^.*\//, ''),
        name: name.replace(/^.*\//, ''),
        size: Number(size) || 0
      });
    }
    // 文件名带 YYYYMMDD-HHmmss，字符串倒序即为时间倒序
    out.sort(function (a, b) { return a.name < b.name ? 1 : (a.name > b.name ? -1 : 0); });
    return out;
  }

  async function readFileBlob(path) {
    var ref = storageRef();
    var signed = await withTimeout(ref.createSignedUrl(path, 600), 30000, '获取下载地址超时');
    var d = signed && signed.data;
    var url = (d && (d.signedUrl || d.url)) || (signed && (signed.signedUrl || signed.url)) ||
      (Array.isArray(d) && d[0] && (d[0].signedUrl || d[0].url));
    if (url) {
      var res = await withTimeout(fetch(url), 120000, '下载超时');
      if (!res.ok) throw new Error('下载失败 HTTP ' + res.status);
      return await res.blob();
    }
    var r = await ref.download(path);
    var blob = (r && r.data) || r;
    if (!blob || typeof blob.arrayBuffer !== 'function') throw new Error('下载失败');
    return blob;
  }

  async function downloadBackup(path) {
    var manifestText = await (await readFileBlob(path)).text();
    var manifest;
    try { manifest = JSON.parse(manifestText); } catch (e) { throw new Error('备份文件已损坏（不是合法 JSON）'); }
    if (!manifest || manifest.schema !== SCHEMA) throw new Error('备份文件格式不正确');
    // 旧格式：整个备份就是这一个文件
    if (Array.isArray(manifest.rows)) return manifest;
    if (!Array.isArray(manifest.parts) || !manifest.parts.length) throw new Error('备份清单缺少分片信息');
    // 分片格式：逐片下载 → 拼字节 → 整体按 UTF-8 解码（避免在字符中间切断）
    var chunks = [], total = 0;
    for (var i = 0; i < manifest.parts.length; i++) {
      var blob = await readFileBlob(manifest.parts[i]);
      var buf = new Uint8Array(await blob.arrayBuffer());
      chunks.push(buf);
      total += buf.byteLength;
    }
    var all = new Uint8Array(total), off = 0;
    for (var j = 0; j < chunks.length; j++) { all.set(chunks[j], off); off += chunks[j].byteLength; }
    var obj;
    try { obj = JSON.parse(new TextDecoder('utf-8').decode(all)); } catch (e) { throw new Error('备份内容已损坏（分片不完整）'); }
    if (!obj || obj.schema !== SCHEMA || !Array.isArray(obj.rows)) throw new Error('备份内容格式不正确');
    return obj;
  }

  // ===== 恢复 =====
  async function restoreBackup(obj, onProgress) {
    if (!obj.rows.length) throw new Error('备份内容为空，无法恢复');
    // 1) 恢复前快照：出问题时可以用来回滚
    onProgress && onProgress({ phase: 'snapshot' });
    var snapshot = null;
    try { snapshot = await createBackup(function () {}); } catch (e) { snapshot = null; }
    // 2) 清空整表（保证恢复后与备份完全一致，不留多余键）
    onProgress && onProgress({ phase: 'clear' });
    await rest('?id=neq.', { method: 'DELETE', headers: { 'Prefer': 'return=minimal' } });
    // 3) 逐行写回
    var total = obj.rows.length, done = 0, fail = 0;
    var token = await getToken();
    for (var i = 0; i < total; i++) {
      var r = obj.rows[i];
      if (!r || !r.store_key) { fail++; continue; }
      // 系统恢复标记：不能照搬备份里的旧值，最后统一写成当前时间（让小程序等端重新丢弃旧缓存）
      if (r.store_key === 'system__restore_at') continue;
      var body = JSON.stringify([{
        id: r.store_key,
        data: { store_key: r.store_key, payload: r.payload, updated_at: r.updated_at || new Date().toISOString() }
      }]);
      var ok = false;
      for (var attempt = 0; attempt < 2 && !ok; attempt++) {
        try {
          var res = await withTimeout(fetch(restBase(), {
            method: 'POST',
            headers: {
              'Authorization': 'Bearer ' + token,
              'Content-Type': 'application/json',
              'Prefer': 'resolution=merge-duplicates,return=minimal'
            },
            body: body
          }), TIMEOUT, '写入超时');
          if (res.status === 401 && attempt === 0) { token = await getToken(); continue; }
          if (!res.ok) {
            var t = await res.text();
            throw new Error('HTTP ' + res.status + (t ? '：' + t.slice(0, 120) : ''));
          }
          ok = true;
        } catch (e) {
          if (attempt === 1) {
            fail++;
            console.warn('[BackupRestore] 写入失败', r.store_key, e && e.message ? e.message : e);
          }
        }
      }
      if (ok) done++;
      onProgress && onProgress({ phase: 'write', done: done, fail: fail, total: total });
      if (fail > 8) {
        throw new Error('连续写入失败，已中止（恢复前快照：' + (snapshot ? snapshot.name.replace(/^.*\//, '') : '无') + '）');
      }
    }
    // 4) 通知各应用：下次打开时丢弃本机缓存与版本号，强制以云端为准
    try { localStorage.setItem('__cb_restore_at__', new Date().toISOString()); } catch (e) {}
    // 5) 云端写一条系统恢复标记：小程序（电镀/采购/工资等）启动时据此丢弃本地旧缓存与待推队列，
    //    否则它们会把恢复前的数据推回云端，覆盖刚恢复的内容
    var flagAt = new Date().toISOString();
    try {
      await withTimeout(fetch(restBase(), {
        method: 'POST',
        headers: {
          'Authorization': 'Bearer ' + token,
          'Content-Type': 'application/json',
          'Prefer': 'resolution=merge-duplicates,return=minimal'
        },
        body: JSON.stringify([{
          id: 'system__restore_at',
          data: { store_key: 'system__restore_at', payload: { at: flagAt }, updated_at: flagAt }
        }])
      }), TIMEOUT, '写入恢复标记超时');
    } catch (e) {
      console.warn('[BackupRestore] 写入云端恢复标记失败（小程序端可能仍保留旧缓存）', e);
    }
    return { done: done, fail: fail, total: total, snapshot: snapshot, stats: appStats(obj.rows) };
  }

  // ===== 界面 =====
  var overlay = null, bodyEl = null, footerEl = null;

  function ensureUI() {
    if (overlay) return overlay;
    overlay = document.createElement('div');
    overlay.id = 'backupRestoreOverlay';
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.55);z-index:99995;display:none;align-items:center;justify-content:center;padding:16px;';
    overlay.innerHTML = ''
      + '<div style="background:#fff;border-radius:14px;width:640px;max-width:96vw;max-height:90vh;display:flex;flex-direction:column;box-shadow:0 24px 70px rgba(0,0,0,.35);overflow:hidden;font-family:-apple-system,system-ui,\'Microsoft YaHei\',sans-serif;">'
      +   '<div style="padding:16px 20px;border-bottom:1px solid #e5e7eb;display:flex;align-items:center;justify-content:space-between;">'
      +     '<div style="font-size:16px;font-weight:600;color:#111827;">🗄 全站备份 / 恢复</div>'
      +     '<button id="brClose" style="border:none;background:transparent;font-size:20px;line-height:1;color:#6b7280;cursor:pointer;">×</button>'
      +   '</div>'
      +   '<div id="brBody" style="padding:16px 20px;overflow:auto;flex:1;"></div>'
      +   '<div id="brFooter" style="padding:12px 20px;border-top:1px solid #e5e7eb;font-size:12px;color:#6b7280;line-height:1.5;">备份保存在云存储「' + BACKUP_DIR + '/」目录；恢复会覆盖所有应用的云端数据，请谨慎操作。</div>'
      + '</div>';
    overlay.addEventListener('click', function (e) { if (e.target === overlay) close(); });
    document.body.appendChild(overlay);
    bodyEl = overlay.querySelector('#brBody');
    footerEl = overlay.querySelector('#brFooter');
    overlay.querySelector('#brClose').onclick = close;
    return overlay;
  }

  function open() {
    ensureUI();
    overlay.style.display = 'flex';
    bodyEl.innerHTML = '<div style="color:#6b7280;font-size:13px;">加载中…</div>';
    renderMain();
  }
  function close() { if (overlay) overlay.style.display = 'none'; }

  function toast(msg) {
    try {
      if (typeof window.showToast === 'function') { window.showToast(msg); return; }
    } catch (e) {}
    if (!footerEl) return;
    footerEl.textContent = msg;
  }

  function progressHtml(id) {
    return '<div id="' + id + '" style="margin-top:10px;display:none;">'
      + '<div style="height:8px;background:#e5e7eb;border-radius:999px;overflow:hidden;">'
      +   '<div id="' + id + 'Bar" style="height:100%;width:0%;background:linear-gradient(90deg,#3b82f6,#60a5fa);transition:width .2s;"></div>'
      + '</div>'
      + '<div id="' + id + 'Text" style="font-size:12px;color:#4b5563;margin-top:6px;font-variant-numeric:tabular-nums;"></div>'
      + '</div>';
  }
  function setProgress(id, done, total, text) {
    var wrap = document.getElementById(id);
    if (wrap) wrap.style.display = 'block';
    var bar = document.getElementById(id + 'Bar');
    if (bar) bar.style.width = (total > 0 ? Math.min(100, Math.round(done / total * 100)) : 8) + '%';
    var tx = document.getElementById(id + 'Text');
    if (tx) tx.textContent = text || '';
  }
  function hideProgress(id) {
    var wrap = document.getElementById(id);
    if (wrap) wrap.style.display = 'none';
  }

  async function renderMain() {
    bodyEl.innerHTML = ''
      + '<div style="border:1px solid #e5e7eb;border-radius:10px;padding:14px;margin-bottom:14px;">'
      +   '<div style="font-size:14px;font-weight:600;color:#111827;margin-bottom:6px;">创建备份</div>'
      +   '<div style="font-size:12px;color:#6b7280;line-height:1.6;margin-bottom:10px;">把云端所有应用的全部数据集导出为一个 JSON 文件，存到云存储「' + BACKUP_DIR + '/」。建议在大改动前先点一次。</div>'
      +   '<button id="brDoBackup" style="padding:8px 16px;border:none;border-radius:8px;background:#2563eb;color:#fff;font-size:13px;cursor:pointer;">立即备份</button>'
      +   progressHtml('brBakProg')
      + '</div>'
      + '<div style="border:1px solid #e5e7eb;border-radius:10px;padding:14px;">'
      +   '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">'
      +     '<div style="font-size:14px;font-weight:600;color:#111827;">从备份恢复</div>'
      +     '<button id="brRefresh" style="padding:4px 10px;border:1px solid #d1d5db;border-radius:6px;background:#fff;font-size:12px;color:#374151;cursor:pointer;">刷新列表</button>'
      +   '</div>'
      +   '<div style="font-size:12px;color:#b45309;background:#fffbeb;border:1px solid #fde68a;border-radius:8px;padding:8px 10px;line-height:1.6;margin-bottom:10px;">恢复会用选定的备份覆盖当前<b>所有应用</b>的云端数据。执行前会自动另存一份"恢复前快照"，但请务必确认备份时间点正确。</div>'
      +   '<div id="brList" style="font-size:13px;color:#6b7280;">加载中…</div>'
      +   progressHtml('brResProg')
      + '</div>';

    document.getElementById('brDoBackup').onclick = onDoBackup;
    document.getElementById('brRefresh').onclick = function () { loadList(); };
    loadList();
  }

  async function loadList() {
    var box = document.getElementById('brList');
    if (!box) return;
    box.innerHTML = '<div style="color:#6b7280;">读取备份列表…</div>';
    try {
      var list = await listBackups();
      if (!list.length) {
        box.innerHTML = '<div style="color:#6b7280;line-height:1.6;">还没有任何备份。先点上方「立即备份」创建一个。</div>';
        return;
      }
      box.innerHTML = list.map(function (it, i) {
        var label = it.name.replace(/^office-backup-/, '').replace(/\.json$/, '');
        var t = label.length === 15 ? label.substring(0, 4) + '-' + label.substring(4, 6) + '-' + label.substring(6, 8) + ' ' +
          label.substring(9, 11) + ':' + label.substring(11, 13) + ':' + label.substring(13, 15) : it.name;
        return '<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 10px;border:1px solid #eef2f7;border-radius:8px;margin-bottom:6px;">'
          + '<div style="min-width:0;">'
          +   '<div style="color:#111827;font-weight:500;">' + esc(t) + '</div>'
          +   '<div style="color:#9ca3af;font-size:12px;">' + (it.size < 4096 ? '分片备份（数据在分片文件中）' : fmtSize(it.size)) + '</div>'
          + '</div>'
          + '<button data-i="' + i + '" class="brRestore" style="flex:none;padding:6px 12px;border:1px solid #fca5a5;border-radius:6px;background:#fff;color:#b91c1c;font-size:12px;cursor:pointer;">恢复到此刻</button>'
          + '</div>';
      }).join('');
      Array.prototype.forEach.call(box.querySelectorAll('.brRestore'), function (btn) {
        btn.onclick = function () { onPickRestore(list[Number(btn.getAttribute('data-i'))]); };
      });
    } catch (e) {
      box.innerHTML = '<div style="color:#b91c1c;line-height:1.6;">' + esc(e && e.message ? e.message : e) + '</div>';
    }
  }

  async function onDoBackup() {
    var btn = document.getElementById('brDoBackup');
    if (btn) btn.disabled = true;
    try {
      setProgress('brBakProg', 0, 100, '正在读取云端数据…');
      var r = await createBackup(function (p) {
        if (p.phase === 'read') setProgress('brBakProg', p.count, 600, '已读取 ' + p.count + ' 个数据集…');
        else if (p.phase === 'upload') setProgress('brBakProg', p.part, p.parts, '正在上传第 ' + p.part + ' / ' + p.parts + ' 个分片…');
      });
      setProgress('brBakProg', 1, 1, '✅ 备份完成：' + r.name.replace(/^.*\//, '') + '（' + r.rowCount + ' 个数据集，' + fmtSize(r.bytes) + (r.parts > 1 ? '，' + r.parts + ' 个分片' : '') + '）');
      toast('✅ 备份完成，共 ' + r.rowCount + ' 个数据集');
      loadList();
    } catch (e) {
      setProgress('brBakProg', 0, 1, '⚠️ ' + (e && e.message ? e.message : e));
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  // 选中某个备份：先下载并展示摘要，再要求密码 + 二次确认
  async function onPickRestore(item) {
    var mask = document.createElement('div');
    mask.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.6);z-index:99996;display:flex;align-items:center;justify-content:center;padding:16px;';
    mask.innerHTML = '<div style="background:#fff;border-radius:12px;padding:20px 22px;width:420px;max-width:94vw;font-family:-apple-system,system-ui,\'Microsoft YaHei\',sans-serif;">'
      + '<div style="font-size:15px;font-weight:600;color:#111827;margin-bottom:8px;">正在读取备份…</div>'
      + '<div style="font-size:13px;color:#6b7280;line-height:1.6;">' + esc(item.name) + '</div></div>';
    document.body.appendChild(mask);
    var obj;
    try {
      obj = await downloadBackup(item.path);
    } catch (e) {
      mask.remove();
      alert('读取备份失败：' + (e && e.message ? e.message : e));
      return;
    }
    mask.remove();

    var stats = appStats(obj.rows);
    var rowsHtml = Object.keys(stats).sort().map(function (k) {
      return '<div style="display:flex;justify-content:space-between;padding:2px 0;"><span style="color:#374151;">' + esc(k) + '</span><span style="color:#6b7280;">' + stats[k] + '</span></div>';
    }).join('');

    var dlg = document.createElement('div');
    dlg.id = 'brConfirmDlg';
    dlg.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.6);z-index:99997;display:flex;align-items:center;justify-content:center;padding:16px;';
    dlg.innerHTML = '<div style="background:#fff;border-radius:12px;padding:20px 22px;width:460px;max-width:94vw;max-height:90vh;overflow:auto;font-family:-apple-system,system-ui,\'Microsoft YaHei\',sans-serif;">'
      + '<div style="font-size:15px;font-weight:600;color:#b91c1c;margin-bottom:10px;">⚠️ 恢复到 ' + esc(fmtTime(obj.createdAt)) + ' 的备份</div>'
      + '<div style="font-size:13px;color:#374151;line-height:1.7;margin-bottom:10px;">'
      +   '即将覆盖云端全部应用数据，共 <b>' + obj.rows.length + '</b> 个数据集。'
      +   '<br>执行前会自动生成一份当前状态的"恢复前快照"。'
      + '</div>'
      + '<div style="font-size:12px;color:#4b5563;background:#f8fafc;border:1px solid #e5e7eb;border-radius:8px;padding:8px 10px;margin-bottom:12px;max-height:150px;overflow:auto;">' + rowsHtml + '</div>'
      + '<div style="font-size:12px;color:#6b7280;margin-bottom:6px;">请输入管理密码以继续：</div>'
      + '<input id="brPwd" type="password" autocomplete="off" placeholder="管理密码" style="width:100%;box-sizing:border-box;padding:9px 12px;border:1px solid #d1d5db;border-radius:8px;font-size:14px;margin-bottom:14px;outline:none;">'
      + '<div style="display:flex;gap:8px;justify-content:flex-end;">'
      +   '<button id="brCancel" style="padding:8px 16px;border:1px solid #d1d5db;border-radius:8px;background:#fff;color:#374151;font-size:13px;cursor:pointer;">取消</button>'
      +   '<button id="brGo" style="padding:8px 16px;border:none;border-radius:8px;background:#dc2626;color:#fff;font-size:13px;cursor:pointer;">确认恢复</button>'
      + '</div></div>';
    document.body.appendChild(dlg);
    var pwd = dlg.querySelector('#brPwd');
    pwd.focus();
    dlg.querySelector('#brCancel').onclick = function () { dlg.remove(); };
    dlg.addEventListener('click', function (e) { if (e.target === dlg) dlg.remove(); });
    dlg.querySelector('#brGo').onclick = function () {
      if (!pwd.value) { alert('请输入密码'); pwd.focus(); return; }
      if (pwd.value !== PASSWORD) { alert('密码错误'); pwd.value = ''; pwd.focus(); return; }
      dlg.remove();
      secondConfirm(item, obj);
    };
  }

  // 二次确认 + 执行
  function secondConfirm(item, obj) {
    var dlg = document.createElement('div');
    dlg.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.7);z-index:99998;display:flex;align-items:center;justify-content:center;padding:16px;';
    dlg.innerHTML = '<div style="background:#fff;border-radius:12px;padding:20px 22px;width:400px;max-width:94vw;font-family:-apple-system,system-ui,\'Microsoft YaHei\',sans-serif;">'
      + '<div style="font-size:15px;font-weight:600;color:#111827;margin-bottom:8px;">最后确认</div>'
      + '<div style="font-size:13px;color:#374151;line-height:1.7;margin-bottom:14px;">'
      +   '确定把所有应用的数据恢复成 <b>' + esc(fmtTime(obj.createdAt)) + '</b> 的状态吗？<br>'
      +   '当前云端数据会被覆盖（已自动另存快照）。'
      + '</div>'
      + '<div style="display:flex;gap:8px;justify-content:flex-end;">'
      +   '<button id="brNo" style="padding:8px 16px;border:1px solid #d1d5db;border-radius:8px;background:#fff;color:#374151;font-size:13px;cursor:pointer;">返回</button>'
      +   '<button id="brYes" style="padding:8px 16px;border:none;border-radius:8px;background:#b91c1c;color:#fff;font-size:13px;cursor:pointer;">确定恢复</button>'
      + '</div></div>';
    document.body.appendChild(dlg);
    dlg.querySelector('#brNo').onclick = function () { dlg.remove(); };
    dlg.querySelector('#brYes').onclick = function () {
      dlg.remove();
      runRestore(item, obj);
    };
  }

  async function runRestore(item, obj) {
    var btns = document.querySelectorAll('.brRestore');
    Array.prototype.forEach.call(btns, function (b) { b.disabled = true; });
    try {
      setProgress('brResProg', 0, 100, '正在生成恢复前快照…');
      var r = await restoreBackup(obj, function (p) {
        if (p.phase === 'snapshot') setProgress('brResProg', 0, 100, '正在生成恢复前快照（当前云端状态）…');
        else if (p.phase === 'clear') setProgress('brResProg', 0, 100, '正在清空云端旧数据…');
        else if (p.phase === 'write') setProgress('brResProg', p.done, p.total, '已写回 ' + p.done + ' / ' + p.total + (p.fail ? '（失败 ' + p.fail + '）' : ''));
      });
      setProgress('brResProg', 1, 1, '✅ 恢复完成：' + r.done + ' 个数据集已写回' + (r.fail ? '，' + r.fail + ' 个失败' : ''));
      if (footerEl) {
        footerEl.innerHTML = '✅ 已恢复到 ' + esc(fmtTime(obj.createdAt)) + ' 的状态。'
          + '请刷新（或重新打开）各应用页面，它们会自动丢弃本机旧缓存、以云端恢复后的数据为准。'
          + (r.snapshot ? '<br>恢复前快照：' + esc(r.snapshot.name.replace(/^.*\//, '')) : '');
      }
      alert('恢复完成，共写回 ' + r.done + ' 个数据集' + (r.fail ? '（失败 ' + r.fail + ' 个）' : '') +
        '。\n\n请刷新各应用页面查看恢复后的数据。');
    } catch (e) {
      setProgress('brResProg', 0, 1, '⚠️ ' + (e && e.message ? e.message : e));
      alert('恢复失败：' + (e && e.message ? e.message : e));
    } finally {
      Array.prototype.forEach.call(document.querySelectorAll('.brRestore'), function (b) { b.disabled = false; });
    }
  }

  // ===== 入口按钮 =====
  function injectButton() {
    if (document.getElementById('backupBtn')) return;
    var host = document.querySelector('.header-right');
    if (!host) return;
    var btn = document.createElement('button');
    btn.id = 'backupBtn';
    btn.className = 'admin-btn';
    btn.type = 'button';
    btn.textContent = '🗄 备份 / 恢复';
    btn.onclick = open;
    var adminBtn = document.getElementById('adminBtn');
    if (adminBtn && adminBtn.parentNode === host) host.insertBefore(btn, adminBtn);
    else host.insertBefore(btn, host.firstChild);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', injectButton);
  else injectButton();
  // 登录后 dashboard 才显示，按钮可能注入较晚，再兜一次
  setTimeout(injectButton, 1500);

  window.OfficeBackup = {
    open: open,
    backupNow: function () { return createBackup(function () {}); },
    list: listBackups,
    restore: restoreBackup
  };
})();
