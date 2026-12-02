# 报销系统发票识别/台账筛选与工资汇总重置 - 变更规格

## Overview
- **Summary**: 修复报销系统（桌面 Web + 微信小程序）发票导入时的金额识别错误与「云端原件」缺失问题；为发票台账补充付款/结算/收款对象/付款状态筛选并在每条发票上展示付款状态；在工资应用「工资汇总表」筛选条件中，于「查询」按钮右侧新增「重置」按钮。
- **Purpose**: 让用户导入的电子发票金额准确、云端原件可追溯，并提升台账与工资汇总的筛选效率。
- **Target Users**: 报销系统管理员/审核人/报销人；工资系统管理员。

## Background & Context
以用户上传的发票 `100003435989-电子发票-26117000001928006786-20261202-143008.pdf` 实测：

1. **合计金额识别错误（小程序端）**
   - `mini program/plm-work/utils/reim-pdf.js` 的 `extractAmounts()` 在「兜底3」中，从「价税合计」标签行向后最多 6 行查找**第一个** `¥金额`。
   - 该 PDF 的文本行顺序为：
     - `合计`
     - `价税合计（大写）`
     - `¥30.43 ¥1.83`（这是「合计」金额行）
     - `叁拾贰圆贰角陆分 ¥32.26`（这才是价税合计）
     - `（小写）`
   - 因此 `total_amount` 被错误取成 `30.43`，应为 `32.26`。
   - 桌面端 `apps/reimbursement-system/static/pdf-parse.js` 末尾有「金额/税额/价税合计知二推三」的互推兜底，所以桌面端结果正确；小程序端缺少该兜底。

2. **「云端提示没有这发票」/「无云端原件」**
   - `reim-db.js` 的 `normName()` 只去空白、不做全半角归一。发票购买方为 `普利美(常州)环境工程科技有限公司`（半角括号），公司抬头为 `普利美（常州）环境工程科技有限公司`（全角括号），导致 `matchCompany()` 匹配失败 → `direction/company_short` 为空。
   - `import.js` 中 `cloudKey` 仅在 `company.company_short && company.direction` 时生成，匹配失败时 `cloudKey=''`，**PDF 根本没有上传**。
   - 详情页 `openOriginal()` 推导路径时 `company_short/direction` 为空，只尝试 `PDF/未分类/待分类/{发票号}.pdf`，该文件实际不存在，最终提示「该发票无云端原件」。
   - 重复导入分支直接跳过，不会补传缺失的 PDF，历史记录无法自愈。
   - 桌面端 `apps/reimbursement-system/static/store.js` 的 `_normName()` 已使用 `NFKC` 归一，因此桌面端匹配正常；但服务端 `app.py` 的 `_norm_name()` 仍未归一。

## Functional Requirements

### FR-1 小程序发票金额解析修正
- 修改 `reim-pdf.js` `extractAmounts()`：
  - 「兜底3」优先匹配「中文大写金额 + `¥小写`」同行（正则含 `[零壹贰叁肆伍陆柒捌玖拾佰仟万亿圆元角分整]`），命中即取该金额。
  - 其次才取窗口内**仅含一个 `¥金额`** 的行；跳过 `¥30.43 ¥1.83` 这类双金额行。
  - 文件末尾追加与桌面端一致的互推兜底：`total = amount + tax`；`tax = total - amount`；`amount = total - tax`（保留两位小数）。
- 验收：同一 PDF 解析结果 `amount=30.43, tax_amount=1.83, total_amount=32.26`。

### FR-2 公司抬头匹配全半角归一
- 修改 `mini program/plm-work/utils/reim-db.js` `normName()`：先 `String.prototype.normalize('NFKC')`（不存在时手工把 `（）`→`()`），再去空白。
- 同步修改 `apps/reimbursement-system/app.py` `_norm_name()`：使用 `unicodedata.normalize('NFKC', s)` 后去空白（服务端导入/方向重算一致）。
- 验收：`matchCompany('普利美(常州)环境工程科技有限公司', ...)` 返回 `direction='进项'`, `company_short='普利美'`。

### FR-3 导入必须归档 PDF，并支持重复导入自愈
- 修改 `mini program/plm-work/pages/reimbursement/import/import.js` `processOne()`：
  - `cloudKey` 始终用 `db.cloudPdfKey(company.company_short, company.direction, parsed.invoice_no)` 生成（函数内部已有 `PDF/未分类/待分类/` 兜底），不再因未匹配公司而不上传。
  - 重复发票分支：若库中已存在该发票且 `cloud_path` 为空，则将本次选择的 PDF 上传到推导路径，并调用 `db.saveInvoice(Object.assign({}, existing, { cloud_path }))` 回写；状态提示为「已存在，已补传原件」。已有 `cloud_path` 时保持原样跳过。
- 验收：再次导入该票据后，记录 `cloud_path` 非空，详情页可打开原件。

### FR-4 详情页云端原件多路径兜底
- 修改 `list.js` `openOriginal()`：
  - 候选路径依次为：`cur.cloud_path` → `db.cloudPdfKey(cur.company_short, cur.direction, invoice_no)` → 用 `db.matchCompany(cur.buyer_name, cur.seller_name)` 重算后的路径 → `db.cloudPdfKey('', '', invoice_no)`。
  - 逐个尝试下载，成功后 `healCloudPath()` 回写实际路径；全部失败才提示「该发票无云端原件」。

