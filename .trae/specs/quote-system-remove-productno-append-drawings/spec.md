# 报价系统：移除「产品编号」+ 生成单据自动附图 — 规格说明

> 对象：`apps/wicketorders/报价系统.html`（桌面端）与 `mini program/plm-work`（微信小程序）。
> 本文档为实施前规格，需用户确认后再改代码。现有 `.trae/specs` 中没有与本次需求匹配的规格。

---

## 1. 目标

1. **移除「编号 / 产品编号」**
   - 桌面端：`添加产品` 表单、`新增产品`（产品库）表单中的编号字段删除；产品明细表、报价记录表、产品库列表、编辑弹窗、销售合同模板中所有产品编号列删除；自动编号、名称→编号联动、按编号查重/编辑/删除等逻辑一并移除。
   - 小程序：报价编辑页产品行、速填候选、报价单/发票/合同渲染中的产品编号全部移除，数据读写不再包含 `productNo`。
2. **生成单据自动附图**
   - 点击「生成发票 / 生成报价单 / 生成合同」时，按每个产品行的「图号」到云端图纸库 `炉架业务/PDF 文件/PDF图纸/` 检索 PDF。
   - 生成的单据页面后面自动追加对应图纸页；打印时一并打印，导出 PDF 时一并写入；小程序生成 PDF 时把图纸 PDF 合并到主 PDF 之后。

---

## 2. 已确认的现状（实施依据）

### 2.1 桌面端（`apps/wicketorders/报价系统.html`，约 5175 行）

- 页面已引入 `../cloudbase-sync.js`（L5-7，`SUPABASE_APP_ID='wicketorders'`），**未引入** `../cloudbase/cfb.js`。
- 「添加产品」弹窗：`#addProductModal`，`#productNo` 在 L604-606，`#drawingNumber` 在 L612。
- 「新增产品」弹窗：`#addLibraryProductModal`，`#libraryProductNo` 在 L690-692（disabled，自动生成）。
- 产品明细表头：L301-313，产品编号为第 2 列（cell index 1）。
- 报价记录表头：L365-409，产品编号为第 8 列（含复选框/操作）；空表 `colspan="16"` 在 L3754。
- 编辑报价记录弹窗：`#editProductNo` 在 L452-454。
- 产品库表头：`data-sort-field="no"` 在 L545-547。
- 自动编号：`generateAutoProductNumber()` L3147-3184；类别 change L3202-3223；打开/关闭弹窗清空编号 L3199、L3442。
- 名称→编号联动：`fillProductNoByName()` L2636-2643，绑定 L2645，blur 补填 L2650-2654。
- 图号查重：`checkDrawingNumberExists(drawingNumber, excludeNo)` L3344-3377，以 `product.no` 作排除键。
- 产品库编辑/保存：`currentEditingProductNo` L3876；`editLibraryProduct()` L3879-3906；`addLibraryProduct()` L3908-3989，均以 `product.no` 为主键。
- 产品库渲染/删除：`loadLibraryProducts()` L3568-3659（编号列 L3628，事件 L3640-3647）；`deleteLibraryProduct(productNo)` L3711-3722。
- 旧的编号排序入口：`#sortByNumber` L5096-5116。
- 产品行读写遍布索引：`calculateTotal` 金额 `cells[8]` L2676；`saveProductDetails` L2705-2739；`loadProductDetails` L2742-2829；`addProductToTable` L2831-2980；`nextBtn` L2991-3081；回填 L4043-4199；报价记录渲染/编辑/保存 L3757-3785、L3852-3873、L4274-4337；生成三种单据的产品采集 L4621-4657、L4780-4816、L4914-4950。
- 生成单据：`generateQuotation` L4584-4728、`generateInvoice` L4739-4864、`generateContract` L4875-4999。数据通过 `sessionStorage` 的 `*_products_<key>` / `*_header_<key>` 传给模板，URL 只带 `productsKey`。
- 报价记录落库：`saveQuotationRecord()` L4541-4581，写入 `productNo`。

### 2.2 单据模板

