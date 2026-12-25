/* ===== CloudBase 统一数据存储层 cloudbase-store.js =====
 *
 * 替代 App.store 的 localStorage 实现，所有业务数据存到 CloudBase 云数据库
 * 使用方式：与 App.store 完全兼容
 *   CloudbaseStore.get(key, defaultVal)   → 获取数据
 *   CloudbaseStore.set(key, value)        → 保存数据
 *   CloudbaseStore.remove(key)            → 删除数据
 *
 * 初始化：每个页面加载时调用 CloudbaseStore.init()
 * 首次初始化时自动将 localStorage 中已有数据迁移到云端
 *
 * 数据集合：app_data_store（存储各模块 key-value 数据）
 * - _id（= store_key，以数据键名作为文档 ID，天然防重复）
 * - user_id（记录写入者，仅溯源用，不用于数据隔离）
 * - store_key text（数据键名）
 * - payload（数据内容，任意 JSON）
 * - updated_at（ISO 时间字符串）
 *
 * 注意：已去除原 Supabase REST 回退通道 —— window.supabase 兼容层
 * （js/cloudbase.js）加载即就绪，统一走 CloudBase JS SDK。
 */

// ===== 调试标记（用于确认脚本是否成功加载）=====
window._CLOUDBASE_STORE_LOADED = true;
window._SUPABASE_STORE_LOADED = true; // 兼容别名（localstorage-patch.js 检查此标志）
console.log('[CloudbaseStore] 📦 脚本文件已加载 (LS=' + window._CLOUDBASE_STORE_LOADED + ')');

// 从全局获取 supabase 兼容客户端（底层 CloudBase）
// 不缓存：每次都检查 window.supabase（Safari 模块加载时序兼容）
function getSupabase() {
  return window.supabase || null;
}

/**
 * 等待 window.supabase 兼容层就绪
 * cloudbase.js 是 ES module，可能晚于本脚本执行
 */
function waitForClient(timeout) {
  timeout = timeout || 10000;
  var start = Date.now();
  var checkCount = 0;
  return new Promise(function (resolve) {
    function check() {
      checkCount++;
      if (window.supabase && window.supabase.from) {
        console.log('[CloudbaseStore] ✅ window.supabase 兼容层已就绪 (等待', checkCount * 100, 'ms)');
        resolve(true);
        return;
      }
      if (Date.now() - start > timeout) {
        console.error('[CloudbaseStore] ❌ waitForClient 超时（', timeout, 'ms）');
        resolve(false);
      } else {
        setTimeout(check, 100);
      }
    }
    check();
  });
}

/**
 * 验证并规范化 payload 数据
 * 确保数据是数组或对象，避免 .filter 等方法报错
 * 深度提取嵌套 data 结构
 */
function normalizePayload(payload) {
  if (payload === null || payload === undefined) return null;
  if (typeof payload === 'object' && !Array.isArray(payload) && payload.data !== undefined) {
    return normalizePayload(payload.data);
  }
  return payload;
}

/**
 * 根据默认值类型规范化返回值
 */
function coerceType(value, defaultVal) {
  if (value === undefined || value === null) return defaultVal;
  if (Array.isArray(defaultVal) && !Array.isArray(value)) {
    if (typeof value === 'object' && !Array.isArray(value) && value.data !== undefined) {
      const extracted = normalizePayload(value);
      if (Array.isArray(extracted)) return extracted;
    }
    return defaultVal;
  }
  return value;
}

// 本地缓存（避免每次读写都请求云端）
const _cache = {};
const _cacheTimestamps = {};
let _initialized = false;
let _initPromise = null;
let _lastRefreshDebugTs = 0;

// 上传状态通知：转发到 window.CloudSyncStatus 指示灯
function notifyStatus(state) {
  try {
    if (window.CloudSyncStatus && typeof window.CloudSyncStatus.setState === 'function') {
      window.CloudSyncStatus.setState(state);
    }
  } catch (e) {}
}

// 需要迁移的 localStorage 键 → 云端 store_key 映射
const MIGRATION_KEYS = [
  'styles', 'orders', 'fabrics', 'accessories', 'samples',
  'feedbacks', 'productions', 'invoices', 'payments', 'collections',
  'contacts', 'customers', 'suppliers', 'favoriteContacts',
  'washes', 'shippings', 'users', 'permissions',
  'maintFabrics', 'maintAccessories',
  'express_delivery_data_v2',
  'pl_records_v1', 'pl_draft_v1',
  'sht_sample_data_v2', 'sht_size_tables_v2',
  'sizeSheets',
  'dataVersion',
];

const LOCAL_KEYS = MIGRATION_KEYS;

/* ===== 本地持久化：IndexedDB 主存（localStorage 只留小键副本）=====
 * 背景：以前每次保存都把整份数据 JSON.stringify 后全量写 localStorage，写入失败被
 * try-catch 静默吞掉 → 表现为「保存成功，刷新就回到旧版本」；本应用是手动上传模式，
 * 未点「上传云端」前刷新就等于丢数据。styleImages / sizeSheets 这类含图片的键尤其危险。
 * 现在：业务数据统一落 IndexedDB（容量按磁盘动态分配）；localStorage 只保留 ≤256KB 的小键副本，
 * 供首屏同步读取（localstorage-patch.js 的 getItem 是同步的，IDB 是异步水合）。
 * 读取语义不变：_cache 优先，其次 _idbShadow（水合值），最后 localStorage 旧副本。
 */
var SYS_IDB_NAME = 'saintysys_cache';
var SYS_IDB_STORE = 'kv';
var SYS_LOCAL_COPY_MAX = 256 * 1024; // 字符数：超过此值的键只存 IDB
var _idbPromise = null, _idbReady = false, _idbFailed = false;
var _idbShadow = {};   // key → 本机已落盘的值
var _idbDirty = {};    // key → 待写原始 JSON 字符串（null 表示删除）
var _idbFlushTimer = null;
var _persisting = false;

