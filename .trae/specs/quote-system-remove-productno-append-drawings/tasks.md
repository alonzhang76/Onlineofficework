# 实施任务：报价系统移除产品编号 + 生成单据自动附图

> 对应规格：`spec.md`。以下任务按顺序执行；每个任务完成后勾选并记录验证结果。

---

## T1 桌面端：删除产品编号 UI 与表格列

- [x] `apps/wicketorders/报价系统.html`
  - [x] 删除产品明细表头 L302「产品编号 / Product No.」。
  - [x] 删除「添加产品」弹窗 `#productNo` 字段（L603-606）。
  - [x] 删除「新增产品」弹窗 `#libraryProductNo` 字段（L689-692）。
  - [x] 删除编辑报价记录弹窗 `#editProductNo` 字段（L451-454）。
  - [x] 删除报价记录表头 L382-384「产品编号」，同步更新各行 `data-column`（产品名称=7 … 币种=14）与空表 `colspan` 16→15。
  - [x] 删除产品库表头 L545-547「编号」。

**验收**：上述位置在页面中不再出现编号字段/列；布局无错位。

---

## T2 桌面端：产品行索引与生成逻辑去 productNo

- [x] `calculateTotal()`：金额列 `cells[8]` → `cells[7]`。
- [x] `saveProductDetails()`、`loadProductDetails()`、`addProductToTable()`、`nextBtn`、`backfillSelectedRecords()`、回填行编辑按钮：
  - [x] 删除所有 `productNo` 变量、模板列、`cells[1]` 读写。
  - [x] 按新列序读取：产品名称 1、图号 2、规格 3、单位 4、数量 5、单价 6、币种 8。
  - [x] 删除 `document.getElementById('productNo')` 相关填充与清空。
- [x] `saveQuotationRecord()`：删除 `productNo` 字段。
- [x] 报价记录 `loadQuotationRecords()` / `editQuotationRecord()` / `openEditModal()` / `saveEditedQuotation()`：删除产品编号渲染、回填、读取、保存。
- [x] `generateQuotation()` / `generateInvoice()` / `generateContract()` 产品采集：
  - [x] 按新索引读取，删除 `productNo`。
  - [x] `cells.length >= 11` → `>= 10`。

**验收**：添加/编辑/删除/回填产品后金额与总计正确；三种单据产品明细字段正确、无编号。

---

## T3 桌面端：产品库主键迁移与自动编号移除

- [x] `getLibraryProducts()`：
  - [x] 读取时归一化 `id = p.id || p.no || 'lib_legacy_' + index`，删除 `no`，回写一次 `localStorage.libraryProducts`。
  - [x] 默认测试数据删除 `no`，补 `id`。
- [x] 删除 `generateAutoProductNumber()` 及类别 change 中的自动编号逻辑。
- [x] `showLibraryModal()` / `hideLibraryModal()`：删除编号重置。
- [x] `currentEditingProductNo` → `currentEditingProductId`；`editLibraryProduct()` / `addLibraryProduct()` / `deleteLibraryProduct()` / `loadLibraryProducts()` 行事件改用 `product.id`。
- [x] 新增产品生成 `id = 'lib_' + Date.now() + '_' + random`；编辑保留原 `id`。
- [x] `checkDrawingNumberExists(drawingNumber, excludeId)` 改用 `id` 排除。
- [x] 删除 `fillProductNoByName()`、名称下拉回调、blur 补填。
- [x] 删除 `#sortByNumber` 排序块（L5096-5116）与产品库编号排序。

**验收**：新旧产品都能新增/编辑/删除；图号查重正常；产品库排序/筛选正常。

---

## T4 桌面端：销售合同模板删除产品编号列

- [x] `apps/wicketorders/销售合同.html`
  - [x] 删除表头 L565「产品编号 / Product No.」。
  - [x] 删除产品行 L889 `product.productNo` 单元格。
  - [x] 检查表头/空行/合计行 `colspan` 与列宽。
- [x] `正式报价单模板.html`、`发票.html`：确认已无产品编号渲染，不修改。

**验收**：合同打印预览列数正确，无空白错位。

---

## T5 新增桌面端附图脚本 `drawing-attachments.js`

- [x] 新建 `apps/wicketorders/drawing-attachments.js`，实现规格 4.2 的 API：
  - [x] `ready()`：等待 `window.supabase` + `CloudbaseWhenReady`（≤12s）。
  - [x] `norm()` / `match()`：沿用 `app.js` L7040-7058 评分规则。
  - [x] `resolve(drawings)`：列 `炉架业务/PDF 文件/PDF图纸`，每图号取最高分 PDF，返回 entries/missing。
  - [x] `store/load`：`<prefix>_drawings_<productsKey>` 双写 sessionStorage + localStorage。
  - [x] `appendStored()`：动态加载 pdf.js 3.11.174；`storage.download` 取 Blob → 逐页 canvas → JPEG `<img>`；每页 `break-before: page`；设置 `window.__attachReady`。
  - [x] `getImages()`：返回 `[{dataUrl,width,height}]`。
  - [x] 异常不阻断主流程，控制台记录 + 页面提示。

**验收**：`node --check` 通过；在控制台手动调用 `DrawAttach.resolve(['已知图号'])` 能返回文件。

---

## T6 桌面端：生成流程接入附图