| 文件 | 现状 | 打印/PDF |
|---|---|---|
| `正式报价单模板.html` | 产品行 L755-765 已无产品编号列；内容容器 `#quotationContent` L391 | `#printBtn` → `window.print()` L802；`#exportPdfBtn` → html2canvas + jsPDF L807-880 |
| `发票.html` | 产品行 L991-1010 已无产品编号列 | `#printBtn` → `window.print()` L1019 |
| `销售合同.html` | 表头仍有「产品编号」L565；产品行仍有 `product.productNo` L889 | `#printBtn` → `window.print()` L994 |

三个模板均已引入 `../cloudbase-sync.js`（各自 L7），因此模板页内可直接使用 `window.supabase` 访问云存储。

### 2.3 云端图纸库与匹配规则

- 路径：桶 `app-photos`，目录 `炉架业务/PDF 文件/PDF图纸/`。
- 桌面端已有实现：`apps/wicketorders/app.js` L7033 `DWG_DIR`、L7040-7058 `_dwNorm/_dwMatches`（忽略大小写与空格/下划线/连字符；完全匹配 100、前缀 80、包含 60）。
- 小程序已有实现：`pages/trade/order/order.js` L26-47 `DWG_APP/DWG_DIR/dwNorm/dwMatch`；`utils/cb-files.js` 提供 `list/downloadUrl`；`utils/pdf-merge.js` 提供 `mergePdfs(buffers)`。

### 2.4 小程序

- 报价编辑：`pages/trade/quote-edit/quote-edit.wxml` L106-118 产品行含产品编号；L191-204 速填候选显示 `productNo`。
- `quote-edit.js`：`emptyLine()` L20-25；速填回填 L345-363；`saveQuote()` L406-427；`filterProducts()` 按 `productNo` 搜索；生成报价单 PDF L460-471（`renderQuotation`）。
- `utils/trade-db.js`：`saveQuotation()` L1217-1225、`getQuotation()` L1253-1259 读写 `productNo`。
- `utils/doc-renderers.js`：`renderQuotation()` L573-597 表头含产品编号、L704-710 行输出 `p.productNo`；另有表格模板 L1278-1284 也含产品编号（发票/合同类）。
- 订单制作发票/合同：`pages/trade/order/order.js` L519-530 把订单号写入 `productNo`；L563-574 调用 `renderSalesInvoice` / `renderSalesContract`。
- 出运商业发票：`pages/trade/shipment/shipment.js` L358-375 调用 `renderInvoice`（无图号数据）。
- PDF 生成：`utils/pdf-share.js` `buildFile()` L65-145：Canvas → JPEG → `pdf-builder.buildPDF` → 写文件；`utils/pdf-merge.js` `mergePdfs()` L152 可合并多个 PDF。

---

## 3. 第一部分：移除「编号 / 产品编号」

### 3.1 桌面端字段与列

**产品明细表新列序（共 11 列）：**

| index | 列 |
|---|---|
| 0 | 序号 |
| 1 | 产品名称 |
| 2 | 图号 |
| 3 | 规格型号 |
| 4 | 单位 |
| 5 | 数量 |
| 6 | 单价 |
| 7 | 金额 |
| 8 | 币种 |
| 9 | 备注 |
| 10 | 操作 |

改动点：

1. 删除 L302 产品编号表头；`#addProductModal` 删除 L603-606 编号字段（基本信息剩产品名称/图号/规格）；`#addLibraryProductModal` 删除 L689-692 编号字段（基本信息剩类别/产品名称/图号）。
2. 删除编辑报价记录弹窗 L451-454 的 `#editProductNo`。
3. 删除产品库表头 L545-547「编号」；产品库新列序：操作 0、类别 1、产品名称 2、图号 3、规格 4、单位 5、单价 6、币种 7、备注 8。
4. 报价记录表删除 L382-384 产品编号表头；新列序：复选框 0、操作 1、报价单号 2、报价日期 3、客户 4、条款 5、付款 6、产品名称 7、图号 8、规格 9、单位 10、数量 11、单价 12、金额 13、币种 14；同步更新各行 `data-column` 与空表 `colspan` 16→15。
5. 所有产品行模板、读取、回填、编辑按第 3.1 节新列序调整索引；涉及函数：
   - `calculateTotal()`：金额 `cells[8]` → `cells[7]`。
   - `saveProductDetails()` / 回填提取：产品名称 1、图号 2、规格 3、单位 4、数量 5、单价 6、币种 8。
   - `loadProductDetails()` / `addProductToTable()` / `nextBtn` / 回填编辑按钮：按同一索引读写，删除所有 `productNo` 变量与单元格。
   - `generateQuotation/Invoice/Contract` 产品采集：名称 1、图号 2、规格 3、单位 4、数量 5、单价 6、币种 8；`cells.length >= 11` → `>= 10`。
