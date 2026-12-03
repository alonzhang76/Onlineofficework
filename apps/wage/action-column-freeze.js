/* ==========================================================
   表格「操作」列右侧冻结（对齐腾讯云控制台体验）
   自动识别表头文字以「操作」开头的列（兼容「操作 / Action」等写法），
   将该列固定到表格右侧：横向滚动时只移动其它列。
   表格由脚本动态重绘后会自动重新扫描，无需逐页改表头。
   ========================================================== */
(function () {
  if (window.__actionColumnFreezeReady) return;
  window.__actionColumnFreezeReady = true;

  var style = document.createElement('style');
  style.id = 'action-column-freeze-style';
  style.textContent =
    'table.op-freeze th.op-cell{position:sticky;right:0;z-index:30;white-space:nowrap;' +
      'box-shadow:-1px 0 0 #e5e7eb,-10px 0 12px -10px rgba(17,24,39,.18)}' +
    'table.op-freeze td.op-cell{position:sticky;right:0;z-index:25;' +
      'box-shadow:-1px 0 0 #e5e7eb,-10px 0 12px -10px rgba(17,24,39,.18)}';
  (document.head || document.documentElement).appendChild(style);

  function bgOf(el) {
    if (!el || !window.getComputedStyle) return '';
    var c = getComputedStyle(el).backgroundColor;
    if (!c || c === 'transparent' || c === 'rgba(0, 0, 0, 0)') return '';
    return c;
  }
  /* 表头：按单元格 → 表头行 → thead → 同排其它表头 → 默认 的顺序取一个不透明底色 */
  function headerBg(cell) {
    var b = bgOf(cell) || bgOf(cell.parentElement) ||
      bgOf(cell.closest('thead')) || bgOf(cell.closest('table'));
    if (b) return b;
    var cells = (cell.parentElement && cell.parentElement.cells) || [];
    for (var i = 0; i < cells.length; i++) {
      if (cells[i] === cell) continue;
      var cb = bgOf(cells[i]);
      if (cb) return cb;
    }
    return '#f8fafc';
  }
  /* 行底色：行 → 单元格 → 白。固定列不能直接用 background:inherit，
     部分浏览器（Chromium）下继承来的背景不会绘制，因此取实际颜色写入。 */
  function rowBg(row, cell) {
    return bgOf(row) || bgOf(cell) || '#fff';
  }

  /* 鼠标悬停时同步固定列底色，避免固定列与整行高亮不一致（每张表只绑定一次） */
  function bindHover(tb) {
    if (tb.__opHoverBound) return;
    tb.__opHoverBound = true;
    function cellOf(tr) {
      if (!tr || !tr.cells) return null;
      var idx = Number(tb.getAttribute('data-op-idx'));
      var c = tr.cells[idx];
      return c && c.classList.contains('op-cell') ? c : null;
    }
    tb.addEventListener('mouseover', function (e) {
      var tr = e.target && e.target.closest ? e.target.closest('tr') : null;
      if (!tr || !tb.contains(tr) || (e.relatedTarget && tr.contains(e.relatedTarget))) return;
      var cell = cellOf(tr);
      if (!cell) return;
      cell.style.backgroundColor = ''; // 先还原，让 :hover 样式生效后再读取
      cell.style.backgroundColor = bgOf(cell) || bgOf(tr) || cell.getAttribute('data-op-base') || '#fff';
    });
    tb.addEventListener('mouseout', function (e) {
      var tr = e.target && e.target.closest ? e.target.closest('tr') : null;
      if (!tr || !tb.contains(tr) || (e.relatedTarget && tr.contains(e.relatedTarget))) return;
      var cell = cellOf(tr);
      if (!cell) return;
      setTimeout(function () {
        cell.style.backgroundColor = cell.getAttribute('data-op-base') || '#fff';
      }, 0);
    });
  }

  function mark(tb) {
    var thead = tb.tHead;
    if (!thead || !thead.rows.length) return;
    var idx = -1, headRow = null;
    for (var r = 0; r < thead.rows.length && idx < 0; r++) {
      var hs = thead.rows[r].cells;
      for (var i = hs.length - 1; i >= 0; i--) {
        var txt = (hs[i].textContent || '').replace(/\s+/g, '');
        if (txt.indexOf('操作') === 0) { idx = i; headRow = thead.rows[r]; break; }
      }
    }
    /* 只冻结位于最后一列的「操作」；若操作列排在最前（如部分报关/报价表），
       右侧冻结会遮挡数据列，保持原样不动。 */
    if (idx < 0 || !headRow || idx !== headRow.cells.length - 1) return;
    tb.classList.add('op-freeze');
    tb.setAttribute('data-op-idx', idx);

    var th = headRow.cells[idx];
    if (th && !th.classList.contains('op-cell')) {
      th.classList.add('op-cell');
      th.style.backgroundColor = headerBg(th);
    }

    for (var b = 0; b < tb.tBodies.length; b++) {
      var rows = tb.tBodies[b].rows;
      for (var j = 0; j < rows.length; j++) {
        var row = rows[j];
        var cell = row.cells[idx];
        if (!cell || cell.colSpan > 1) continue;
        if (!cell.classList.contains('op-cell')) cell.classList.add('op-cell');
        if (!cell.getAttribute('data-op-base')) {
          var base = rowBg(row, cell);
          cell.setAttribute('data-op-base', base);
          cell.style.backgroundColor = base;
        }
      }
    }
    bindHover(tb);
  }

  function scan() {
    var tables = document.querySelectorAll('table');
    for (var i = 0; i < tables.length; i++) mark(tables[i]);
  }

  var timer = 0;
  function schedule() {
    if (timer) return;
    timer = setTimeout(function () { timer = 0; scan(); }, 120);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', schedule);
  else schedule();
  new MutationObserver(schedule).observe(document.documentElement, { childList: true, subtree: true });
  window.addEventListener('resize', schedule);
})();