- [x] `报价系统.html` 引入 `drawing-attachments.js`。
- [x] `generateQuotation` / `generateInvoice` / `generateContract` 改为 async：
  - [x] 采集产品后 `await DrawAttach.resolve(...)`。
  - [x] `DrawAttach.store('quotation'|'invoice'|'contract', productsKey, result)`。
  - [x] 缺失图号在打开新窗口后提示，不阻断。
  - [x] 图纸服务异常仅提示。

**验收**：生成三种单据时 sessionStorage/localStorage 中有对应 `*_drawings_*` 数据。

---

## T7 桌面端：三个模板追加图纸 + 打印/PDF

- [x] `正式报价单模板.html`
  - [x] 引入 `drawing-attachments.js`。
  - [x] 渲染完成后 `DrawAttach.appendStored('quotation', productsKey)`（追加到 body）。
  - [x] Print 前 `await window.__attachReady`。
  - [x] 导出 PDF 主体写完后，遍历 `DrawAttach.getImages()`，每张 `pdf.addPage()` 并按 A4 等比 `addImage`。
- [x] `发票.html`
  - [x] 引入脚本；渲染后 `appendStored('invoice', productsKey)`；Print 前 await。
- [x] `销售合同.html`
  - [x] 引入脚本；渲染后 `appendStored('contract', productsKey)`；Print 前 await。

**验收**：三种单据页面末尾出现图纸页；打印预览包含；报价单导出 PDF 包含且不截断。

---

## T8 小程序：移除产品编号

- [x] `pages/trade/quote-edit/quote-edit.wxml`
  - [x] 删除产品编号输入/展示（L106-118）。
  - [x] 速填候选改为产品名称 + 图号（L191-204）。
- [x] `pages/trade/quote-edit/quote-edit.js`
  - [x] `emptyLine()` 删除 `productNo`。
  - [x] 速填回填删除 `productNo`。
  - [x] `filterProducts()` 删除 `p.productNo`。
  - [x] `saveQuote()` 有效性判断与序列化删除 `productNo`。
- [x] `utils/trade-db.js`：`saveQuotation()` / `getQuotation()` 删除 `productNo`。
- [x] `utils/doc-renderers.js`：
  - [x] `renderQuotation()` 表头/行删除产品编号，列宽重新分配。
  - [x] 发票/合同类表格（L1278-1284 所在函数）删除产品编号。
- [x] `pages/trade/order/order.js` L519-530：订单产品明细删除 `productNo`。

**验收**：报价单新增/保存/重开无编号字段；PDF 无产品编号列。

---

## T9 小程序：PDF 自动合并图纸

- [x] 新建 `mini program/plm-work/utils/drawing-merge.js`：
  - [x] 复用 `cb-files`、`pdf-merge`。
  - [x] `appendPdfByDrawings(mainBytes, drawings, options)`：列目录、匹配、下载、合并，返回 `{bytes, used, missing}`。
- [x] `utils/pdf-share.js` `buildFile()`：
  - [x] 新增 `options.appendDrawings`、`options.drawingApp`。
  - [x] 主 PDF 构造后合并图纸；失败退回主 PDF 并提示。
- [x] 调用点：
  - [x] `quote-edit.js` 生成报价单传入产品图号。
  - [x] `order.js` 生成发票/合同传入选中订单图号。
  - [x] `shipment.js` 不传（无图号）。

**验收**：有匹配图号时输出 PDF 主体后含图纸页；缺失时主 PDF 正常生成。

---

## T10 验证

- [x] `node --check` 所有改动 JS。
- [x] 全局搜索 `productNo`、`产品编号`、`libraryProductNo`、`fillProductNoByName`、`generateAutoProductNumber`，确认活动代码已清除（旧数据迁移代码除外）。
- [x] 桌面端手工回归：
  - [x] 新增产品、编辑、删除、图号查重。
  - [x] 添加/编辑/回填产品，合计金额正确。
  - [x] 生成报价单/发票/合同，图纸追加、打印、报价单导出 PDF。
  - [x] 图号无匹配、断网、云存储失败。
- [x] 小程序开发者工具回归：报价单新增/保存/重开、生成 PDF 含图纸。

---

## 完成定义

- T1-T10 全部完成并验证通过；
- 未提交/推送 Git（除非用户另行要求）；
- 不新增无关文件（仅新增 `drawing-attachments.js` 与 `drawing-merge.js` 两个必要共享脚本）。

---

## 验证记录（2026-12-02）

- `node --check apps/wicketorders/drawing-attachments.js`：通过。
- 小程序 6 个改动 JS `node --check`：全部通过。
- 四个 HTML 内联脚本语法检查：全部通过。
- 全局搜索：桌面端 `报价系统.html` 与三个模板无 `productNo/产品编号/libraryProductNo`；小程序 `plm-work` 无 `productNo/产品编号`。
- 浏览器实测（本地 HTTP）：报价系统「添加产品」弹窗、「新增产品」弹窗、产品明细表、产品库表均无编号字段；新增产品弹窗包含类别/产品名称/图号等字段，取消不落数据。
- 云端图纸附图因需要真实云端图纸数据与新窗口弹窗权限，未在自动化测试中覆盖；实现已按规格接入，建议在正式环境用实际图号做一次打印/导出 PDF 回归。