function _idbOpen() {
  if (_idbPromise) return _idbPromise;
  _idbPromise = new Promise(function (resolve) {
    var settled = false;
    function done(db) { if (settled) return; settled = true; resolve(db); }
    try { if (!window.indexedDB) { done(null); return; } } catch (e) { done(null); return; }
    var req;
    try { req = window.indexedDB.open(SYS_IDB_NAME, 1); } catch (e) { done(null); return; }
    req.onupgradeneeded = function () {
      try {
        var db = req.result;
        if (!db.objectStoreNames.contains(SYS_IDB_STORE)) db.createObjectStore(SYS_IDB_STORE);
      } catch (e) {}
    };
    req.onsuccess = function () { done(req.result); };
    req.onerror = function () { done(null); };
    req.onblocked = function () { done(null); };
    setTimeout(function () { done(null); }, 4000); // 隐私模式可能永不回调
  }).then(function (db) {
    if (db) _idbReady = true; else _idbFailed = true;
    return db;
  });
  return _idbPromise;
}

function _idbReadAll(db) {
  return new Promise(function (resolve) {
    var out = {};
    try {
      var tx = db.transaction(SYS_IDB_STORE, 'readonly');
      var cur = tx.objectStore(SYS_IDB_STORE).openCursor();
      cur.onsuccess = function () {
        var c = cur.result;
        if (!c) return;
        out[c.key] = c.value;
        try { c.continue(); } catch (e) {}
      };
      tx.oncomplete = function () { resolve(out); };
      tx.onerror = tx.onabort = function () { resolve(null); };
    } catch (e) { resolve(null); }
  });
}

function _idbFlushNow() {
  if (_idbFlushTimer) { clearTimeout(_idbFlushTimer); _idbFlushTimer = null; }
  var keys = Object.keys(_idbDirty);
  if (!keys.length) return Promise.resolve();
  var batch = {};
  keys.forEach(function (k) { batch[k] = _idbDirty[k]; delete _idbDirty[k]; });
  return _idbOpen().then(function (db) {
    if (!db) {
      // IDB 不可用：回退 localStorage，保证不丢数据
      keys.forEach(function (k) {
        try {
          if (batch[k] === null) localStorage.removeItem(k);
          else localStorage.setItem(k, batch[k]);
        } catch (e) {}
      });
      return;
    }
    return new Promise(function (resolve) {
      try {
        var tx = db.transaction(SYS_IDB_STORE, 'readwrite');
        var os = tx.objectStore(SYS_IDB_STORE);
        keys.forEach(function (k) { if (batch[k] === null) os.delete(k); else os.put(batch[k], k); });
        tx.oncomplete = function () { resolve(); };
        tx.onerror = tx.onabort = function () { resolve(); };
      } catch (e) { resolve(); }
    });
  });
}

function _idbQueue(key, raw) {
  _idbDirty[key] = raw;
  if (_idbFlushTimer) return;
  _idbFlushTimer = setTimeout(function () { _idbFlushTimer = null; _idbFlushNow(); }, 200);
}

/* 本地持久化：大键只进 IndexedDB，并清掉 localStorage 旧副本，把 5MB 配额让出来 */
function _persistLocal(key, value) {
  var raw;
  try { raw = JSON.stringify(value); } catch (e) { return; }
  if (typeof raw !== 'string') return;
  _idbShadow[key] = value;
  _idbQueue(key, raw);
  _persisting = true;
  try {
    var origSet = (window._origLocalStorage && window._origLocalStorage.setItem) || localStorage.setItem.bind(localStorage);
    if (raw.length <= SYS_LOCAL_COPY_MAX) origSet(key, raw);
    else {
      // 大键：清掉 localStorage 旧副本，把 5MB 配额让出来（数据已在 IndexedDB）
      try {
        var origDel = (window._origLocalStorage && window._origLocalStorage.removeItem) || localStorage.removeItem.bind(localStorage);
        origDel(key);
      } catch (e0) {}
    }
  } catch (e) {
    try { localStorage.removeItem(key); } catch (e2) {}
  } finally { _persisting = false; }
  try {
    var origSet2 = (window._origLocalStorage && window._origLocalStorage.setItem) || localStorage.setItem.bind(localStorage);
    origSet2('_lastLocalSave_' + key, String(Date.now()));
  } catch (e) {}
}

function _persistRemove(key) {
  delete _idbShadow[key];
  _idbQueue(key, null);
  try {
    var origDel = (window._origLocalStorage && window._origLocalStorage.removeItem) || localStorage.removeItem.bind(localStorage);
    origDel(key);
  } catch (e) {}
}

/* 读本地值（原始 JSON 字符串）：内存缓存 → IndexedDB 水合值 → localStorage 旧副本 */
function _readLocalRaw(key) {
  try {
    if (_cache[key] !== undefined) return JSON.stringify(_cache[key]);
    if (_idbShadow[key] !== undefined) return JSON.stringify(_idbShadow[key]);
  } catch (e) {}
  try {
    var origLS = window._origLocalStorage || window.localStorage;
    return origLS.getItem(key);
  } catch (e) { return null; }
}

/* 启动水合：IndexedDB → _idbShadow，并把 localStorage 里的历史数据搬进 IDB。
 * 刻意不写 _cache：_cache 仍由 init() 按「云端为准」的既有规则填充。 */
var _idbHydratePromise = null;
function _idbHydrate() {
  if (_idbHydratePromise) return _idbHydratePromise;
  _idbHydratePromise = (async function () {
    try {
      var db = await _idbOpen();
      if (db) {
        var all = await _idbReadAll(db);
        if (all) {
          Object.keys(all).forEach(function (k) {
            if (_idbShadow[k] !== undefined) return;
            try { _idbShadow[k] = JSON.parse(all[k]); } catch (e) {}
          });
        }
      }
      (LOCAL_KEYS || []).forEach(function (k) {
        var raw = null;
        try {
          var origLS = window._origLocalStorage || window.localStorage;
          raw = _readLocalRaw(k);
        } catch (e) {}
        if (raw === null || raw === undefined || raw === '') return;
        if (_idbShadow[k] === undefined) {
          try { _idbShadow[k] = JSON.parse(raw); _idbQueue(k, raw); } catch (e) {}
        }
        if (raw.length > SYS_LOCAL_COPY_MAX) {
          try { localStorage.removeItem(k); } catch (e) {}
        }
      });
    } catch (e) { console.warn('[CloudbaseStore] IndexedDB 水合失败:', e); }
    return true;
  })();
  return _idbHydratePromise;
}
try { window.addEventListener('pagehide', function () { try { _idbFlushNow(); } catch (e) {} }); } catch (e) {}
try {
  window.addEventListener('load', function () {
    setTimeout(function () { try { _idbHydrate(); } catch (e) {} }, 0);
  });
} catch (e) {}