6. `saveQuotationRecord()`、报价记录渲染/编辑/保存：删除 `productNo` 字段。
7. 产品库主键改造（删除用户可见编号后仍需稳定主键）：
   - 新增内部字段 `id`；`getLibraryProducts()` 读取时归一化：`id = p.id || p.no || 'lib_legacy_' + index`，随后删除 `no`，并回写一次 `localStorage.libraryProducts`。
   - `currentEditingProductNo` → `currentEditingProductId`；`editLibraryProduct` / `addLibraryProduct` / `deleteLibraryProduct` / 行事件全部改用 `product.id`。
   - 新增产品保存时生成 `id = 'lib_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8)`；编辑时保留原 `id`。
   - 默认测试数据 L3458-3469 删除 `no`，补 `id`。
8. 图号查重 `checkDrawingNumberExists(drawingNumber, excludeId)` 改为按 `id` 排除。
9. 删除 `generateAutoProductNumber()`、类别 change 中的自动编号、打开/关闭弹窗中的编号重置、`fillProductNoByName()` 及其绑定与 blur 监听、`#sortByNumber` 排序块。
10. 搜索报价记录按整行文本搜索，无需改；产品库排序去掉 `no` 字段。

### 3.2 销售合同模板

- 删除 `销售合同.html` L565「产品编号 / Product No.」表头与 L889 的 `productNo` 单元格；同步检查表头/空行/合计行的 `colspan` 与列宽。
- `正式报价单模板.html`、`发票.html` 已无产品编号列，仅确认不再读取/渲染 `productNo`（当前已符合，无需改）。

### 3.3 数据兼容

- 旧 `quotationRecords` 中残留的 `productNo` 不再展示；编辑保存时自然丢弃。
- 旧 `libraryProducts` 的 `no` 在首次读取时迁移为 `id` 后删除；不丢失产品。
- 旧 `productDetails` 中的 `productNo` 字段在 `loadProductDetails` 中被忽略，保存时不再写回。

### 3.4 小程序

1. `quote-edit.wxml` L106-118：删除产品编号输入/展示；产品行保留产品名称、图号、规格、单位、数量、单价、币种、备注。
2. L191-204 速填候选：不再显示 `item.productNo`，改为显示 `item.productName`，副标题显示 `item.drawingNumber`。
3. `quote-edit.js`：
   - `emptyLine()` 删除 `productNo`。
   - 速填选择回填删除 `productNo`。
   - `filterProducts()` 从匹配字段中删除 `p.productNo`。
   - `saveQuote()` 行有效性判断改为 `productName || drawingNumber || quantity || unitPrice`，序列化不再包含 `productNo`。
4. `trade-db.js`：`saveQuotation()`、`getQuotation()` 删除 `productNo` 写入/还原。
5. `doc-renderers.js`：
   - `renderQuotation()` 表头删除产品编号列，列宽重新分配（图号列接收宽度）；行渲染删除 `p.productNo`。
   - 发票/合同类表格模板（L1278-1284 所在渲染函数）同样删除产品编号列。
6. `pages/trade/order/order.js` L519-530：构造 `products` 时删除 `productNo`（原用于放订单号）；订单号仍保留在 header 的 `orderNo/quotationNo`。

---

## 4. 第二部分：生成单据自动附图

### 4.1 总体方案