### FR-5 桌面端发票台账新增 4 个筛选
- 文件：`apps/reimbursement-system/static/index.html`
- 在「筛选查询」区域「状态」后新增 4 个下拉（宽度约 120px）：
  - `f_paid`：付款 → 全部 / 已付款 / 未付款（已付款 = `paid_amount > 0`）
  - `f_settle`：结算 → 全部 / 正常付款 / 仅做账
  - `f_payee`：收款对象 → 全部 / 销售方 / 报销人
  - `f_pay_status`：付款状态 → 全部 / 未付款 / 部分付款 / 已付清
- `loadLedger()` 与 `exportOriginalsPdf()` 增加对应过滤：
  - `f_paid`：`已付款` 保留 `Number(r.paid_amount)>0`，`未付款` 保留 `<=0`。
  - `f_settle`：`r.settle`。
  - `f_payee`：`r.payee`（空值按 `销售方`）。
  - `f_pay_status`：用 `ReimStore.paymentInfo(r.total_amount, r.paid_amount).status` 比较。
- `resetFilter()` 同步清空新增 4 个下拉。

### FR-6 小程序发票台账新增 4 个筛选
- 文件：`pages/reimbursement/list/list.{js,wxml,wxss}`、`utils/reim-db.js`
- `queryInvoices()` 增加参数：`settle`、`payee`、`payStatus`、`paid`（`'paid'|'unpaid'`），并在过滤逻辑中实现（`payee` 空值按 `销售方`，付款状态用 `paymentInfo`）。
- `list.wxml` 在方向筛选行下方新增一行 4 个 `<picker>`：结算 / 收款对象 / 付款状态 / 付款（全部、已付款、未付款）。
- `list.js` 增加选项数组、索引与 `onSettleFilter/onPayeeFilter/onPayStatusFilter/onPaidFilter`，`render()` 传入新条件。

### FR-7 发票台账逐条显示付款状态
- 小程序 `list.js` `render()` 为每行计算 `payStatus`（`db.paymentInfo`）与 `payStatusColor`；`list.wxml` 在发票号行追加徽标：
  - `已付清` 显示「已付款」（绿色），`部分付款`（黄色），`未付款`（灰色），`仅做账` 显示「仅做账」（灰）。
- 桌面端台账「付款」列已存在徽标；将「已付清」展示文案统一改为「已付款」（不改底层状态值），确保视觉上明确。

### FR-8 桌面端工资汇总表新增「重置」按钮
- 文件：`apps/wage/index.html`，位置 `L703-L709` 按钮组。
- 在「查询」按钮右侧插入 `<button class="btn btn-outline" onclick="resetQueryFilters()">重置</button>`。
- 新增 `resetQueryFilters()`：清空 `queryStartDate`、`queryEndDate`、`queryEmployee`（置 `''`）、`queryProcess`、`queryCustomer`、`queryOrderNo`，然后调用 `executeQuery()`。

### FR-9 小程序工资汇总表新增「重置」按钮
- 文件：`pages/wage/query/query.wxml`、`query.js`
- 在「查询」按钮右侧插入 `<view class="btn btn-outline" bindtap="resetFilters">重置</view>`。
- 新增 `resetFilters()`：`startDate/endDate/empFilter/processFilter/customerFilter/orderNoFilter` 置空、`empIndex` 置 0，然后 `executeQuery()`（保留结果区搜索框 keyword 不变）。

## Non-Goals
- 不改动发票状态流、付款登记、进销项统计口径。
- 不新增扫描件 OCR。
- 不改工资计算/同步逻辑。
- 不提交 Git。

## Technical Constraints
- 小程序主包体积受限，不引入新依赖。
- 现有数据字段与云端键 `reim_invoices` / `reim_companies` 保持不变。
- 历史发票方向为空时，依赖 `store.js` 已有自愈逻辑；小程序端新增的 `normName` 归一后，`saveInvoice` 会重算方向。

## Acceptance Criteria
- **AC-1**: 用用户上传的 PDF 导入，小程序解析得到 `total_amount=32.26`。
- **AC-2**: 该 PDF 导入后 `company_short='普利美'`、`direction='进项'`，`cloud_path` 指向 `PDF/普利美/进项发票/26117000001928006786.pdf` 或未分类兜底路径，详情页可打开原件。
- **AC-3**: 对已存在但缺原件的发票再次导入同一 PDF，可补传并回写 `cloud_path`。
- **AC-4**: 桌面与小程序台账可按付款/结算/收款对象/付款状态筛选，结果与汇总金额一致。
- **AC-5**: 台账每条发票可见付款状态徽标（已付款/部分付款/未付款/仅做账）。
- **AC-6**: 工资汇总表桌面与小程序「重置」按钮可清空全部筛选条件并立即刷新结果。

## Verification Plan
1. `node --check` 检查：`reim-pdf.js`、`reim-db.js`、`import.js`、`list.js`、`query.js`。
2. Node 脚本调用 `reimPdf.parseInvoicePdf` 解析用户 PDF，断言 `total_amount==='32.26'`。
3. Node 脚本调用 `reim-db` 的 `normName/matchCompany`（mock 公司数据），断言半角购买方可匹配「普利美」。
4. `python3 -m py_compile apps/reimbursement-system/app.py`。
5. 静态检查 `apps/reimbursement-system/static/index.html`、`apps/wage/index.html` 新增元素与函数引用成对存在。