async function getCurrentUser() {
  var sb = getSupabase();
  if (!sb || !sb.auth) return null;
  const { data, error } = await sb.auth.getUser();
  if (error || !data || !data.user) return null;
  return data.user;
}

/**
 * 初始化：加载所有数据到内存缓存（共享模式）
 * 不因用户验证失败中断读取 — 数据是共享的，不依赖用户身份
 */
async function init() {
  if (_initialized) return true;
  if (_initPromise) return _initPromise;

  _initPromise = (async () => {
    console.log('[CloudbaseStore] 🔄 开始初始化...');

      // 先把 IndexedDB 里的本机缓存水合进 _idbShadow（离线/慢网时页面仍能读到本机数据）
      try { await _idbHydrate(); } catch (e) {}
      // 等待 cloudbase.js 兼容层加载完成
    const sbReady = await waitForClient(10000);
    if (!sbReady) {
      console.error('[CloudbaseStore] ❌ window.supabase 兼容层未加载（请检查 js/cloudbase.js）');
      return false;
    }

    console.log('[CloudbaseStore] ✅ CloudBase 兼容层已就绪，开始加载数据...');

    try {
      // 用户验证（仅用于写入溯源，不阻塞读取）
      var user = null;
      try {
        user = await getCurrentUser();
        if (user) {
          console.log('[CloudbaseStore] ✅ 用户已登录:', user.email || user.id);
        } else {
          console.warn('[CloudbaseStore] ⚠️ 未检测到登录用户，将以匿名模式加载共享数据');
        }
      } catch (e) {
        console.warn('[CloudbaseStore] ⚠️ 用户验证异常，继续以匿名模式加载:', e && e.message ? e.message : e);
      }

      // 1) 迁移 localStorage 数据到云端（仅在有用户时）
      if (user) {
        try {
          await migrateFromLocalStorage();
        } catch (e) {
          console.warn('[CloudbaseStore] 迁移 localStorage 数据失败（可忽略）:', e && e.message ? e.message : e);
        }
      }

      // 2) 从云端加载所有数据到缓存（共享模式）
      var sbClient = getSupabase();
      var queryOk = false;
      if (sbClient && sbClient.from) {
        try {
          const { data, error } = await sbClient
            .from('app_data_store')
            .select('store_key, payload, updated_at');

          if (error) {
            console.warn('[CloudbaseStore] 初始查询失败:', error.message || error);
          } else if (data) {
            data.forEach(function (row) {
              if (_cache[row.store_key] === undefined) {
                _cache[row.store_key] = normalizePayload(row.payload);
                _cacheTimestamps[row.store_key] = row.updated_at || new Date().toISOString();
                _cloudSeen[row.store_key] = 1; // 标记：此 key 曾在云端存在
              }
            });
            queryOk = true;
          }
        } catch (e) {
          console.warn('[CloudbaseStore] 初始查询异常:', e && e.message ? e.message : e);
        }
      }

      if (!queryOk) {
        console.error('[CloudbaseStore] ❌ 初始数据加载失败');
        return false;
      }

      _initialized = true;
      _recentWrites = {};
      console.log('[CloudbaseStore] ✅ 初始化完成，已加载', Object.keys(_cache).length, '个数据集（共享模式）');
      console.log('[CloudbaseStore] 缓存中的 keys:', Object.keys(_cache).join(', '));

      // 初始化完成后立即强制刷新一次云端数据
      console.log('[CloudbaseStore] 🔄 立即执行首次云端同步...');
      setTimeout(function () {
        forceRefreshFromCloud().then(function (changed) {
          if (changed && changed.length > 0) {
            console.log('[CloudbaseStore] ✅ 首次同步获取到', changed.length, '个数据变更:', changed.join(', '));
          } else {
            console.log('[CloudbaseStore] ✅ 首次同步完成，无新变更');
          }
        }).catch(function (e) {
          console.warn('[CloudbaseStore] 首次同步出错:', e && e.message ? e.message : e);
        });
      }, 200);

      return true;
    } catch (e) {
      console.error('[CloudbaseStore] 初始化异常:', e && e.message ? e.message : e);
      return false;
    }
  })();

  return _initPromise;
}

/**
 * 将 localStorage 中存在但云端没有的数据迁移过来
 * 共享模式：不按 user_id 区分，所有数据共享一行（doc id = store_key）
 */
// 手动同步模式：只把 localStorage 数据加载到缓存，不自动上传。
// 上传由 CloudbaseStore.forceSync() 手动触发。
async function migrateFromLocalStorage() {
  const origGetItem = (window._origLocalStorage && window._origLocalStorage.getItem) || localStorage.getItem.bind(localStorage);

  let loadedCount = 0;
  for (const key of LOCAL_KEYS) {
    if (['isLoggedIn', 'username', 'userRole', 'currentUserId', 'refDPR'].includes(key)) continue;
    if (_cache[key] !== undefined) continue; // 云端已有，不覆盖

    const raw = origGetItem(key);
    if (!raw) continue;

    try {
      let payload;
      try { payload = JSON.parse(raw); } catch (e) { payload = raw; }
      payload = normalizePayload(payload);
      _cache[key] = payload;
      loadedCount++;
    } catch (e) {
      console.warn('[CloudbaseStore] 本地加载失败:', key, e);
    }
  }

  if (loadedCount > 0) {
    console.log('[CloudbaseStore] 从 localStorage 加载了', loadedCount, '个数据集（未自动上传，需手动"上传云端"）');
  }
}

/**
 * 强制重新同步 localStorage → 云端（手动上传）
 * alsoDelete=true 时，同时删除云端有但本地没有的 key（清理残留）
 */