**桌面端**：新增一个共享脚本 `apps/wicketorders/drawing-attachments.js`，由 `报价系统.html` 与三个模板共同引入。

- `报价系统.html`（有完整 CloudBase 同步）：生成单据前调用 `DrawAttach.resolve(drawings)` 检索云端并 `DrawAttach.store(prefix, productsKey, result)`。
- 模板页：渲染完主体后调用 `DrawAttach.appendStored(prefix, productsKey, { container })`，把图纸 PDF 逐页转成图片追加到页面末尾。
- 打印：图纸图片位于正常文档流，且每页 `break-before: page`，`window.print()` 自动包含。
- 报价单导出 PDF：jsPDF 在主体页面之后逐页 `addPage()+addImage()` 写入 `DrawAttach.getImages()`，保证图纸从新页开始、不跨页切割。
- 发票/合同无导出 PDF 按钮，使用浏览器「打印 → 另存为 PDF」即可包含附图。

**小程序**：新增 `mini program/plm-work/utils/drawing-merge.js`，复用 `cb-files` + `pdf-merge`；`pdf-share.buildFile()` 增加可选参数，把主 PDF 与图纸 PDF 合并后再写文件。

### 4.2 `drawing-attachments.js` API

```js
window.DrawAttach = {
  ROOT: '炉架业务',
  DIR: 'PDF 文件/PDF图纸',
  BUCKET: window.STORAGE_BUCKET || 'app-photos',

  // 等待 window.supabase 与 CloudbaseWhenReady（最多 12s）
  ready(): Promise<boolean>,

  // 匹配：忽略大小写/空格/下划线/连字符；完全 100、前缀 80、包含 60
  norm(s): string,
  match(fileNames, drawing): string[],

  // 云端列目录并解析每个图号的最佳匹配
  // 返回 { entries:[{drawingNumber,fileName}], missing:[drawingNumber] }
  resolve(drawings): Promise<{entries:Array, missing:Array}>,

  // 结果持久化：同时写 sessionStorage 与 localStorage，键名 <prefix>_drawings_<productsKey>
  store(prefix, productsKey, payload): void,
  load(prefix, productsKey): Object|null,

  // 追加到页面末尾；返回 Promise<number> 表示成功追加的图纸数
  // options.container：默认 document.body；报价单传 #quotationContent 之外的 body
  appendStored(prefix, productsKey, options): Promise<number>,

  // 供报价单 jsPDF 使用：已渲染图纸页 [{dataUrl,width,height}]
  getImages(): Array,
};
```

实现要点：

1. `resolve`：
   - `const st = window.supabase.storage.from(BUCKET);`
   - `const r = await st.list(ROOT + '/' + DIR, { limit: 1000 });`
   - 过滤 `.pdf`；对每个非空图号取 `match()` 的**第 1 个**（最高分）文件；无匹配进入 `missing`。
   - 同一图号去重；同一文件只取一次。
2. `appendStored`：
   - 读取 `store` 的结果；若无则直接返回 0。
   - 动态加载 pdf.js（`https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.min.js`，worker 指向同版本 `pdf.worker.min.js`）。
   - 对每个文件：`st.download(ROOT + '/' + DIR + '/' + fileName)` 取 Blob（兼容 `data.fileContent`），`arrayBuffer()` 后交给 `pdfjsLib.getDocument({data})`。
   - 逐页渲染到 canvas（scale 2），`toDataURL('image/jpeg', 0.92)`，生成 `<img>`。
   - 页面结构：
     ```html
     <section class="drawing-attach-root">
       <section class="drawing-page">
         <div class="drawing-cap">图纸附图：<图号> — <文件名>（第 n/m 页）</div>
         <img src="data:image/jpeg;base64,...">
       </section>
       ...
     </section>
     ```
   - 样式（内联注入）：白底、A4 内容宽度（约 190mm）、`break-before: page`、图片 `width:100%;height:auto`。
   - 加载中在页面右下角显示 `no-print` 提示；完成后移除。
   - 设置 `window.__attachReady` 为本次 Promise；`getImages()` 返回已渲染图片。
