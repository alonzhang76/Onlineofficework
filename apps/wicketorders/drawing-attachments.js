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

  function resolve(drawings) {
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
      return storage().list(ROOT + '/' + DIR, { limit: 1000 }).then(function (r) {
        if (r && r.error) throw new Error((r.error && (r.error.message || r.error)) || '列目录失败');
        var names = ((r && r.data) || []).filter(function (it) {
          return it.type !== 'folder' && /\.pdf$/i.test(it.name);
        }).map(function (it) { return it.name; });
        uniq.forEach(function (d) {
          var matches = match(names, d);
          if (!matches.length) {
            out.missing.push(d);
          } else {
            out.entries.push({ drawingNumber: d, fileName: matches[0] });
          }
        });
        return out;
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
    pdfjsPromise = new Promise(function (resolvePromise, rejectPromise) {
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
    });
    return pdfjsPromise;
  }

  function downloadBlob(fileName) {
    var path = ROOT + '/' + DIR + '/' + fileName;
    var st = storage();
    return st.download(path).then(function (r) {
      if (r && r.error) throw new Error((r.error && (r.error.message || r.error)) || '下载失败');
      var data = r && r.data;
      if (data instanceof Blob) return data;
      if (data && data.fileContent instanceof Blob) return data.fileContent;
      return st.createSignedUrl(path, 3600).then(function (sr) {
        if (sr && !sr.error && sr.data && sr.data.signedUrl) {
          return fetch(sr.data.signedUrl).then(function (resp) {
            if (!resp.ok) throw new Error('下载失败 HTTP ' + resp.status);
            return resp.blob();
          });
        }
        throw new Error('无法获取图纸下载地址');
      });
    });
  }

  function renderPdf(blob, entry, root) {
    return loadPdfJs().then(function (pdfjsLib) {
      return blob.arrayBuffer().then(function (buffer) {
        return pdfjsLib.getDocument({ data: buffer }).promise;
      }).then(function (pdf) {
        var chain = Promise.resolve();
        for (var p = 1; p <= pdf.numPages; p++) {
          (function (pageNo) {
            chain = chain.then(function () {
              return pdf.getPage(pageNo).then(function (page) {
                var viewport = page.getViewport({ scale: 2 });
                var canvas = document.createElement('canvas');
                canvas.width = Math.ceil(viewport.width);
                canvas.height = Math.ceil(viewport.height);
                var ctx = canvas.getContext('2d');
                return page.render({ canvasContext: ctx, viewport: viewport }).promise.then(function () {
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
        return downloadBlob(entry.fileName).then(function (blob) {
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