async function forceSync(alsoDelete) {
  const user = await getCurrentUser();
  if (!user) return { success: false, message: '未登录' };

  const origLS = window._origLocalStorage || window.localStorage;
  let synced = 0;
  let skipped = 0;
  let hasAny = false;
  for (const key of LOCAL_KEYS) {
    if (['isLoggedIn', 'username', 'userRole', 'currentUserId', 'refDPR'].includes(key)) continue;
    const raw = _readLocalRaw(key);
    if (!raw) { skipped++; continue; }
    hasAny = true;
  }

  // 空库保护：本地一个业务数据都没有时禁止上传，避免清空云端
  if (!hasAny) {
    return { success: false, message: '本地无数据可上传（空库保护，避免清空云端）' };
  }

  for (const key of LOCAL_KEYS) {
    if (['isLoggedIn', 'username', 'userRole', 'currentUserId', 'refDPR'].includes(key)) continue;
    const raw = _readLocalRaw(key);
    if (!raw) { skipped++; continue; }

    let payload;
    try {
      payload = JSON.parse(raw);
    } catch (e) {
      payload = raw;
    }
    payload = normalizePayload(payload);

    const { error } = await getSupabase()
      .from('app_data_store')
      .upsert({
        user_id: user.id,
        store_key: key,
        payload: payload,
        updated_at: new Date().toISOString(),
      }, { onConflict: 'store_key' });

    if (!error) {
      _cache[key] = payload;
      synced++;
    } else {
      console.warn('[CloudbaseStore] forceSync 失败:', key, error);
    }
  }

  console.log('[CloudbaseStore] forceSync 完成: 同步', synced, '个, 跳过', skipped, '个(本地无数据)');
  return { success: true, synced: synced };
}

/**
 * 获取数据（共享模式：不按 user_id 过滤）
 */
async function get(key, defaultVal) {
  if (!_initialized) await init();

  if (_cache[key] !== undefined) {
    return JSON.parse(JSON.stringify(_cache[key]));
  }
  // IndexedDB 水合值（大键已不再写 localStorage，同步读靠这份）
  if (_idbShadow[key] !== undefined) {
    _cache[key] = _idbShadow[key];
    return JSON.parse(JSON.stringify(_idbShadow[key]));
  }

  try {
    const { data, error } = await getSupabase()
      .from('app_data_store')
      .select('payload')
      .eq('store_key', key)
      .limit(1);

    if (error) return defaultVal;
    if (data && data.length > 0) {
      const payload = normalizePayload(data[0].payload);
      _cache[key] = payload;
      return JSON.parse(JSON.stringify(payload));
    }
    return defaultVal;
  } catch (e) {
    console.warn('[CloudbaseStore] get 失败:', key, e);
    return defaultVal;
  }
}

/**
 * 保存数据（共享模式：onConflict 用 store_key → doc id = store_key）
 */
async function set(key, value) {
  if (!_initialized) await init();

  _cache[key] = JSON.parse(JSON.stringify(value));
  _recentWrites[key] = Date.now();
  _cacheTimestamps[key] = new Date().toISOString();

  // 本地持久化：大键写 IndexedDB（localStorage 只留小键副本），并记录本地保存时间戳
  _persistLocal(key, value);

  // ⚠️ 手动同步模式：不再自动上传云端。
  // 请点击"上传云端"按钮手动调用 CloudbaseStore.forceSync()。
  return true;
}

/**
 * 删除数据（手动同步模式：只删本地，不自动删云端）
 */
async function remove(key) {
  if (!_initialized) await init();

  delete _cache[key];
  delete _cacheTimestamps[key];
  _recentWrites[key] = Date.now();

  // 本地持久化删除（IndexedDB + localStorage 副本），并记录删除时间戳防云端旧数据回灌
  _persistRemove(key);
  try {
    const origSetDel = (window._origLocalStorage && window._origLocalStorage.setItem) || localStorage.setItem.bind(localStorage);
    origSetDel('_lastLocalSave_' + key, String(Date.now()));
  } catch (e) {}

  // ⚠️ 手动同步模式：不再自动删除云端。
  // forceSync(true) 时会清理云端有但本地没有的 key。
  return true;
}

/**
 * 清除所有数据（清空数据功能）
 * 共享模式：清空整个集合（所有用户的数据）
 */
async function clearAll() {
  Object.keys(_cache).forEach(k => delete _cache[k]);
  Object.keys(_cacheTimestamps).forEach(k => delete _cacheTimestamps[k]);
  // 同步清空本机持久化（IndexedDB + localStorage 副本），避免刷新后旧值"复活"
  (LOCAL_KEYS || []).forEach(function (k) { _persistRemove(k); });

  try {
    const { error } = await getSupabase()
      .from('app_data_store')
      .delete()
      .neq('store_key', '__never_exists__'); // 删除所有行

    return !error;
  } catch (e) {
    return false;
  }
}

/**
 * 重置（登出时调用）
 */
function reset() {
  Object.keys(_cache).forEach(k => delete _cache[k]);
  Object.keys(_cacheTimestamps).forEach(k => delete _cacheTimestamps[k]);
  _recentWrites = {};
  _initialized = false;
  _initPromise = null;
}

// 待写入队列：setSync 失败时重试
const _pendingWrites = [];
let _retryTimer = null;

// 同步版本：用于代码中已有同步 get/set 调用的场景
function getSync(key, defaultVal) {
  if (_cache[key] !== undefined) {
    const val = coerceType(_cache[key], defaultVal);
    return JSON.parse(JSON.stringify(val));
  }
  // IndexedDB 水合值兜底（页面首屏同步读走这里）
  if (_idbShadow[key] !== undefined) {
    _cache[key] = _idbShadow[key];
    const val2 = coerceType(_idbShadow[key], defaultVal);
    return JSON.parse(JSON.stringify(val2));
  }
  return defaultVal;
}

// 最近写入记录（避免自己写入的数据触发刷新）
var _recentWrites = {};

// 防抖：同一 key 400ms 内多次写入只上传最后一次，避免并发请求堆积
var _debounceTimers = {};
// 曾从云端拉取到过的 key 集合：用于区分"云端真删除"（可同步删除本地）
// 与"本地新写入但上传失败"（绝不能删，否则导入的数据会凭空消失）
var _cloudSeen = {};
var UPLOAD_DEBOUNCE = 400;

function setSync(key, value) {
  _cache[key] = JSON.parse(JSON.stringify(value));
  _cacheTimestamps[key] = new Date().toISOString();
  _recentWrites[key] = Date.now();
  notifyStatus('pending');

  _persistLocal(key, value);

  // 清除该 key 之前的定时器（防抖）
  if (_debounceTimers[key]) {
    clearTimeout(_debounceTimers[key]);
  }
  _debounceTimers[key] = setTimeout(function () {
    delete _debounceTimers[key];
    _asyncWrite(key, value, 0);
  }, UPLOAD_DEBOUNCE);
}