3. 失败处理：pdf.js 加载失败、下载失败、解析失败时在控制台记录并 toast/追加一行文字提示，不阻断主单据。
4. 匹配策略：一个图号只取最高分文件；该 PDF 的所有页都追加。

### 4.3 `报价系统.html` 接入

1. 在 L6 后新增：`<script src="drawing-attachments.js?v=20261202a"></script>`。
2. `generateQuotation` / `generateInvoice` / `generateContract` 改为 `async`：
   - 采集产品后，`const dwg = await DrawAttach.resolve(products.map(p => p.drawingNumber));`
   - `DrawAttach.store('quotation'|'invoice'|'contract', productsKey, dwg);`
   - 若 `dwg.missing.length`，在打开新窗口后 `alert('以下图号未找到云端图纸，已跳过：...')`；不阻止生成。
   - `try/catch` 包裹；图纸服务不可用时仅提示，主流程继续。
3. 不引入 `cfb.js`，直接用 `window.supabase`，避免与现有页面结构冲突。

### 4.4 三个模板接入

每个模板底部新增 `<script src="drawing-attachments.js?v=20261202a"></script>`，并在产品渲染完成后调用：

| 模板 | prefix | 调用位置 | container |
|---|---|---|---|
| `正式报价单模板.html` | `quotation` | `getQueryParams()` 返回后、`populateData(data)` 之后 | `document.body`（打印用） |
| `发票.html` | `invoice` | 数据加载并渲染产品后 | `document.body` |
| `销售合同.html` | `contract` | 数据加载并渲染产品后 | `document.body` |

打印按钮统一改为：

```js
printBtn.addEventListener('click', async () => {
  if (window.__attachReady) { try { await window.__attachReady; } catch (e) {} }
  window.print();
});
```

`正式报价单模板.html` 的 `exportPdfBtn`：

1. 开始前 `await window.__attachReady`。
2. 主体仍按现有 html2canvas 分页逻辑输出。
3. 主体页写完后，遍历 `DrawAttach.getImages()`：每张图 `pdf.addPage()`，按 A4 可打印区域等比缩放后 `pdf.addImage(...)`。
4. 这样图纸不会因长图切片被截断。

### 4.5 小程序接入

新增 `utils/drawing-merge.js`：

```js
module.exports = {
  appendPdfByDrawings(mainBytes, drawings, options)
  // 返回 Promise<{ bytes, used, missing }>
};
```

流程：

1. 去重、去空图号。
2. `cbFiles.list('PDF 文件/PDF图纸', 'trade')` → 过滤 PDF → `dwMatch` 取每个图号最高分文件。
3. `cbFiles.downloadUrl('trade', file)` → `wx.downloadFile` → `fs.readFileSync(tempFilePath)` → `Uint8Array`。
4. `pdfMerge.mergePdfs([mainBytes, ...drawingBytes])`。
5. 任一图纸下载/合并失败：跳过该图纸并记入 `missing`，仍返回主 PDF。

`utils/pdf-share.js` `buildFile()` 新增可选 `options.appendDrawings`（图号数组）与 `options.drawingApp`（默认 `'trade'`）：

- 主 PDF 构造完成后，若 `appendDrawings` 非空，调用 `drawingMerge.appendPdfByDrawings(new Uint8Array(pdfBuffer), ...)`。
- 合并成功写合并后的 bytes；失败写主 PDF，并 toast「图纸附加失败，已生成主单据」。
- 不影响未传该参数的现有调用。

调用点：

| 文件 | 单据 | 传入图号来源 |
|---|---|---|
| `pages/trade/quote-edit/quote-edit.js` L460 | 报价单 | `doc.products.map(p => p.drawingNumber)` |
| `pages/trade/order/order.js` L563 | 发票/合同 | 选中订单 `orders.map(o => o.drawingNo)` |
| `pages/trade/shipment/shipment.js` L370 | 商业发票/装箱单 | 无图号数据，不传（保持现状） |

---

## 5. 非目标

