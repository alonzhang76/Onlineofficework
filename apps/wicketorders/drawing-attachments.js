/* ===== 报价系统单据附图：按图号检索云端 PDF 图纸并追加到单据末尾 =====
 * 云端图纸库与 wicketorders / orderschedule 共用：桶 app-photos，目录 炉架业务/PDF 文件/PDF图纸/
 * 用法：
 *   1) 报价系统生成单据前：const r = await DrawAttach.resolve(drawings);
 *      DrawAttach.store('quotation', productsKey, r);
 *   2) 单据模板渲染完成后：DrawAttach.appendStored('quotation', productsKey);
 *   3) 打印前：await window.__attachReady;
 *   4) 报价单导出 PDF：DrawAttach.getImages()
 */
(function () {
  'use strict';

  var ROOT = '炉架业务';
  var DIR = 'PDF 文件/PDF图纸';
  var BUCKET = window.STORAGE_BUCKET || 'app-photos';
  var PDFJS_VERSION = '3.11.174';
  var PDFJS_BASE = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@' + PDFJS_VERSION + '/build/';

  var renderedImages = [];
  var pdfjsPromise = null;
  var styleInjected = false;

  function norm(s) {
    return String(s == null ? '' : s).toLowerCase().replace(/[\s_\-]+/g, '');
  }

  /** 给可能长时间不返回的 Promise 加超时，避免右下角加载提示永久停留 */
  function withTimeout(promise, ms, label) {
    return new Promise(function (resolve, reject) {
      var done = false;
      var timer = setTimeout(function () {
        if (done) return;
        done = true;
        reject(new Error((label || '操作') + '超时'));
      }, ms);
      Promise.resolve(promise).then(function (v) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(v);
      }, function (e) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        reject(e);
      });
    });
  }

  function match(fileNames, drawing) {
    var q = norm(drawing);
    if (!q) return [];
    var scored = [];
    (fileNames || []).forEach(function (name) {
      var nb = norm(String(name).replace(/\.pdf$/i, ''));
      var score = 0;
      if (nb === q) score = 100;
      else if (nb.indexOf(q) === 0) score = 80;
      else if (nb.indexOf(q) >= 0) score = 60;
      if (score) scored.push({ name: name, score: score, len: nb.length });
    });
    scored.sort(function (a, b) {
      return b.score - a.score || a.len - b.len || (a.name < b.name ? -1 : 1);
    });
    return scored.map(function (x) { return x.name; });
  }

  function ready(timeoutMs) {
    timeoutMs = timeoutMs || 12000;
    return new Promise(function (resolve) {
      var t0 = Date.now();
      var timer = setInterval(function () {
        var sb = window.supabase;
        if (sb && sb.storage && typeof sb.storage.from === 'function') {
          clearInterval(timer);
          if (typeof window.CloudbaseWhenReady === 'function') {
            var done = false;
            var finish = function (v) {
              if (done) return;
              done = true;
              clearTimeout(watchdog);
              resolve(v);
            };
            var watchdog = setTimeout(function () { finish(true); }, Math.max(1000, timeoutMs - (Date.now() - t0)));
            try {
              window.CloudbaseWhenReady().then(function () { finish(true); }, function () { finish(true); });
            } catch (e) {
              finish(true);
            }
          } else {
            resolve(true);
          }
        } else if (Date.now() - t0 > timeoutMs) {
          clearInterval(timer);
          resolve(false);
        }
      }, 100);
    });
  }

  function storage() {
    var bucket = window.STORAGE_BUCKET || BUCKET;
    return window.supabase.storage.from(bucket);
  }

  function cacheKey(prefix, productsKey) {
    return String(prefix) + '_drawings_' + String(productsKey);
  }

  function store(prefix, productsKey, payload) {
    if (!productsKey) return;
    var key = cacheKey(prefix, productsKey);
    var text = JSON.stringify(payload || { entries: [], missing: [] });
    try { sessionStorage.setItem(key, text); } catch (e) {}
    try { localStorage.setItem(key, text); } catch (e) {}
  }

  function load(prefix, productsKey) {
    if (!productsKey) return null;
    var key = cacheKey(prefix, productsKey);
    var text = null;
    try { text = sessionStorage.getItem(key); } catch (e) {}
    if (!text) {
      try { text = localStorage.getItem(key); } catch (e) {}
    }
    if (!text) return null;
    try { return JSON.parse(text); } catch (e) { return null; }
  }

  /* ---------- 一个图号匹配到多个图纸时，提示用户选择 ---------- */
  function ensureChooseStyle(doc) {
    try {
      if (!doc || doc.getElementById('dwChooseStyle')) return;
      var style = doc.createElement('style');
      style.id = 'dwChooseStyle';
      style.textContent =
        '.dw-choose-mask{position:fixed;inset:0;background:rgba(15,23,42,.45);z-index:999999;display:flex;align-items:center;justify-content:center;}' +
        '.dw-choose-page{min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f1f5f9;padding:24px;box-sizing:border-box;}' +
        '.dw-choose-card{background:#fff;border-radius:12px;padding:22px 24px;width:min(520px,92vw);box-shadow:0 18px 50px rgba(15,23,42,.25);font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;color:#111;}' +
        '.dw-choose-card h3{font-size:16px;margin:0 0 6px;}' +
        '.dw-choose-tip{font-size:12px;color:#666;margin-bottom:12px;}' +
        '.dw-choose-item{display:flex;align-items:center;gap:8px;padding:9px 10px;border:1px solid #e5e7eb;border-radius:8px;margin-bottom:8px;cursor:pointer;}' +
        '.dw-choose-item:hover{background:#f8fafc;}' +
        '.dw-choose-item input{width:16px;height:16px;margin:0;}' +
        '.dw-choose-actions{display:flex;justify-content:flex-end;gap:10px;margin-top:16px;}' +
        '.dw-choose-actions button{border:none;border-radius:8px;padding:8px 18px;font-size:14px;cursor:pointer;}' +
        '.dw-choose-skip{background:#f1f5f9;color:#334155;}' +
        '.dw-choose-ok{background:#165DFF;color:#fff;}';
      (doc.head || doc.documentElement).appendChild(style);
    } catch (e) { /* 样式失败不影响选择 */ }
  }

  /**
   * 弹出候选图纸选择框（可多选）。
   * @param {string} drawing 产品明细里的图号
   * @param {Array<string>} candidates 匹配到的文件名
   * @param {Window} [win] 预开的空白窗口，存在则直接在该窗口内显示选择界面
   * @returns {Promise<Array<string>|null>} 选中的文件名；跳过返回 null
   */
  function choose(drawing, candidates, win) {
    return new Promise(function (resolvePromise) {
      var useWin = !!(win && !win.closed && win.document);
      var doc = useWin ? win.document : document;
      if (useWin) {
        try { doc.title = '选择图纸'; doc.body.innerHTML = ''; } catch (e) {}
        try { win.focus(); } catch (e) {}
      }
      ensureChooseStyle(doc);

      var wrap = doc.createElement('div');
      wrap.className = useWin ? 'dw-choose-page' : 'dw-choose-mask';
      var card = doc.createElement('div');
      card.className = 'dw-choose-card';
      var title = doc.createElement('h3');
      title.textContent = '图号 ' + drawing + ' 匹配到 ' + candidates.length + ' 个图纸';
      var tip = doc.createElement('div');
      tip.className = 'dw-choose-tip';
      tip.textContent = '请选择要附加到单据的图纸（可多选）：';
      card.appendChild(title);
      card.appendChild(tip);

      var boxes = [];
      candidates.forEach(function (name, i) {
        var label = doc.createElement('label');
        label.className = 'dw-choose-item';
        var cb = doc.createElement('input');
        cb.type = 'checkbox';
        cb.checked = i === 0;
        var span = doc.createElement('span');
        span.textContent = String(name).replace(/\.pdf$/i, '');
        label.appendChild(cb);
        label.appendChild(span);
        card.appendChild(label);
        boxes.push(cb);
      });

      var actions = doc.createElement('div');
      actions.className = 'dw-choose-actions';
      var skip = doc.createElement('button');
      skip.type = 'button';
      skip.className = 'dw-choose-skip';
      skip.textContent = '跳过';
      var ok = doc.createElement('button');
      ok.type = 'button';
      ok.className = 'dw-choose-ok';
      ok.textContent = '确定';
      actions.appendChild(skip);
      actions.appendChild(ok);
      card.appendChild(actions);
      wrap.appendChild(card);
      (doc.body || doc.documentElement).appendChild(wrap);

      var timer = useWin ? setInterval(function () {
        if (win.closed) finish(null);
      }, 500) : null;
      function finish(value) {
        if (timer) clearInterval(timer);
        try { if (wrap.parentNode) wrap.parentNode.removeChild(wrap); } catch (e) {}
        resolvePromise(value);
      }
      skip.onclick = function () { finish(null); };
      ok.onclick = function () {
        var picked = [];
        boxes.forEach(function (cb, i) { if (cb.checked) picked.push(candidates[i]); });
        finish(picked);
      };
    });
  }

  function safeFileName(s) {
    return String(s == null ? '' : s).replace(/[\\/:*?"<>|]/g, '_').trim() || 'drawing';
  }

  /** 上传时保留能识别图号的原文件名；若原名不含图号，则用「图号.pdf」命名，便于下次自动匹配 */
  function pickUploadName(drawing, file) {
    var original = String((file && file.name) || '');
    var base = original.replace(/\.pdf$/i, '');
    if (base && norm(base).indexOf(norm(drawing)) >= 0) return original;
    return safeFileName(drawing) + '.pdf';
  }

  /**
   * 图号不存在时提示是否添加：选择本地 PDF → 上传到云端图纸库 → 返回可附加的条目。
   * @returns {Promise<{fileName:string, cloudPath:string}|null>}
   */
  function promptUpload(drawing, win, base) {
    return new Promise(function (resolvePromise) {
      var useWin = !!(win && !win.closed && win.document);
      var doc = useWin ? win.document : document;
      if (useWin) {
        try { doc.title = '添加图纸'; doc.body.innerHTML = ''; } catch (e) {}
        try { win.focus(); } catch (e) {}
      }
      ensureChooseStyle(doc);

      var wrap = doc.createElement('div');
      wrap.className = useWin ? 'dw-choose-page' : 'dw-choose-mask';
      var card = doc.createElement('div');
      card.className = 'dw-choose-card';
      var title = doc.createElement('h3');
      title.textContent = '图号 ' + drawing + ' 未找到云端图纸';
      var tip = doc.createElement('div');
      tip.className = 'dw-choose-tip';
      tip.textContent = '是否添加该图号的 PDF 图纸？上传后将随本单据一并生成。';
      var fileInput = doc.createElement('input');
      fileInput.type = 'file';
      fileInput.accept = '.pdf,application/pdf';
      fileInput.style.cssText = 'width:100%;margin:10px 0;padding:8px;border:1px dashed #cbd5e1;border-radius:8px;font-size:13px;background:#f8fafc;';
      var err = doc.createElement('div');
      err.className = 'dw-choose-tip';
      err.style.cssText = 'color:#dc2626;min-height:16px;margin:0;';

      var actions = doc.createElement('div');
      actions.className = 'dw-choose-actions';
      var cancel = doc.createElement('button');
      cancel.type = 'button';
      cancel.className = 'dw-choose-skip';
      cancel.textContent = '取消';
      var upload = doc.createElement('button');
      upload.type = 'button';
      upload.className = 'dw-choose-ok';
      upload.textContent = '上传并生成';
      actions.appendChild(cancel);
      actions.appendChild(upload);

      card.appendChild(title);
      card.appendChild(tip);
      card.appendChild(fileInput);
      card.appendChild(err);
      card.appendChild(actions);
      wrap.appendChild(card);
      (doc.body || doc.documentElement).appendChild(wrap);

      var timer = useWin ? setInterval(function () {
        if (win.closed) finish(null);
      }, 500) : null;
      function finish(value) {
        if (timer) clearInterval(timer);
        try { if (wrap.parentNode) wrap.parentNode.removeChild(wrap); } catch (e) {}
        resolvePromise(value);
      }
      cancel.onclick = function () { finish(null); };
      fileInput.onchange = function () { err.textContent = ''; };
      upload.onclick = function () {
        var file = fileInput.files && fileInput.files[0];
        if (!file) { err.textContent = '请选择一个 PDF 文件'; return; }
        if (!/\.pdf$/i.test(file.name)) { err.textContent = '只能上传 PDF 文件'; return; }
        var fileName = pickUploadName(drawing, file);
        upload.disabled = true;
        upload.textContent = '上传中…';
        // 文件选择发生在空白弹窗里，先转成当前页面的 Blob/File，
        // 避免跨 window 的 File 在 SDK 的 instanceof 判断中失效
        var toLocal = new Promise(function (res) {
          if (typeof file.arrayBuffer !== 'function') { res(file); return; }
          file.arrayBuffer().then(function (ab) {
            try {
              res(typeof File !== 'undefined'
                ? new File([ab], fileName, { type: 'application/pdf' })
                : new Blob([ab], { type: 'application/pdf' }));
            } catch (e) {
              res(new Blob([ab], { type: 'application/pdf' }));
            }
          }, function () { res(file); });
        });
        ready(10000).then(function (ok) {
          if (!ok) throw new Error('云端文件模块未就绪');
          var st = storage();
          return toLocal.then(function (local) {
            return withTimeout(st.upload(base + '/' + fileName, local, {
              contentType: 'application/pdf', upsert: true
            }), 30000, '图纸上传');
          });
        }).then(function (r) {
          if (r && r.error) throw new Error(r.error.message || r.error || '上传失败');
          finish({ fileName: fileName, cloudPath: base + '/' + fileName });
        }).catch(function (e) {
          upload.disabled = false;
          upload.textContent = '上传并生成';
          err.textContent = '上传失败：' + ((e && e.message) || e);
        });
      };
    });
  }

  function resolve(drawings, options) {
    options = options || {};
    var chooserWindow = options.chooserWindow || null;
    var out = { entries: [], missing: [] };
    var uniq = [];
    var seen = {};
    (drawings || []).forEach(function (d) {
      var value = String(d == null ? '' : d).trim();
      var key = norm(value);
      if (!key || seen[key]) return;
      seen[key] = true;
      uniq.push(value);
    });
    if (!uniq.length) return Promise.resolve(out);

    return ready(12000).then(function (ok) {
      if (!ok) {
        out.missing = uniq.slice();
        return out;
      }
      // 兼容两种目录：订单管理使用的「炉架业务/PDF 文件/PDF图纸」，以及桶内无根前缀的「PDF 文件/PDF图纸」
      var bases = [ROOT + '/' + DIR, DIR];
      var listAt = function (i) {
        if (i >= bases.length) return Promise.resolve({ base: bases[0], names: [] });
        var base = bases[i];
        return storage().list(base, { limit: 1000 }).then(function (r) {
          if (r && r.error) throw new Error((r.error && (r.error.message || r.error)) || '列目录失败');
          var names = ((r && r.data) || []).filter(function (it) {
            return it.type !== 'folder' && /\.pdf$/i.test(it.name);
          }).map(function (it) { return it.name; });
          if (names.length || i + 1 >= bases.length) return { base: base, names: names };
          return listAt(i + 1);
        }).catch(function () {
          return i + 1 < bases.length ? listAt(i + 1) : { base: base, names: [] };
        });
      };
      return listAt(0).then(function (found) {
        var names = found.names;
        var base = found.base;
        var mk = function (d, fileName) {
          return { drawingNumber: d, fileName: fileName, cloudPath: base + '/' + fileName };
        };
        // 逐个图号匹配；一个图号命中多个图纸时提示用户选择（可多选）
        var chain = Promise.resolve();
        uniq.forEach(function (d) {
          chain = chain.then(function () {
            var matches = match(names, d);
            if (!matches.length) {
              // 图号不存在：询问是否上传该图号的 PDF 图纸，上传成功后直接附加
              var upBase = names.length ? base : (ROOT + '/' + DIR);
              return promptUpload(d, chooserWindow, upBase).then(function (up) {
                if (up && up.fileName) {
                  out.entries.push({ drawingNumber: d, fileName: up.fileName, cloudPath: up.cloudPath });
                  names.push(up.fileName);
                } else {
                  out.missing.push(d);
                }
              });
            }
            // 有完全同名图纸时直接使用，只有前缀/包含匹配到多个时才提示选择
            var exact = matches.filter(function (n) {
              return norm(String(n).replace(/\.pdf$/i, '')) === norm(d);
            });
            if (exact.length === 1) {
              out.entries.push(mk(d, exact[0]));
              return;
            }
            if (matches.length === 1) {
              out.entries.push(mk(d, matches[0]));
              return;
            }
            return choose(d, matches, chooserWindow).then(function (picked) {
              if (!picked || !picked.length) {
                out.missing.push(d);
                return;
              }
              picked.forEach(function (fileName) {
                out.entries.push(mk(d, fileName));
              });
            });
          });
        });
        return chain.then(function () { return out; });
      }).catch(function (e) {
        console.error('[DrawAttach] 图纸检索失败:', e);
        out.missing = uniq.slice();
        return out;
      });
    });
  }

  function ensureStyle() {
    if (styleInjected) return;
    styleInjected = true;
    var style = document.createElement('style');
    style.textContent =
      '.drawing-attach-root{background:#fff;color:#111;padding:0 5mm;}' +
      '.drawing-page{break-before:page;page-break-before:always;padding:8mm 0 0;}' +
      '.drawing-cap{font:11px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#555;margin:0 0 4mm;}' +
      '.drawing-page img{display:block;width:100%;height:auto;}' +
      '.drawing-attach-status{position:fixed;right:16px;bottom:16px;z-index:99999;background:#165DFF;color:#fff;' +
      'padding:8px 14px;border-radius:8px;font:12px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;' +
      'box-shadow:0 6px 18px rgba(0,0,0,.2);}' +
      '@media print{.drawing-page{break-before:page;page-break-before:always;}.drawing-attach-status{display:none!important;}}';
    document.head.appendChild(style);
  }

  function loadPdfJs() {
    if (window.pdfjsLib && typeof window.pdfjsLib.getDocument === 'function') {
      return Promise.resolve(window.pdfjsLib);
    }
    if (pdfjsPromise) return pdfjsPromise;
    pdfjsPromise = withTimeout(new Promise(function (resolvePromise, rejectPromise) {
      var script = document.createElement('script');
      script.src = PDFJS_BASE + 'pdf.min.js';
      script.onload = function () {
        try {
          if (!window.pdfjsLib) throw new Error('pdf.js 加载失败');
          window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_BASE + 'pdf.worker.min.js';
          resolvePromise(window.pdfjsLib);
        } catch (e) {
          rejectPromise(e);
        }
      };
      script.onerror = function () { rejectPromise(new Error('pdf.js 加载失败')); };
      document.head.appendChild(script);
    }), 15000, 'pdf.js 加载');
    return pdfjsPromise;
  }

  function downloadBlob(entry) {
    // 兼容旧缓存：entry 可能只是文件名
    var fileName = typeof entry === 'string' ? entry : (entry && entry.fileName);
    // 优先使用检索时命中的真实目录（有的环境桶内没有「炉架业务」根前缀）
    var path = (entry && entry.cloudPath) || (ROOT + '/' + DIR + '/' + fileName);
    // 与订单管理「查看/下载图纸」完全一致的取法：先取签名 URL，再 fetch，
    // 不再走 storage.download（CloudBase 兼容层的 download 可能一直不返回）
    return ready(10000).then(function (ok) {
      if (!ok) throw new Error('云端文件模块未就绪');
      var st = storage();
      return withTimeout(st.createSignedUrl(path, 3600), 15000, '获取图纸地址').then(function (sr) {
        if (!sr || sr.error || !sr.data || !sr.data.signedUrl) {
          throw new Error((sr && sr.error && (sr.error.message || sr.error)) || '无法获取图纸下载地址');
        }
        return withTimeout(fetch(sr.data.signedUrl), 20000, '下载图纸').then(function (resp) {
          if (!resp.ok) throw new Error('下载失败 HTTP ' + resp.status);
          return resp.blob();
        });
      });
    });
  }

  function renderPdf(blob, entry, root) {
    return loadPdfJs().then(function (pdfjsLib) {
      return blob.arrayBuffer().then(function (buffer) {
        return withTimeout(pdfjsLib.getDocument({ data: buffer }).promise, 25000, '图纸解析');
      }).then(function (pdf) {
        var chain = Promise.resolve();
        for (var p = 1; p <= pdf.numPages; p++) {
          (function (pageNo) {
            chain = chain.then(function () {
              return withTimeout(pdf.getPage(pageNo), 15000, '读取图纸页').then(function (page) {
                var viewport = page.getViewport({ scale: 2 });
                var canvas = document.createElement('canvas');
                canvas.width = Math.ceil(viewport.width);
                canvas.height = Math.ceil(viewport.height);
                var ctx = canvas.getContext('2d');
                return withTimeout(page.render({ canvasContext: ctx, viewport: viewport }).promise, 25000, '图纸渲染').then(function () {
                  var dataUrl = canvas.toDataURL('image/jpeg', 0.92);
                  renderedImages.push({ dataUrl: dataUrl, width: canvas.width, height: canvas.height });

                  var section = document.createElement('section');
                  section.className = 'drawing-page';
                  var cap = document.createElement('div');
                  cap.className = 'drawing-cap';
                  cap.textContent = '图纸附图：' + entry.drawingNumber + ' — ' + entry.fileName +
                    (pdf.numPages > 1 ? '（第 ' + pageNo + '/' + pdf.numPages + ' 页）' : '');
                  var img = document.createElement('img');
                  img.src = dataUrl;
                  img.alt = entry.fileName;
                  section.appendChild(cap);
                  section.appendChild(img);
                  root.appendChild(section);
                });
              });
            });
          })(p);
        }
        return chain.then(function () { return pdf.numPages; });
      });
    });
  }

  function appendStoredImpl(prefix, productsKey, options) {
    var payload = load(prefix, productsKey);
    var entries = (payload && payload.entries) || [];
    if (!entries.length) return Promise.resolve(0);

    ensureStyle();
    var container = (options && options.container) || document.body;
    var root = document.createElement('div');
    root.className = 'drawing-attach-root';
    root.setAttribute('data-drawing-root', '1');
    container.appendChild(root);

    var status = document.createElement('div');
    status.className = 'drawing-attach-status';
    status.textContent = '正在加载图纸（0/' + entries.length + '）…';
    document.body.appendChild(status);

    var usedFiles = {};
    var queue = entries.filter(function (entry) {
      if (!entry || !entry.fileName) return false;
      if (usedFiles[entry.fileName]) return false;
      usedFiles[entry.fileName] = true;
      return true;
    });

    var done = 0;
    var failed = 0;
    var chain = Promise.resolve();
    queue.forEach(function (entry) {
      chain = chain.then(function () {
        status.textContent = '正在加载图纸（' + done + '/' + queue.length + '）：' + entry.fileName;
        return downloadBlob(entry).then(function (blob) {
          return renderPdf(blob, entry, root);
        }).then(function () {
          done++;
        }).catch(function (e) {
          failed++;
          console.error('[DrawAttach] 图纸加载失败:', entry, e);
          var tip = document.createElement('div');
          tip.className = 'drawing-cap';
          tip.textContent = '图纸 ' + entry.drawingNumber + '（' + entry.fileName + '）加载失败，已跳过。';
          root.appendChild(tip);
        });
      }).then(function () {
        status.textContent = '正在加载图纸（' + (done + failed) + '/' + queue.length + '）…';
      });
    });

    return chain.then(function () {
      if (status.parentNode) status.parentNode.removeChild(status);
      return done;
    });
  }

  function appendStored(prefix, productsKey, options) {
    var promise = appendStoredImpl(prefix, productsKey, options);
    window.__attachReady = promise;
    return promise;
  }

  function getImages() {
    return renderedImages.slice();
  }

  window.DrawAttach = {
    ROOT: ROOT,
    DIR: DIR,
    BUCKET: BUCKET,
    ready: ready,
    norm: norm,
    match: match,
    resolve: resolve,
    store: store,
    load: load,
    appendStored: appendStored,
    getImages: getImages
  };
})();