// 异步写入（支持重试）— 共享模式
async function _asyncWrite(key, value, retryCount) {
  try {
    var sb = getSupabase();
    if (!sb) {
      if (retryCount < 3) {
        setTimeout(() => _asyncWrite(key, value, retryCount + 1), 1000 * (retryCount + 1));
      } else {
        _addToPending(key, value);
        notifyStatus('error');
      }
      return;
    }
    const user = await getCurrentUser();
    const { error } = await sb
      .from('app_data_store')
      .upsert({
        user_id: user ? user.id : null,
        store_key: key,
        payload: value,
        updated_at: new Date().toISOString(),
      }, { onConflict: 'store_key' });
    if (error) {
      console.warn('[CloudbaseStore] setSync 写入失败，加入重试队列:', key, error);
      _addToPending(key, value);
      notifyStatus('error');
    } else {
      const ts = new Date().toISOString();
      _cacheTimestamps[key] = ts;
      const count = Array.isArray(value) ? value.length + ' 条' : typeof value;
      console.log('[CloudbaseStore] ✅ 已同步到云端:', key, count);
      notifyStatus('idle');
    }
  } catch (e) {
    console.warn('[CloudbaseStore] setSync 异常，加入重试队列:', key, e);
    _addToPending(key, value);
    notifyStatus('error');
  }
}

// 加入待处理队列
function _addToPending(key, value) {
  const existing = _pendingWrites.find(w => w.key === key);
  if (existing) {
    existing.value = value;
    existing.timestamp = Date.now();
  } else {
    _pendingWrites.push({ key, value, timestamp: Date.now() });
  }
  if (!_retryTimer) {
    _retryTimer = setInterval(_retryPending, 5000);
  }
}

// 重试待处理队列 — 共享模式
async function _retryPending() {
  if (_pendingWrites.length === 0) {
    clearInterval(_retryTimer);
    _retryTimer = null;
    return;
  }
  const batch = [..._pendingWrites];
  _pendingWrites.length = 0;
  for (const item of batch) {
    try {
      const { error } = await getSupabase()
        .from('app_data_store')
        .upsert({
          user_id: null,
          store_key: item.key,
          payload: item.value,
          updated_at: new Date().toISOString(),
        }, { onConflict: 'store_key' });
      if (error) {
        console.warn('[CloudbaseStore] 重试仍失败:', item.key, error);
        _pendingWrites.push(item);
      }
    } catch (e) {
      _pendingWrites.push(item);
    }
  }
}

// 立即刷新所有待处理写入（用于页面关闭前）— 共享模式
async function _flushSync() {
  if (_pendingWrites.length === 0) return;
  const batch = [..._pendingWrites];
  _pendingWrites.length = 0;
  for (const item of batch) {
    try {
      await getSupabase()
        .from('app_data_store')
        .upsert({
          user_id: null,
          store_key: item.key,
          payload: item.value,
          updated_at: new Date().toISOString(),
        }, { onConflict: 'store_key' });
    } catch (e) {
      _pendingWrites.push(item);
    }
  }
}

/**
 * 从云端刷新数据（定时调用，检测其他用户的更新）
 * 多重对比策略：时间戳字符串 + JSON 内容，确保 Safari 兼容
 * 返回已变更的 key 列表
 */
async function refreshFromCloud() {
  if (!_initialized) return [];

  var sb = getSupabase();
  if (!sb) { console.warn('[CloudbaseStore] refreshFromCloud: 兼容层未就绪'); return []; }

  try {
    const { data, error } = await sb
      .from('app_data_store')
      .select('store_key, payload, updated_at');

    if (error) { console.warn('[CloudbaseStore] refreshFromCloud 查询错误:', error); return []; }
    if (!data) return [];

    const now = Date.now();
    const SKIP_WINDOW = 10000; // 10秒内自己写入的 key 跳过
    const changedKeys = [];
    let skippedCount = 0;
    let detailLogs = [];

    if (!_lastRefreshDebugTs || now - _lastRefreshDebugTs > 60000) {
      _lastRefreshDebugTs = now;
      const sample = data.slice(0, 3);
      console.log('[CloudbaseStore] 刷新调试: 共', data.length, '条, 示例:',
        sample.map(r => r.store_key + '@' + r.updated_at).join(', '));
      const localSample = [];
      for (const r of sample) {
        localSample.push(r.store_key + ':cacheTs=' + (_cacheTimestamps[r.store_key] || '无'));
      }
      console.log('[CloudbaseStore] 刷新调试: 本地缓存时间戳:', localSample.join('; '));
    }

    for (const row of data) {
      const key = row.store_key;

      const lastWrite = _recentWrites[key] || 0;
      if (now - lastWrite < SKIP_WINDOW) {
        skippedCount++;
        continue;
      }

      // 检查持久化的本地保存时间戳（_recentWrites 刷新后丢失）
      try {
        var origLS_rc = window._origLocalStorage || localStorage;
        var localSaveTsStr_rc = origLS_rc.getItem('_lastLocalSave_' + key);
        if (localSaveTsStr_rc) {
          var localSaveTs_rc = parseInt(localSaveTsStr_rc, 10) || 0;
          var cloudUpdatedAt_rc = 0;
          try { cloudUpdatedAt_rc = new Date(row.updated_at).getTime() || 0; } catch (_) {}
          if (localSaveTs_rc && cloudUpdatedAt_rc && localSaveTs_rc > cloudUpdatedAt_rc) {
            skippedCount++;
            continue;
          }
        }
      } catch (_) {}

      let isChanged = false;
      const remoteTs = row.updated_at || '';
      const localTs = _cacheTimestamps[key] || '';

      if (_cache[key] === undefined) {
        isChanged = true;
        detailLogs.push(key + ': 新key');
      } else if (remoteTs !== localTs) {
        isChanged = true;
        detailLogs.push(key + ': 时间戳 ' + (localTs || 'null') + ' → ' + (remoteTs || 'null'));
      } else {
        const newVal = normalizePayload(row.payload);
        let oldStr = '', newStr = '';
        try {
          oldStr = JSON.stringify(_cache[key]);
          newStr = JSON.stringify(newVal);
        } catch (e) {
          isChanged = true;
          detailLogs.push(key + ': JSON异常');
        }
        if (!isChanged && oldStr !== newStr) {
          isChanged = true;
          detailLogs.push(key + ': 内容变化');
        }
      }

      if (isChanged) {
        _cache[key] = normalizePayload(row.payload);
        _cacheTimestamps[key] = remoteTs || new Date().toISOString();
        _cloudSeen[key] = 1; // 标记：此 key 曾在云端存在
        changedKeys.push(key);
      }
    }

    // 检查已删除的 key
    const remoteKeys = new Set(data.map(r => r.store_key));
    for (const localKey of Object.keys(_cache)) {
      // 只删除"曾在云端存在、现在云端没有"的 key（真删除同步）。
      // 本地新写入且从未上过云的 key（上传失败/防抖中）不能删——那是用户刚导入的数据
      if (!remoteKeys.has(localKey) && !_recentWrites[localKey] &&
          !_debounceTimers[localKey] && _cloudSeen[localKey]) {
        delete _cache[localKey];
        delete _cacheTimestamps[localKey];
        delete _cloudSeen[localKey];
        changedKeys.push(localKey);
        detailLogs.push(localKey + ': 已删除');
      }
    }

    if (changedKeys.length > 0) {
      console.log('[CloudbaseStore] 🔄 云端数据变更:', changedKeys.join(', '), '|', detailLogs.join('; '));
      window.dispatchEvent(new CustomEvent('cloud-data-updated', {
        detail: { keys: changedKeys }
      }));
    } else {
      console.log('[CloudbaseStore] 云端检查: 无变化（跳过', skippedCount, '个本地写入key，共', data.length, '个key）');
    }

    return changedKeys;
  } catch (e) {
    console.warn('[CloudbaseStore] refreshFromCloud 异常:', e && e.message ? e.message : e);
    return [];
  }
}