- 不改变云端图纸库目录结构、上传流程、图号匹配评分规则。
- 不改动无关的订单/工资/电镀模块。
- 不新增数据库表；不改 CloudBase 同步机制。
- 不实现图纸在线编辑或 OCR。

---

## 6. 验收标准

### 6.1 桌面端

1. 「添加产品」「新增产品」弹窗中不再出现「编号 / Number / 产品编号」。
2. 产品明细表、报价记录表、产品库列表、编辑报价记录弹窗、销售合同模板中不再出现产品编号列/字段。
3. 新增产品可正常保存、编辑、删除；旧产品库数据仍可编辑/删除（内部 `id` 迁移成功）。
4. 添加/编辑/回填产品后金额、总计计算正确（列索引未错位）。
5. 生成报价单/发票/合同后，页面末尾出现以图号匹配到的图纸页；点击 Print，打印预览包含图纸页。
6. 报价单「导出 PDF」生成的文件包含主体页 + 图纸页，且每张图纸从新页开始、无横向截断。
7. 图号无匹配时不阻止单据生成，并给出缺失清单提示。
8. 网络/云存储异常时主单据仍可生成。

### 6.2 小程序

1. 报价编辑页产品行、速填候选、报价单/发票/合同 PDF 中不再显示产品编号。
2. 新增/复制/保存报价单后重新打开，数据字段正确、无 `productNo` 残留。
3. 生成报价单/发票/合同 PDF 时，若图号能在 `炉架业务/PDF 文件/PDF图纸` 匹配到 PDF，输出文件在主体页后包含图纸页。
4. 图纸缺失或下载失败时仍生成主 PDF，并提示缺失。

### 6.3 静态检查

- `node --check` 通过所有改动的 `.js` 文件。
- 全局搜索确认活动代码中不再有 `productNo` / `产品编号` / `libraryProductNo`（数据迁移兼容代码与旧数据读取除外）。

---

## 7. 风险与回退

| 风险 | 处理 |
|---|---|
| 桌面端产品表列索引错位 | 按第 3.1 节新列序逐函数核对；重点回归添加/编辑/回填/合计/三种单据生成 |
| 旧产品库无 `no` 主键后无法编辑/删除 | 首次读取迁移 `id` 并回写；`id` 生成后持久化 |
| pdf.js CDN 不可用 | 图纸加载失败仅提示，主单据不受影响；后续可改为本地放置 `pdf.min.js` |
| 跨域下载图纸失败 | 使用 `supabase.storage.download()` 取 Blob，而非直接 fetch 签名 URL |
| 报价单 PDF 图纸被切片截断 | 图纸不进入 html2canvas 长图，改为 jsPDF 单独 `addPage` |
| 小程序 PDF 合并格式不支持 | 捕获异常，退回主 PDF；提示用户电脑端处理 |
| 打印时图纸过大/过小 | 统一按 A4 内容宽度等比缩放；横向图纸整页缩放，保持可读 |

回退：本次改动集中在报价系统 4 个 HTML + 1 个新脚本，以及小程序 6 个文件；可按文件回退。

---

## 8. 实施顺序

1. 桌面端移除产品编号（HTML → JS 列索引/主键 → 合同模板）。
2. 新增 `drawing-attachments.js`，接入 `报价系统.html` 生成流程。
3. 三个桌面模板接入附图、打印与 PDF 导出。
4. 小程序移除产品编号（页面/数据/渲染器）。
5. 小程序新增 `drawing-merge.js`，扩展 `pdf-share.buildFile` 并接入三个调用点。
6. 静态检查 + 桌面端手工回归 + 小程序开发者工具验证。

---

## 9. 默认决策（如无异议按此实施）

1. 一个图号匹配多个 PDF 时，只附图**评分最高**的一个；该 PDF 的全部页面都附。
2. 图号缺失或下载失败：**不阻断**单据生成，生成后提示缺失图号。
3. 桌面端图纸页统一按 **A4 纵向** 等比缩放；横向图纸整页缩小，不旋转。
4. 小程序图纸 PDF 采用**直接合并**，不再转图片。
5. 产品库删除编号后，用内部 `id` 维持编辑/删除主键，不保留任何可见编号。
