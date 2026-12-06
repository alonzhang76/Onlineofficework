# Container Loading 集成计划

## Context

将上传的 `container loading.html` 集成到 wicketorders：桌面端作为独立标签页并保留 Three.js 装箱、自动排列、拖拽/旋转、测量、剩余空间、档案管理和 PDF 导出的全部功能；装柜档案进入 wicketorders 现有 CloudBase 同步与备份体系；plm-work 微信小程序仅提供档案查询、PDF 生成和微信好友文件分享。

## 实施方案

### 1. 桌面端独立标签页

- 在 `apps/wicketorders/index.html` 的现有 `.nav-tabs` 中新增“装柜模拟”入口，并增加 `containerLoadingTab` 与同源懒加载 iframe；参照备忘录、外贸速查的现有模式。
- 在 `apps/wicketorders/app.js` 的 `switchTab()` 中增加 `containerLoading` 懒加载分支，首次进入标签页才设置 iframe `src`。
- 新增 `apps/wicketorders/container-loading.html`，以原 HTML 为基础保留全部布局、交互和 PDF 功能。独立页面可隔离原应用的全局 CSS、Three.js/jsPDF 和 JS 状态，避免污染 wicketorders 主页面。
- 子页面补齐 `portal-auth-guard.js` 与共享 `auto-scale.js`；复用现有 `jspdf.umd.min.js`，在 `apps/wicketorders/lib/` 增加固定兼容版本的本地 `three.min.js`，避免运行时依赖外部 CDN。

### 2. 档案、云同步与备份

- 沿用本地键 `container_loading_records_v1`，云端键为 `wicketorders__container_loading_records_v1`。
- 在 `apps/cloudbase-sync.js` 的 wicketorders `APP_KEYS` 中注册该键；iframe 内通过同源 `window.parent.localStorage` 读写档案，使写入进入父页面已有的 Storage 拦截、本地版本和统一上传流程，不在子页重复启动一套云同步。
- 保存/更新/删除后调用父页面 `CloudbaseSync.uploadKey(STORE_KEY)`，同时保留“数据管理→上传本地到云端”的统一上传能力；监听父页面 `cloud-data-updated`，云端下载后刷新档案列表。
- 在 `saveCurrentRecord()` 保留原有 `container/preset/types/instances/stats` 字段，并增加 `schemaVersion`、`updatedAt` 和压缩后的 `preview3d` JPEG Data URL。旧档案无需迁移，仍可载入、编辑和导出 PDF。
- 删除采用墓碑记录处理空数组上传保护，桌面列表和小程序查询统一过滤 `_deleted` 项，防止删除最后一条档案后其他端旧数据复活。
- 在 `apps/wicketorders/index.html` 的 `backupData()`、`restoreData()` 清单中加入装柜档案，并更新相关脚本/iframe 缓存版本号。

### 3. 小程序只读查询

- 在 `mini program/plm-work/utils/cloudbase.js` 的 `trade` 白名单加入同一裸键；现有 `cloudPrefix.trade` 会自动映射到相同云端键。
- 在 `mini program/plm-work/utils/trade-db.js` 的 `KEYS`、内存数据和 `loadAll()/syncFromCloud()` 数据映射中接入档案，新增只读列表/查询方法，按客户、订单号搜索并按保存时间倒序，过滤墓碑。
- 新增 `pages/trade/container-loading/` 原生页面四文件，在 `app.json` 注册，并在外贸模块 `pages/trade/hub/hub.js` 增加入口。页面遵循现有 `tradeUnlocked` 校验，进入时拉取云端数据。
- 小程序仅展示档案列表、装载概况、货物清单和详情，不提供新增、编辑、删除或 3D 操作。

### 4. 小程序 PDF 与好友分享

- 在 `mini program/plm-work/utils/doc-renderers.js` 新增横向 A4 装柜报告渲染器，复用 `canvas-renderer.js` 的 2 倍分辨率画布，输出客户/订单/日期、箱型与装载统计、3D 预览、货物清单、装柜说明及俯视/侧视尺寸图。
- 3D 图使用桌面保存的 `preview3d`；旧档案没有截图时仍生成完整平面图、清单和文字报告。俯视图和侧视图直接根据档案中的 `container/types/instances` 重画，无需另外上传图片。
- 页面复用 `utils/pdf-share.js`：第一次点击 `buildFile()` 生成 PDF，第二次点击由 tap 同步调用 `sharePrepared()`，通过 `wx.shareFileMessage` 分享给微信好友，沿用现有失败提示与相册兜底。

## 验证

1. 对修改和新增的 JS 执行 `node --check`，校验 `app.json` 与页面 JSON，并检查 HTML 内联脚本语法。
2. 桌面端验证标签懒加载、箱型/货物配置、自动堆放、拖拽旋转、测量、剩余空间、保存/覆盖/载入/删除及原 PDF 导出；确认 Three.js 本地资源可用。
3. 验证保存后云端出现 `wicketorders__container_loading_records_v1`，云端下载与另一浏览器可刷新档案；重点验证最后一条删除及备份/恢复。
4. 在当前 IDE 的小程序预览与真机流程中验证查询、新旧档案 PDF、中文/尺寸/图片排版，以及“生成 PDF → 发送给微信好友”；确认页面没有任何写回或删除入口。