/**
 * 强制全量刷新 — 绕过所有对比逻辑
 * 直接用云端数据覆盖本地缓存（保留最近写入的 key）
 */
async function forceRefreshFromCloud() {
  var sb = getSupabase();
  if (!sb || !sb.from) {
    console.log('[CloudbaseStore] forceRefresh: 兼容层不可用');
    return [];
  }

  try {
    const { data, error } = await sb
      .from('app_data_store')
      .select('store_key, payload, updated_at');

    if (error) { console.warn('[CloudbaseStore] forceRefresh 查询错误:', error); return []; }
    if (!data) return [];

    const changedKeys = [];
    let updatedCount = 0;

    for (const row of data) {
      const key = row.store_key;

      // 尊重持久化的本地保存时间戳（防止云端旧数据覆盖本地新保存的数据）
      try {
        var origLS_fr = window._origLocalStorage || localStorage;
        var localSaveTsStr_fr = origLS_fr.getItem('_lastLocalSave_' + key);
        if (localSaveTsStr_fr) {
          var localSaveTs_fr = parseInt(localSaveTsStr_fr, 10) || 0;
          var cloudUpdatedAt_fr = 0;
          try { cloudUpdatedAt_fr = new Date(row.updated_at).getTime() || 0; } catch (_) {}
          if (localSaveTs_fr && cloudUpdatedAt_fr && localSaveTs_fr > cloudUpdatedAt_fr) {
            continue;
          }
        }
      } catch (_) {}

      const newVal = normalizePayload(row.payload);

      // 先判断是否需要触发更新，再更新缓存
      var needsEvent = false;
      if (_cache[key] !== undefined) {
        try {
          const oldStr = JSON.stringify(_cache[key]);
          const newStr = JSON.stringify(newVal);
          if (oldStr !== newStr) needsEvent = true;
        } catch (e) {
          needsEvent = true;
        }
      } else {
        needsEvent = true;
      }

      _cache[key] = newVal;
      _cacheTimestamps[key] = row.updated_at || new Date().toISOString();
      _cloudSeen[key] = 1; // 标记：此 key 曾在云端存在
      updatedCount++;

      if (needsEvent) {
        changedKeys.push(key);
      }
    }

    // 清理云端已删除的 key
    const remoteKeys = new Set(data.map(r => r.store_key));
    for (const localKey of Object.keys(_cache)) {
      // 同 refreshFromCloud：只删"曾在云端存在、现在没了"的 key，
      // 本地新写入未上云的 key（上传失败）绝不能删
      if (!remoteKeys.has(localKey) && !_recentWrites[localKey] &&
          !_debounceTimers[localKey] && _cloudSeen[localKey]) {
        delete _cache[localKey];
        delete _cacheTimestamps[localKey];
        delete _cloudSeen[localKey];
        changedKeys.push(localKey);
      }
    }

    console.log('[CloudbaseStore] 🔄 强制刷新完成:', updatedCount, '个key已同步,', changedKeys.length, '个key触发更新');

    if (changedKeys.length > 0) {
      window.dispatchEvent(new CustomEvent('cloud-data-updated', {
        detail: { keys: changedKeys }
      }));
    }

    return changedKeys;
  } catch (e) {
    console.warn('[CloudbaseStore] forceRefresh 异常:', e && e.message ? e.message : e);
    return [];
  }
}

/**
 * 从原始 localStorage 恢复数据（共享模式）
 */
function recoverFromLocalStorage() {
  const recoveryKeys = ['orders', 'samples', 'contacts', 'shippings',
    'express_delivery_data_v2', 'sht_sample_data_v2', 'sht_size_tables_v2',
    'sizeSheets', 'maintFabrics', 'maintAccessories', 'favoriteContacts',
    'customers', 'styles', 'feedbacks', 'productions', 'washes',
    'invoices', 'payments', 'collections', 'fabrics', 'accessories'];

  let recovered = 0;
  recoveryKeys.forEach(key => {
    if (_cache[key] !== undefined && _cache[key] !== null &&
        Array.isArray(_cache[key]) && _cache[key].length > 0) {
      return;
    }
    try {
      const origLS = window._origLocalStorage || window.localStorage;
      const raw = _readLocalRaw(key);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed) && parsed.length > 0) {
          _cache[key] = parsed;
          // 异步保存到云端（共享模式）
          getSupabase()
            .from('app_data_store')
            .upsert({
              user_id: null,
              store_key: key,
              payload: parsed,
              updated_at: new Date().toISOString(),
            }, { onConflict: 'store_key' })
            .catch(e => console.warn('[CloudbaseStore] 恢复保存失败:', key, e));
          recovered++;
        }
      }
    } catch (e) {
      // 忽略解析错误
    }
  });

  if (recovered > 0) {
    console.log('[CloudbaseStore] 🔄 已从 localStorage 恢复', recovered, '个数据集');
    setTimeout(() => {
      if (window.App && window.App._onDataChanged) {
        window.App._onDataChanged();
      }
    }, 500);
  }
}

