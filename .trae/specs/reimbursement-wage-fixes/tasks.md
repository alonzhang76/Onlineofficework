# 报销系统发票识别/台账筛选与工资汇总重置 - 实施计划

## [x] Task 1: 修正小程序发票金额解析
- **Status**: `completed`
- **Priority**: high
- **Depends On**: None
- **Files**: `mini program/plm-work/utils/reim-pdf.js`
- **Description**:
  - 修改 `extractAmounts()` 的「兜底3」：优先取「中文大写金额 + ¥小写金额」同行；其次取窗口内单 `¥` 金额行，跳过双金额行。
  - 在 `extractAmounts()` 返回前追加互推兜底：`total=amount+tax`、`tax=total-amount`、`amount=total-tax`（两入一出，保留 2 位小数）。
- **Acceptance**: AC-1
- **Test**: 用 `/Users/alonzhang/Downloads/100003435989-电子发票-26117000001928006786-20261202-143008.pdf` 调用 `parseInvoicePdf`，断言 `total_amount==='32.26'`。

## [x] Task 2: 公司抬头全半角归一
- **Status**: `completed`
- **Priority**: high
- **Depends On**: None
- **Files**: `mini program/plm-work/utils/reim-db.js`、`apps/reimbursement-system/app.py`
- **Description**:
  - `reim-db.js` `normName()`：`normalize('NFKC')` 后去空白，并对不支持 normalize 的环境做 `（）→()` 手工兜底。
  - `app.py` `_norm_name()`：`unicodedata.normalize('NFKC', s)` 后去空白。
- **Acceptance**: AC-2
- **Test**: Node 断言半角购买方可匹配全角公司抬头；`python3 -m py_compile app.py`。

## [x] Task 3: 小程序导入始终归档 PDF + 重复导入补传
- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 2
- **Files**: `mini program/plm-work/pages/reimbursement/import/import.js`
- **Description**:
  - `cloudKey` 一律使用 `db.cloudPdfKey(company.company_short, company.direction, parsed.invoice_no)`（含未分类兜底）。
  - 重复发票且 `cloud_path` 为空时：上传 PDF 到推导路径并回写 `cloud_path`，提示「已存在，已补传原件」。
- **Acceptance**: AC-2, AC-3
- **Test**: 重复导入同一 PDF，记录 `cloud_path` 由空变为非空。

## [x] Task 4: 详情页云端原件多路径兜底
- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 2
- **Files**: `mini program/plm-work/pages/reimbursement/list/list.js`
- **Description**:
  - `openOriginal()` 依次尝试：记录路径 → 现有公司/方向路径 → 重算公司匹配后的路径 → 未分类兜底路径。
  - 下载成功即 `healCloudPath()` 回写；全部失败才提示无原件。
- **Acceptance**: AC-2
- **Test**: 构造 `cloud_path` 为空、`company_short` 为空的历史记录，确认能按兜底路径打开并回写。

## [x] Task 5: 桌面台账新增 4 个筛选
- **Status**: `completed`
- **Priority**: high
- **Depends On**: None
- **Files**: `apps/reimbursement-system/static/index.html`
- **Description**:
  - 筛选区新增 `f_paid`、`f_settle`、`f_payee`、`f_pay_status` 四个下拉。
  - `loadLedger()` 与 `exportOriginalsPdf()` 应用对应过滤。
  - `resetFilter()` 清空新增下拉。
- **Acceptance**: AC-4
- **Test**: 分别选择 4 个筛选值，核对列表与合计；重置后恢复全部。

## [x] Task 6: 小程序台账新增 4 个筛选
- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 2
- **Files**: `mini program/plm-work/utils/reim-db.js`、`pages/reimbursement/list/list.js`、`list.wxml`、`list.wxss`
- **Description**:
  - `queryInvoices()` 增加 `settle/payee/payStatus/paid` 过滤。
  - 页面新增 4 个 `<picker>` 与对应事件，`render()` 传入条件。
- **Acceptance**: AC-4
- **Test**: 小程序开发者工具中切换 4 个筛选，列表条数与合计同步变化。

## [x] Task 7: 台账逐条付款状态徽标
- **Status**: `completed`
- **Priority**: medium
- **Depends On**: Task 6
- **Files**: `pages/reimbursement/list/list.js`、`list.wxml`、`apps/reimbursement-system/static/index.html`
- **Description**:
  - 小程序列表行计算并展示付款状态徽标：已付款（已付清）/部分付款/未付款/仅做账。
  - 桌面台账「付款」列「已付清」文案改为「已付款」（不改底层值）。
- **Acceptance**: AC-5
- **Test**: 构造已付清、部分付款、未付款、仅做账各一条，检查徽标。

## [x] Task 8: 桌面工资汇总表「重置」按钮
- **Status**: `completed`
- **Priority**: high
- **Depends On**: None
- **Files**: `apps/wage/index.html`
- **Description**:
  - 在「查询」右侧新增「重置」按钮。
  - 新增 `resetQueryFilters()` 清空 6 个筛选字段并重新查询。
- **Acceptance**: AC-6
- **Test**: 填写各筛选条件后点重置，条件清空且结果刷新。

## [x] Task 9: 小程序工资汇总表「重置」按钮
- **Status**: `completed`
- **Priority**: high
- **Depends On**: None
- **Files**: `pages/wage/query/query.wxml`、`query.js`
- **Description**:
  - 在「查询」右侧新增「重置」按钮。
  - 新增 `resetFilters()` 清空 6 个筛选条件并 `executeQuery()`。
- **Acceptance**: AC-6
- **Test**: 设置日期/员工/工序/客户/订单号后点重置，全部恢复「不限/全部/空」。

## [x] Task 10: 验证与回归
- **Status**: `completed`
- **Priority**: medium
- **Depends On**: Task 1-9
- **Description**:
  - `node --check` 全部改动 JS；`python3 -m py_compile app.py`。
  - 运行发票解析断言脚本与公司匹配断言脚本。
  - 检查桌面两个 HTML 的新增按钮/下拉与函数绑定一致。
- **Acceptance**: AC-1~AC-6