// ===== 记录条数统计（供 cloudbase-admin.js 页首工具条显示「本地 N · 云端 M」）=====
// 只统计本应用（saintysys）的业务数据键；用户/权限/版本/草稿等配置或临时键不计入。
// 物理表 app_data_store 是所有应用共用的，历史上可能混入其它应用的键，
// 必须用白名单过滤，不能把整表行数算进来。
var COUNT_KEYS = MIGRATION_KEYS.filter(function (k) {
  return ['users', 'permissions', 'dataVersion', 'pl_draft_v1'].indexOf(k) === -1;
});

function countRecordValue(val) {
  if (val === null || val === undefined) return 0;
  if (Array.isArray(val)) return val.length;
  if (typeof val === 'object') {
    try { return Object.keys(val).length; } catch (e) { return 0; }
  }
  return 0;
}

function getRecordCounts() {
  var local = {}, cloud = {};

  // 本地：内存缓存 → IndexedDB 水合值 → localStorage 旧副本
  try {
    COUNT_KEYS.forEach(function (k) {
      var raw = _readLocalRaw(k);
      if (raw === null || raw === undefined || raw === '') { local[k] = 0; return; }
      try { local[k] = countRecordValue(JSON.parse(raw)); }
      catch (e) { local[k] = 0; }
    });
  } catch (e) {}

  // 云端：初始化后 _cache 由云端全量行填充，只取白名单键
  if (_initialized) {
    COUNT_KEYS.forEach(function (k) {
      if (_cache[k] !== undefined) cloud[k] = countRecordValue(_cache[k]);
    });
  }

  var union = {};
  Object.keys(local).forEach(function (k) { union[k] = true; });
  Object.keys(cloud).forEach(function (k) { union[k] = true; });

  var perKey = [];
  var localTotal = 0, cloudTotal = 0;
  Object.keys(union).sort().forEach(function (k) {
    var lc = local[k] || 0;
    var cc = _initialized ? (cloud[k] || 0) : null;
    localTotal += lc;
    if (cc !== null) cloudTotal += cc;
    perKey.push({ key: k, local: lc, cloud: cc });
  });

  return {
    appId: 'saintysys',
    cloudLoaded: _initialized,
    localTotal: localTotal,
    cloudTotal: _initialized ? cloudTotal : null,
    perKey: perKey
  };
}

// 暴露到全局（非模块方式，兼容所有浏览器）
// 同时保留 window.SupabaseStore 别名，兼容页面内联脚本的既有引用
var storePublicApi = {
  init,
  get,
  set,
  remove,
  clearAll,
  reset,
  forceSync,
  getSync,
  setSync,
  refreshFromCloud,
  forceRefreshFromCloud,
  getRecordCounts,
  _flushSync,
  _isInitialized: function () { return _initialized; },
  _getCache: function () { return _cache; },
  get _recentWrites() { return _recentWrites; },
  LOCAL_KEYS: LOCAL_KEYS,
  // 本机持久化（IndexedDB 主存 + 小键 localStorage 副本）
  persistLocal: _persistLocal,
  flushLocal: function () { try { return _idbFlushNow(); } catch (e) { return Promise.resolve(); } },
  isIdbReady: function () { return _idbReady && !_idbFailed; },
  isPersisting: function () { return _persisting; },
  // 本机缓存占用（工具条显示用）：IndexedDB 模式下不再受 localStorage 5MB 限制
  getLocalCacheSize: function () {
    var total = 0, per = [];
    Object.keys(_idbShadow).forEach(function (k) {
      var len = 0;
      try { len = JSON.stringify(_idbShadow[k]).length; } catch (e) { len = 0; }
      if (len > 0) { total += len; per.push([k, len]); }
    });
    if (!total) {
      try {
        var origLS = window._origLocalStorage || window.localStorage;
        for (var i = 0; i < origLS.length; i++) {
          var k2 = origLS.key(i);
          var v2 = origLS.getItem(k2) || '';
          total += (k2 ? k2.length : 0) + v2.length;
          per.push([k2, v2.length]);
        }
      } catch (e) {}
    }
    per.sort(function (a, b) { return b[1] - a[1]; });
    return { total: total, perKey: per, storage: _idbFailed ? 'localStorage' : 'indexedDB' };
  },
};
window.CloudbaseStore = storePublicApi;
window.SupabaseStore = storePublicApi; // 兼容别名

// 就绪标志：页面可以 await window.CloudbaseReady（兼容别名 SupabaseReady）
var readyPromise = init();
window.CloudbaseReady = readyPromise;
window.SupabaseReady = readyPromise; // 兼容别名

// 自动初始化完成后标记（含失败重试机制）
readyPromise.then(function (ok) {
  if (ok) {
    console.log('[CloudbaseStore] ✅ 已连接到云端存储');
    recoverFromLocalStorage();
    notifyStatus('idle');
    // 启动定时云端刷新（10 秒一次），感知其他端写入
    setInterval(refreshFromCloud, 10000);
    window.addEventListener('online', function () { refreshFromCloud(); });
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) refreshFromCloud();
    });
  } else {
    notifyStatus('offline');
    console.log('[CloudbaseStore] ⚠️ 初始连接失败，启动后台重试机制...');
    var retryCount = 0;
    var maxRetries = 12;
    var retryTimer = setInterval(function () {
      retryCount++;
      if (_initialized) {
        clearInterval(retryTimer);
        notifyStatus('idle');
        console.log('[CloudbaseStore] ✅ 重试成功（第', retryCount, '次）');
        recoverFromLocalStorage();
        forceRefreshFromCloud();
        return;
      }
      if (retryCount > maxRetries) {
        clearInterval(retryTimer);
        notifyStatus('offline');
        console.warn('[CloudbaseStore] ❌ 重试次数耗尽，停止自动重试');
        return;
      }
      console.log('[CloudbaseStore] 🔄 重试初始化（第', retryCount, '/', maxRetries, '次）...');
      _initialized = false;
      _initPromise = null;
      init().then(function (ok2) {
        if (ok2) {
          clearInterval(retryTimer);
        }
      });
    }, 5000);
  }
});

window.addEventListener('offline', function () { notifyStatus('offline'); });

/* ===== CloudSyncStatus 指示灯模块（在激活的 Tab 按钮内嵌彩色圆点）=====
 * 状态: idle(绿,已同步) / pending(黄,上传中) / error(红,上传失败) / offline(灰,未连接)
 */
(function () {
  if (window.CloudSyncStatus && window.CloudSyncStatus._initd) return;

  var STATES = {
    idle:    { color: '#10b981', text: '已同步',  title: '云端同步完成' },
    pending: { color: '#f59e0b', text: '上传中',  title: '正在上传到云端…' },
    error:   { color: '#ef4444', text: '上传失败', title: '上传失败，正在重试…' },
    offline: { color: '#9ca3af', text: '未连接',  title: '云端未连接' }
  };
  var currentState = 'idle';
  var fallbackEl = null;

  function injectCSS() {
    if (document.getElementById('__cs_style')) return;
    var css = document.createElement('style');
    css.id = '__cs_style';
    css.textContent = [
      '.__cs_dot { display:inline-block; width:8px; height:8px; border-radius:50%;',
      '  margin-left:6px; vertical-align:middle; background:#10b981;',
      '  box-shadow:0 0 4px rgba(16,185,129,.6); transition:background .3s,box-shadow .3s; pointer-events:none; }',
      '.__cs_dot.__cs_pending { background:#f59e0b; box-shadow:0 0 6px rgba(245,158,11,.7); animation:__cs_pulse 1.2s infinite; }',
      '.__cs_dot.__cs_error   { background:#ef4444; box-shadow:0 0 6px rgba(239,68,68,.7);  animation:__cs_pulse .8s infinite; }',
      '.__cs_dot.__cs_offline { background:#9ca3af; box-shadow:none; }',
      '@keyframes __cs_pulse { 0%,100%{opacity:1;} 50%{opacity:.4;} }',
      '.__cs_fallback_badge { position:fixed; right:8px; bottom:8px; z-index:99998;',
      '  display:inline-flex; align-items:center; gap:4px; padding:4px 8px; border-radius:12px;',
      '  font:11px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;',
      '  color:#fff; background:rgba(16,185,129,.92); box-shadow:0 2px 8px rgba(0,0,0,.25);',
      '  -webkit-tap-highlight-color:transparent; }',
      '.__cs_fallback_badge.__cs_pending { background:rgba(245,158,11,.95); }',
      '.__cs_fallback_badge.__cs_error   { background:rgba(239,68,68,.95); cursor:pointer; pointer-events:auto; }',
      '.__cs_fallback_badge.__cs_offline { background:rgba(156,163,175,.95); }'
    ].join('\n');
    (document.head || document.documentElement).appendChild(css);
  }

  // 合并为一次 querySelectorAll
  var TAB_SELECTOR = '.sidebar-menu-item.active, .nav-item.active, .nav-tab.active, .nav-link.active, .company-btn.bg-primary, .ant-tabs-tab-active, [role="tab"][aria-selected="true"]';

  function findActiveTabs() {
    try {
      var list = document.querySelectorAll(TAB_SELECTOR);
      var arr = [];
      for (var i = 0; i < list.length; i++) arr.push(list[i]);
      return arr;
    } catch (e) { return []; }
  }

  // rAF 节流：合并短时间内多次调用
  var _rafId = null;
  function scheduleRefresh() {
    if (_rafId !== null) return;
    _rafId = (window.requestAnimationFrame || function (cb) { return setTimeout(cb, 16); })(function () {
      _rafId = null;
      try { refreshDots(); } catch (e) {}
    });
  }

  function refreshDots() {
    var tabs = findActiveTabs();
    var tabSet = new Set(tabs);
    var stateClass = '__cs_' + currentState;
    var title = STATES[currentState].title;

    for (var i = 0; i < tabs.length; i++) {
      var tab = tabs[i];
      var dot = tab.querySelector('.__cs_dot');
      if (!dot) {
        dot = document.createElement('span');
        dot.className = '__cs_dot ' + stateClass;
        tab.appendChild(dot);
      } else {
        dot.className = '__cs_dot ' + stateClass;
      }
      dot.title = title;
    }

    var allDots = document.querySelectorAll('.__cs_dot');
    for (var k = 0; k < allDots.length; k++) {
      var parent = allDots[k].parentElement;
      if (parent && !tabSet.has(parent)) {
        parent.removeChild(allDots[k]);
      }
    }

    if (tabs.length === 0) {
      ensureFallback();
    } else if (fallbackEl) {
      fallbackEl.style.display = 'none';
    }
  }

  function ensureFallback() {
    if (fallbackEl) {
      fallbackEl.style.display = 'inline-flex';
      fallbackEl.className = '__cs_fallback_badge __cs_' + currentState;
      fallbackEl.innerHTML = '<span class="__cs_dot __cs_' + currentState + '"></span>' + STATES[currentState].text;
      fallbackEl.title = STATES[currentState].title;
      return;
    }
    if (!document || !document.body) return;
    fallbackEl = document.createElement('div');
    fallbackEl.className = '__cs_fallback_badge __cs_' + currentState;
    fallbackEl.innerHTML = '<span class="__cs_dot __cs_' + currentState + '"></span>' + STATES[currentState].text;
    fallbackEl.title = STATES[currentState].title;
    fallbackEl.addEventListener('click', function () {
      if (currentState === 'error' || currentState === 'offline') {
        try { location.reload(); } catch (e) {}
      }
    });
    document.body.appendChild(fallbackEl);
  }

  function setState(state) {
    if (!STATES[state]) state = 'idle';
    currentState = state;
    scheduleRefresh();
    try { window.dispatchEvent(new CustomEvent('cloud-sync-status', { detail: { state: state } })); } catch (e) {}
  }

  function startAutoRefresh() {
    // 每 3 秒刷新一次（不使用 MutationObserver 监听整个 body，避免大表格页面卡顿）
    setInterval(scheduleRefresh, 3000);
  }

  function boot() { try { injectCSS(); refreshDots(); startAutoRefresh(); } catch (e) {} }

  if (document && document.body) {
    boot();
  } else if (document) {
    document.addEventListener('DOMContentLoaded', boot);
    window.addEventListener('load', boot);
  }

  window.CloudSyncStatus = {
    _initd: true,
    setState: setState,
    getState: function () { return currentState; },
    refresh: refreshDots
  };
})();
