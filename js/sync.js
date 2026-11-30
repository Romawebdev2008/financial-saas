/**
 * ============================================================================
 * محرك المصادقة والمزامنة اللحظية متعددة الأجهزة (Cloud Sync + Local Fallback)
 * يعمل مع Google Apps Script (Google Sheets) بدون مشاكل CORS عبر بروتوكول
 * Simple Request (text/plain;charset=utf-8) ويعمل أيضاً بوضع أوفلاين/محلي مرن.
 * ============================================================================
 */

(function () {
  "use strict";

  const STORAGE_KEYS = {
    SCRIPT_URL: "fin_sys_gas_url_v1",
    LAST_DEFAULT_URL: "fin_sys_default_gas_url_v1",
    SESSION: "fin_sys_session_v1",
    LOCAL_USERS: "fin_sys_local_users_v1",
    DEVICE_ID: "fin_sys_device_id_v1",
    WB_PREFIX: "fin_sys_wb_v1_",
    ACL_CACHE: "fin_sys_acl_v1",
    ACL_CLOUD_META: "fin_sys_acl_cloud_meta_v1"
  };

  /**
   * خوارزمية SHA-256 قياسية مدمجة بـ JavaScript نقي لتعمل بتطابق 100%
   * سواء فُتح الموقع عبر https:// أو مباشرة كملف محلي file:/// على أي جهاز.
   */
  function sha256Hex(asciiInput) {
    const utf8 = unescape(encodeURIComponent(String(asciiInput || "")));
    const K = [
      0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
      0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
      0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
      0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
      0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
      0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
      0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
      0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
    ];
    const H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    const l = utf8.length * 8;
    const words = [];
    for (let i = 0; i < utf8.length; i++) {
      words[i >> 2] |= utf8.charCodeAt(i) << (24 - (i % 4) * 8);
    }
    words[l >> 5] |= 0x80 << (24 - (l % 32));
    words[(((l + 64) >> 9) << 4) + 15] = l;

    const W = new Array(64);
    function rotr(n, x) { return (x >>> n) | (x << (32 - n)); }

    for (let i = 0; i < words.length; i += 16) {
      let a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
      for (let t = 0; t < 64; t++) {
        if (t < 16) {
          W[t] = words[i + t] | 0;
        } else {
          const s0 = rotr(7, W[t - 15]) ^ rotr(18, W[t - 15]) ^ (W[t - 15] >>> 3);
          const s1 = rotr(17, W[t - 2]) ^ rotr(19, W[t - 2]) ^ (W[t - 2] >>> 10);
          W[t] = (W[t - 16] + s0 + W[t - 7] + s1) | 0;
        }
        const S1 = rotr(6, e) ^ rotr(11, e) ^ rotr(25, e);
        const ch = (e & f) ^ (~e & g);
        const temp1 = (h + S1 + ch + K[t] + W[t]) | 0;
        const S0 = rotr(2, a) ^ rotr(13, a) ^ rotr(22, a);
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const temp2 = (S0 + maj) | 0;
        h = g; g = f; f = e; e = (d + temp1) | 0; d = c; c = b; b = a; a = (temp1 + temp2) | 0;
      }
      H[0] = (H[0] + a) | 0; H[1] = (H[1] + b) | 0; H[2] = (H[2] + c) | 0; H[3] = (H[3] + d) | 0;
      H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0; H[6] = (H[6] + g) | 0; H[7] = (H[7] + h) | 0;
    }

    return H.map(function (v) {
      return ("00000000" + (v >>> 0).toString(16)).slice(-8);
    }).join("");
  }

  function getOrCreateDeviceId() {
    let id = localStorage.getItem(STORAGE_KEYS.DEVICE_ID);
    if (!id) {
      const platform = (navigator.platform || "Web").replace(/\s+/g, "");
      const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
      id = platform + "-" + rand;
      localStorage.setItem(STORAGE_KEYS.DEVICE_ID, id);
    }
    return id;
  }

  function getDefaultScriptUrl() {
    const def = (window.APP_CONFIG && window.APP_CONFIG.DEFAULT_SCRIPT_URL) || "";
    return String(def).trim();
  }

  function hasFixedDefaultUrl() {
    return Boolean(getDefaultScriptUrl());
  }

  // إذا تم تثبيت أو تحديث الرابط الافتراضي في config.js، يتم تفعيله تلقائياً حتى على الأجهزة السابقة
  function syncDefaultUrlFromConfig() {
    const def = getDefaultScriptUrl();
    if (!def) return;
    const prevDef = localStorage.getItem(STORAGE_KEYS.LAST_DEFAULT_URL) || "";
    if (prevDef !== def) {
      localStorage.setItem(STORAGE_KEYS.LAST_DEFAULT_URL, def);
      localStorage.removeItem(STORAGE_KEYS.SCRIPT_URL);
    }
  }

  // فحص ما إذا كان الرابط يحتوي على باراميتر ?api=... لربط الأجهزة الجديدة تلقائياً بضغطة واحدة
  function checkUrlForCloudApi() {
    try {
      const params = new URLSearchParams(window.location.search);
      const apiParam = params.get("api");
      if (apiParam && /^https:\/\/script\.google\.com\/macros\/s\//i.test(apiParam.trim())) {
        const cleanApi = apiParam.trim();
        if (cleanApi !== getDefaultScriptUrl()) {
          localStorage.setItem(STORAGE_KEYS.SCRIPT_URL, cleanApi);
        }
      }
    } catch (_) {}
  }

  syncDefaultUrlFromConfig();
  checkUrlForCloudApi();

  const state = {
    session: null,       // { username, displayName, token, passwordHash }
    revision: 0,
    dirty: false,
    saveSeq: 0,
    queuedSave: null,
    isSaving: false,
    isPolling: false,
    isAclSyncing: false,
    pollTimer: null,
    saveTimer: null,
    onStatusChange: null,
    onRemoteWorkbook: null,
    onPermissionsChange: null
  };

  function getScriptUrl() {
    const saved = localStorage.getItem(STORAGE_KEYS.SCRIPT_URL);
    if (saved && saved.trim()) return saved.trim();
    return getDefaultScriptUrl();
  }

  function setScriptUrl(url) {
    const clean = String(url || "").trim();
    const def = getDefaultScriptUrl();
    if (clean && clean !== def) {
      localStorage.setItem(STORAGE_KEYS.SCRIPT_URL, clean);
    } else {
      localStorage.removeItem(STORAGE_KEYS.SCRIPT_URL);
    }
  }

  function resetToDefaultScriptUrl() {
    localStorage.removeItem(STORAGE_KEYS.SCRIPT_URL);
    return getDefaultScriptUrl();
  }

  function hasCustomUrlOverride() {
    const saved = localStorage.getItem(STORAGE_KEYS.SCRIPT_URL);
    return Boolean(saved && saved.trim() && saved.trim() !== getDefaultScriptUrl());
  }

  function hasCloudConfigured() {
    return Boolean(getScriptUrl());
  }

  async function callCloudApi(payload) {
    const url = getScriptUrl();
    if (!url) {
      throw new Error("لم يتم إعداد رابط Google Apps Script بعد.");
    }
    const resp = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "text/plain;charset=utf-8"
      },
      body: JSON.stringify(payload),
      redirect: "follow"
    });
    if (!resp.ok) {
      throw new Error("تعذر الاتصال بالخادم السحابي (HTTP " + resp.status + ")");
    }
    const text = await resp.text();
    try {
      return JSON.parse(text);
    } catch (_) {
      throw new Error("استجابة غير متوقعة من Google Apps Script. تأكد من ضبط صلاحية النشر Who has access إلى Anyone.");
    }
  }

  function saveLocalMirror(username, workbook, revision, dirty) {
    const key = STORAGE_KEYS.WB_PREFIX + String(username).toLowerCase();
    const packet = {
      workbook: workbook,
      revision: Number(revision || 0),
      dirty: Boolean(dirty),
      savedAt: new Date().toISOString(),
      deviceId: getOrCreateDeviceId()
    };
    localStorage.setItem(key, JSON.stringify(packet));
  }

  function loadLocalMirror(username) {
    const key = STORAGE_KEYS.WB_PREFIX + String(username).toLowerCase();
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch (_) {
      return null;
    }
  }

  function emitStatus(kind, text) {
    if (typeof state.onStatusChange === "function") {
      state.onStatusChange({ kind: kind, text: text, hasCloud: hasCloudConfigured() });
    }
  }

  // ==========================================================================
  // نظام صلاحيات المستخدمين ولوحة تحكم المسؤول (كل مستخدم يبدأ اسمه بـ admin)
  // ==========================================================================
  const ACL_SYS_USER = "__sys_acl_v1__";
  const ACL_SYS_PASS_HASH = sha256Hex(ACL_SYS_USER + "::FIN_SYS_ACL_V1_SECRET");

  const FULL_PERMISSIONS = {
    active: true,
    editAttendance: true,
    editEmployees: true,
    viewFinancials: true,
    editFinancials: true,
    manageSheets: true,
    importData: true,
    exportPrint: true
  };

  function isAdminUser(username) {
    const u = String(username || "").trim().toLowerCase();
    return Boolean(u && u !== ACL_SYS_USER && u.indexOf("admin") === 0);
  }

  function isCurrentUserAdmin() {
    return Boolean(state.session && isAdminUser(state.session.username));
  }

  function normalizePermissions(raw, fallback) {
    const fb = fallback || FULL_PERMISSIONS;
    const src = raw && typeof raw === "object" ? raw : {};
    const out = {
      active: src.active !== undefined ? Boolean(src.active) : Boolean(fb.active !== false),
      editAttendance: src.editAttendance !== undefined ? Boolean(src.editAttendance) : Boolean(fb.editAttendance !== false),
      editEmployees: src.editEmployees !== undefined ? Boolean(src.editEmployees) : Boolean(fb.editEmployees !== false),
      viewFinancials: src.viewFinancials !== undefined ? Boolean(src.viewFinancials) : Boolean(fb.viewFinancials !== false),
      editFinancials: src.editFinancials !== undefined ? Boolean(src.editFinancials) : Boolean(fb.editFinancials !== false),
      manageSheets: src.manageSheets !== undefined ? Boolean(src.manageSheets) : Boolean(fb.manageSheets !== false),
      importData: src.importData !== undefined ? Boolean(src.importData) : Boolean(fb.importData !== false),
      exportPrint: src.exportPrint !== undefined ? Boolean(src.exportPrint) : Boolean(fb.exportPrint !== false)
    };
    if (!out.viewFinancials) {
      out.editFinancials = false;
    }
    return out;
  }

  function createDefaultAcl() {
    return {
      version: 1,
      updatedAt: new Date().toISOString(),
      defaultPermissions: Object.assign({}, FULL_PERMISSIONS),
      exportSettings: {
        lockExcel: true,
        lockPassword: "Admin@2026"
      },
      users: {}
    };
  }

  function sanitizeAclObject(raw) {
    const base = createDefaultAcl();
    if (!raw || typeof raw !== "object") return base;
    base.updatedAt = String(raw.updatedAt || base.updatedAt);
    base.defaultPermissions = normalizePermissions(raw.defaultPermissions, FULL_PERMISSIONS);
    if (raw.exportSettings && typeof raw.exportSettings === "object") {
      base.exportSettings = {
        lockExcel: raw.exportSettings.lockExcel !== false,
        lockPassword: String(raw.exportSettings.lockPassword !== undefined ? raw.exportSettings.lockPassword : "Admin@2026")
      };
    }
    if (raw.users && typeof raw.users === "object") {
      Object.keys(raw.users).forEach(function (k) {
        const u = String(k || "").trim().toLowerCase();
        if (!u || u === ACL_SYS_USER) return;
        const item = raw.users[k] || {};
        base.users[u] = {
          username: u,
          displayName: String(item.displayName || u),
          updatedAt: String(item.updatedAt || ""),
          permissions: isAdminUser(u)
            ? Object.assign({}, FULL_PERMISSIONS)
            : normalizePermissions(item.permissions, base.defaultPermissions)
        };
      });
    }
    return base;
  }

  function getAclConfig() {
    const raw = localStorage.getItem(STORAGE_KEYS.ACL_CACHE);
    if (!raw) return createDefaultAcl();
    try {
      return sanitizeAclObject(JSON.parse(raw));
    } catch (_) {
      return createDefaultAcl();
    }
  }

  function saveLocalAcl(aclObj) {
    const clean = sanitizeAclObject(aclObj);
    localStorage.setItem(STORAGE_KEYS.ACL_CACHE, JSON.stringify(clean));
    return clean;
  }

  function loadAclCloudMeta() {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_KEYS.ACL_CLOUD_META) || "null") || { token: "", revision: 0 };
    } catch (_) {
      return { token: "", revision: 0 };
    }
  }

  function saveAclCloudMeta(meta) {
    localStorage.setItem(STORAGE_KEYS.ACL_CLOUD_META, JSON.stringify({
      token: String(meta.token || ""),
      revision: Number(meta.revision || 0)
    }));
  }

  function emitPermissionsChange() {
    if (typeof state.onPermissionsChange === "function") {
      state.onPermissionsChange({
        permissions: getEffectivePermissions(),
        exportSettings: getExportLockSettings(),
        acl: getAclConfig()
      });
    }
  }

  async function ensureCloudAclSession() {
    if (!hasCloudConfigured()) return null;
    const meta = loadAclCloudMeta();
    if (meta.token) return meta;

    const loginRes = await callCloudApi({
      action: "login",
      username: ACL_SYS_USER,
      passwordHash: ACL_SYS_PASS_HASH,
      deviceId: getOrCreateDeviceId()
    });

    if (loginRes && loginRes.ok) {
      const nextMeta = { token: loginRes.user.token, revision: Number(loginRes.revision || 0) };
      saveAclCloudMeta(nextMeta);
      if (loginRes.workbook && typeof loginRes.workbook === "object") {
        saveLocalAcl(loginRes.workbook);
      }
      return nextMeta;
    }

    const initialAcl = getAclConfig();
    const regRes = await callCloudApi({
      action: "register",
      username: ACL_SYS_USER,
      displayName: "ACL Registry",
      passwordHash: ACL_SYS_PASS_HASH,
      deviceId: getOrCreateDeviceId(),
      initialWorkbook: initialAcl
    });

    if (regRes && regRes.ok) {
      const regMeta = { token: regRes.user.token, revision: Number(regRes.revision || 1) };
      saveAclCloudMeta(regMeta);
      return regMeta;
    }

    // في حال تم إنشاؤه للتو من جهاز آخر في نفس اللحظة، نعيد تسجيل الدخول
    const retryLogin = await callCloudApi({
      action: "login",
      username: ACL_SYS_USER,
      passwordHash: ACL_SYS_PASS_HASH,
      deviceId: getOrCreateDeviceId()
    });
    if (retryLogin && retryLogin.ok) {
      const rMeta = { token: retryLogin.user.token, revision: Number(retryLogin.revision || 0) };
      saveAclCloudMeta(rMeta);
      if (retryLogin.workbook && typeof retryLogin.workbook === "object") {
        saveLocalAcl(retryLogin.workbook);
      }
      return rMeta;
    }
    return null;
  }

  async function syncCloudAclQuietly(forceLoginFetch) {
    if (!hasCloudConfigured() || state.isAclSyncing) return getAclConfig();
    state.isAclSyncing = true;
    const beforeJson = localStorage.getItem(STORAGE_KEYS.ACL_CACHE) || "";
    try {
      let meta = loadAclCloudMeta();
      if (!meta.token || forceLoginFetch) {
        saveAclCloudMeta({ token: "", revision: 0 });
        meta = await ensureCloudAclSession();
      } else {
        const pollRes = await callCloudApi({
          action: "poll",
          username: ACL_SYS_USER,
          token: meta.token,
          clientRevision: meta.revision || 0
        });
        if (!pollRes.ok) {
          saveAclCloudMeta({ token: "", revision: 0 });
          meta = await ensureCloudAclSession();
        } else if (pollRes.hasUpdate && pollRes.workbook) {
          saveAclCloudMeta({ token: meta.token, revision: Number(pollRes.revision || meta.revision) });
          saveLocalAcl(pollRes.workbook);
        }
      }
      const afterJson = localStorage.getItem(STORAGE_KEYS.ACL_CACHE) || "";
      if (beforeJson !== afterJson) {
        emitPermissionsChange();
      }
    } catch (_) {
      // تجاهل الأخطاء المؤقتة للشبكة والاعتماد على النسخة المحفوظة محلياً
    } finally {
      state.isAclSyncing = false;
    }
    return getAclConfig();
  }

  async function pushAclToCloud(aclObj) {
    const clean = saveLocalAcl(aclObj);
    if (!hasCloudConfigured()) return clean;
    let meta = await ensureCloudAclSession();
    if (!meta || !meta.token) throw new Error("تعذر الوصول لسجل الصلاحيات السحابي.");
    let saveRes = await callCloudApi({
      action: "save",
      username: ACL_SYS_USER,
      token: meta.token,
      deviceId: getOrCreateDeviceId(),
      workbook: clean,
      readableSummary: null
    });
    if (!saveRes.ok) {
      saveAclCloudMeta({ token: "", revision: 0 });
      meta = await ensureCloudAclSession();
      if (meta && meta.token) {
        saveRes = await callCloudApi({
          action: "save",
          username: ACL_SYS_USER,
          token: meta.token,
          deviceId: getOrCreateDeviceId(),
          workbook: clean,
          readableSummary: null
        });
      }
    }
    if (saveRes && saveRes.ok) {
      saveAclCloudMeta({ token: meta.token, revision: Number(saveRes.revision || (meta.revision + 1)) });
    }
    return clean;
  }

  async function recordUserInAclDirectory(usernameRaw, displayNameRaw) {
    const u = String(usernameRaw || "").trim().toLowerCase();
    if (!u || u === ACL_SYS_USER) return;
    const acl = getAclConfig();
    const existing = acl.users[u];
    const dName = String(displayNameRaw || (existing && existing.displayName) || u).trim();
    if (!existing) {
      acl.users[u] = {
        username: u,
        displayName: dName,
        updatedAt: new Date().toISOString(),
        permissions: isAdminUser(u)
          ? Object.assign({}, FULL_PERMISSIONS)
          : normalizePermissions(null, acl.defaultPermissions)
      };
      acl.updatedAt = new Date().toISOString();
      await pushAclToCloud(acl).catch(function () {});
    } else if (dName && existing.displayName !== dName) {
      existing.displayName = dName;
      saveLocalAcl(acl);
    }
  }

  function getEffectivePermissions(usernameOpt) {
    const targetUser = String(usernameOpt !== undefined ? usernameOpt : ((state.session && state.session.username) || "")).trim().toLowerCase();
    if (!targetUser || isAdminUser(targetUser)) {
      return Object.assign({}, FULL_PERMISSIONS, { isAdmin: Boolean(targetUser && isAdminUser(targetUser)) });
    }
    const acl = getAclConfig();
    const entry = acl.users && acl.users[targetUser];
    const perms = entry && entry.permissions
      ? normalizePermissions(entry.permissions, acl.defaultPermissions)
      : normalizePermissions(acl.defaultPermissions, FULL_PERMISSIONS);
    return Object.assign({}, perms, { isAdmin: false });
  }

  function getExportLockSettings() {
    const acl = getAclConfig();
    return {
      lockExcel: acl.exportSettings ? acl.exportSettings.lockExcel !== false : true,
      lockPassword: (acl.exportSettings && acl.exportSettings.lockPassword !== undefined)
        ? String(acl.exportSettings.lockPassword)
        : "Admin@2026"
    };
  }

  function getManagedUsersList() {
    const acl = getAclConfig();
    const localUsers = JSON.parse(localStorage.getItem(STORAGE_KEYS.LOCAL_USERS) || "{}");
    const map = {};

    Object.keys(localUsers).forEach(function (k) {
      const u = String(k || "").trim().toLowerCase();
      if (!u || u === ACL_SYS_USER) return;
      map[u] = {
        username: u,
        displayName: String((localUsers[k] && localUsers[k].displayName) || u),
        isAdmin: isAdminUser(u),
        permissions: getEffectivePermissions(u)
      };
    });

    Object.keys(acl.users || {}).forEach(function (k) {
      const u = String(k || "").trim().toLowerCase();
      if (!u || u === ACL_SYS_USER) return;
      const item = acl.users[k];
      map[u] = {
        username: u,
        displayName: String((item && item.displayName) || (map[u] && map[u].displayName) || u),
        isAdmin: isAdminUser(u),
        permissions: getEffectivePermissions(u)
      };
    });

    if (state.session && state.session.username && state.session.username !== ACL_SYS_USER) {
      const cu = state.session.username.toLowerCase();
      if (!map[cu]) {
        map[cu] = {
          username: cu,
          displayName: state.session.displayName || cu,
          isAdmin: isAdminUser(cu),
          permissions: getEffectivePermissions(cu)
        };
      }
    }

    return Object.keys(map).sort().map(function (u) { return map[u]; });
  }

  async function saveAdminAclSettings(settingsPayload) {
    if (!isCurrentUserAdmin()) {
      throw new Error("لوحة التحكم في الصلاحيات متاحة فقط للمستخدمين الذين يبدأ اسمهم بـ admin.");
    }
    const acl = getAclConfig();
    if (settingsPayload.defaultPermissions) {
      acl.defaultPermissions = normalizePermissions(settingsPayload.defaultPermissions, FULL_PERMISSIONS);
    }
    if (settingsPayload.exportSettings) {
      acl.exportSettings = {
        lockExcel: settingsPayload.exportSettings.lockExcel !== false,
        lockPassword: String(settingsPayload.exportSettings.lockPassword !== undefined ? settingsPayload.exportSettings.lockPassword : "Admin@2026")
      };
    }
    if (settingsPayload.users && typeof settingsPayload.users === "object") {
      Object.keys(settingsPayload.users).forEach(function (uRaw) {
        const u = String(uRaw || "").trim().toLowerCase();
        if (!u || u === ACL_SYS_USER) return;
        const incoming = settingsPayload.users[uRaw];
        const prev = acl.users[u] || { username: u, displayName: u };
        acl.users[u] = {
          username: u,
          displayName: String(incoming.displayName || prev.displayName || u),
          updatedAt: new Date().toISOString(),
          permissions: isAdminUser(u)
            ? Object.assign({}, FULL_PERMISSIONS)
            : normalizePermissions(incoming.permissions, acl.defaultPermissions)
        };
      });
    }
    acl.updatedAt = new Date().toISOString();
    const saved = await pushAclToCloud(acl);
    emitPermissionsChange();
    return saved;
  }

  async function adminUpsertUserAccount(opts) {
    if (!isCurrentUserAdmin()) {
      throw new Error("هذه العملية متاحة فقط للمسؤول (admin).");
    }
    const u = String((opts && opts.username) || "").trim().toLowerCase();
    const displayName = String((opts && opts.displayName) || u).trim();
    const password = String((opts && opts.password) || "");
    if (u.length < 3) throw new Error("اسم المستخدم يجب ألا يقل عن 3 أحرف.");
    if (u === ACL_SYS_USER) throw new Error("اسم المستخدم هذا محجوز للنظام.");

    let createdAccount = false;
    if (password !== "") {
      if (password.length < 4) throw new Error("كلمة المرور يجب ألا تقل عن 4 أحرف أو أرقام.");
      const pwdHash = sha256Hex(u + "::" + password);
      const localUsers = JSON.parse(localStorage.getItem(STORAGE_KEYS.LOCAL_USERS) || "{}");
      localUsers[u] = { username: u, displayName: displayName, passwordHash: pwdHash };
      localStorage.setItem(STORAGE_KEYS.LOCAL_USERS, JSON.stringify(localUsers));

      if (hasCloudConfigured()) {
        const regRes = await callCloudApi({
          action: "register",
          username: u,
          displayName: displayName,
          passwordHash: pwdHash,
          deviceId: getOrCreateDeviceId(),
          initialWorkbook: window.SpreadsheetEngine.createDefaultWorkbook()
        });
        if (regRes && regRes.ok) {
          createdAccount = true;
        }
      } else {
        createdAccount = true;
      }
    }

    const acl = getAclConfig();
    const basePerms = opts.permissions || (acl.users[u] && acl.users[u].permissions) || acl.defaultPermissions;
    acl.users[u] = {
      username: u,
      displayName: displayName,
      updatedAt: new Date().toISOString(),
      permissions: isAdminUser(u)
        ? Object.assign({}, FULL_PERMISSIONS)
        : normalizePermissions(basePerms, acl.defaultPermissions)
    };
    acl.updatedAt = new Date().toISOString();
    await pushAclToCloud(acl);
    emitPermissionsChange();
    return { username: u, createdAccount: createdAccount, isAdmin: isAdminUser(u) };
  }

  async function adminRemoveUserFromAcl(usernameRaw) {
    if (!isCurrentUserAdmin()) {
      throw new Error("هذه العملية متاحة فقط للمسؤول (admin).");
    }
    const u = String(usernameRaw || "").trim().toLowerCase();
    if (!u || u === ACL_SYS_USER) return;
    const acl = getAclConfig();
    delete acl.users[u];
    const localUsers = JSON.parse(localStorage.getItem(STORAGE_KEYS.LOCAL_USERS) || "{}");
    delete localUsers[u];
    localStorage.setItem(STORAGE_KEYS.LOCAL_USERS, JSON.stringify(localUsers));
    acl.updatedAt = new Date().toISOString();
    await pushAclToCloud(acl);
    emitPermissionsChange();
  }

  /**
   * إنشاء حساب مستخدم جديد (سحابياً إذا كان مربوطاً بـ Google Sheets، أو محلياً قابلاً للترقية السحابية لاحقاً)
   */
  async function registerUser(usernameRaw, displayNameRaw, passwordRaw) {
    const username = String(usernameRaw || "").trim().toLowerCase();
    const displayName = String(displayNameRaw || username).trim();
    const password = String(passwordRaw || "");

    if (username.length < 3) throw new Error("اسم المستخدم يجب ألا يقل عن 3 أحرف.");
    if (username === ACL_SYS_USER) throw new Error("اسم المستخدم غير متاح.");
    if (password.length < 4) throw new Error("كلمة المرور يجب ألا تقل عن 4 أحرف أو أرقام.");

    const passwordHash = sha256Hex(username + "::" + password);
    const initialWb = window.SpreadsheetEngine.createDefaultWorkbook();

    if (hasCloudConfigured()) {
      await syncCloudAclQuietly(true);
      if (!isAdminUser(username) && !getEffectivePermissions(username).active) {
        throw new Error("تم إيقاف صلاحية هذا المستخدم من قِبل المسؤول (admin).");
      }

      const res = await callCloudApi({
        action: "register",
        username: username,
        displayName: displayName,
        passwordHash: passwordHash,
        deviceId: getOrCreateDeviceId(),
        initialWorkbook: initialWb
      });
      if (!res.ok) throw new Error(res.error || "تعذر إنشاء الحساب السحابي.");

      const session = {
        username: username,
        displayName: res.user.displayName || displayName,
        token: res.user.token,
        passwordHash: passwordHash,
        mode: "cloud"
      };
      state.session = session;
      state.revision = Number(res.revision || 1);
      state.dirty = false;
      localStorage.setItem(STORAGE_KEYS.SESSION, JSON.stringify(session));
      saveLocalMirror(username, initialWb, state.revision, false);
      recordUserInAclDirectory(username, session.displayName).catch(function () {});
      startBackgroundSync();
      emitStatus("synced", "متصل ومتزامن سحابياً");
      return { session: session, workbook: initialWb };
    }

    // وضع محلي فوري عند عدم وضع رابط السحابة بعد
    const localUsers = JSON.parse(localStorage.getItem(STORAGE_KEYS.LOCAL_USERS) || "{}");
    if (localUsers[username]) {
      throw new Error("اسم المستخدم موجود بالفعل محلياً، سجل الدخول مباشرة.");
    }
    if (!isAdminUser(username) && !getEffectivePermissions(username).active) {
      throw new Error("تم إيقاف صلاحية هذا المستخدم من قِبل المسؤول (admin).");
    }
    localUsers[username] = { username: username, displayName: displayName, passwordHash: passwordHash };
    localStorage.setItem(STORAGE_KEYS.LOCAL_USERS, JSON.stringify(localUsers));

    const session = { username: username, displayName: displayName, token: "local", passwordHash: passwordHash, mode: "local" };
    state.session = session;
    state.revision = 1;
    state.dirty = true;
    localStorage.setItem(STORAGE_KEYS.SESSION, JSON.stringify(session));
    saveLocalMirror(username, initialWb, 1, true);
    recordUserInAclDirectory(username, displayName).catch(function () {});
    emitStatus("local", "وضع محلي (اضغط لربط Google Sheets)");
    return { session: session, workbook: initialWb };
  }

  /**
   * تسجيل الدخول ومزامنة أحدث بيانات المستخدم فوراً من السحابة
   */
  async function loginUser(usernameRaw, passwordRaw) {
    const username = String(usernameRaw || "").trim().toLowerCase();
    const password = String(passwordRaw || "");
    if (!username || !password) throw new Error("يرجى إدخال اسم المستخدم وكلمة المرور.");
    if (username === ACL_SYS_USER) throw new Error("اسم المستخدم غير مسموح.");

    const passwordHash = sha256Hex(username + "::" + password);

    if (hasCloudConfigured()) {
      await syncCloudAclQuietly(true);
      if (!isAdminUser(username) && !getEffectivePermissions(username).active) {
        throw new Error("عفواً، تم إيقاف صلاحية دخول هذا الحساب من قِبل المسؤول (admin).");
      }

      const res = await callCloudApi({
        action: "login",
        username: username,
        passwordHash: passwordHash,
        deviceId: getOrCreateDeviceId()
      });
      if (!res.ok) throw new Error(res.error || "فشل تسجيل الدخول.");

      const wb = res.workbook || window.SpreadsheetEngine.createDefaultWorkbook();
      const session = {
        username: username,
        displayName: res.user.displayName || username,
        token: res.user.token,
        passwordHash: passwordHash,
        mode: "cloud"
      };
      state.session = session;
      state.revision = Number(res.revision || 0);
      state.dirty = false;
      localStorage.setItem(STORAGE_KEYS.SESSION, JSON.stringify(session));
      saveLocalMirror(username, wb, state.revision, false);
      recordUserInAclDirectory(username, session.displayName).catch(function () {});
      startBackgroundSync();
      emitStatus("synced", "متزامن سحابياً عبر الأجهزة");
      return { session: session, workbook: wb };
    }

    // تسجيل الدخول في الوضع المحلي
    const localUsers = JSON.parse(localStorage.getItem(STORAGE_KEYS.LOCAL_USERS) || "{}");
    const u = localUsers[username];
    if (!u) throw new Error("الحساب غير موجود محلياً. أنشئ حساباً جديداً للدخول أولاً.");
    if (u.passwordHash !== passwordHash) throw new Error("كلمة المرور غير صحيحة.");
    if (!isAdminUser(username) && !getEffectivePermissions(username).active) {
      throw new Error("عفواً، تم إيقاف صلاحية دخول هذا الحساب من قِبل المسؤول (admin).");
    }

    const mirror = loadLocalMirror(username);
    const wb = (mirror && mirror.workbook) ? mirror.workbook : window.SpreadsheetEngine.createDefaultWorkbook();
    const session = { username: username, displayName: u.displayName || username, token: "local", passwordHash: passwordHash, mode: "local" };
    state.session = session;
    state.revision = mirror ? Number(mirror.revision || 1) : 1;
    state.dirty = true;
    localStorage.setItem(STORAGE_KEYS.SESSION, JSON.stringify(session));
    recordUserInAclDirectory(username, session.displayName).catch(function () {});
    emitStatus("local", "وضع محلي (اضغط لربط Google Sheets)");
    return { session: session, workbook: wb };
  }

  /**
   * استعادة الجلسة عند إعادة فتح الصفحة ومزامنة آخر نسخة سحابية تلقائياً
   */
  async function restoreSession() {
    const raw = localStorage.getItem(STORAGE_KEYS.SESSION);
    if (!raw) return null;
    try {
      const savedSession = JSON.parse(raw);
      if (!savedSession || !savedSession.username || savedSession.username === ACL_SYS_USER) return null;
      if (!isAdminUser(savedSession.username) && !getEffectivePermissions(savedSession.username).active) {
        localStorage.removeItem(STORAGE_KEYS.SESSION);
        return null;
      }
      state.session = savedSession;
      const mirror = loadLocalMirror(savedSession.username);
      const localWb = (mirror && mirror.workbook) ? mirror.workbook : window.SpreadsheetEngine.createDefaultWorkbook();
      state.revision = mirror ? Number(mirror.revision || 0) : 0;
      state.dirty = mirror ? Boolean(mirror.dirty) : false;

      if (hasCloudConfigured()) {
        startBackgroundSync();
        emitStatus("syncing", "جاري فحص التحديثات السحابية...");
        // فحص صامت في الخلفية فور الفتح
        setTimeout(function () {
          syncCloudAclQuietly(false)
            .then(function () {
              if (state.session) {
                recordUserInAclDirectory(state.session.username, state.session.displayName).catch(function () {});
              }
            })
            .catch(function () {});
          if (state.session && state.session.mode === "local") {
            bridgeLocalAccountToCloud(localWb).catch(function () {});
          } else {
            pollRemoteNow().catch(function () {});
          }
        }, 150);
      } else {
        recordUserInAclDirectory(savedSession.username, savedSession.displayName).catch(function () {});
        emitStatus("local", "وضع محلي (اضغط لربط Google Sheets)");
      }

      return { session: savedSession, workbook: localWb };
    } catch (_) {
      return null;
    }
  }

  /**
   * ترقية تلقائية سلسة إذا كان المستخدم يعمل محلياً ثم أضاف رابط Google Apps Script
   */
  async function bridgeLocalAccountToCloud(currentWorkbook) {
    if (!state.session || !hasCloudConfigured()) return;
    emitStatus("syncing", "جاري ربط الحساب ومزامنة البيانات مع Google Sheets...");
    try {
      // محاولة تسجيل الدخول أولاً إذا كان نفس الحساب موجوداً على السحابة من جهاز آخر
      const loginRes = await callCloudApi({
        action: "login",
        username: state.session.username,
        passwordHash: state.session.passwordHash,
        deviceId: getOrCreateDeviceId()
      });

      if (loginRes.ok) {
        state.session.token = loginRes.user.token;
        state.session.mode = "cloud";
        localStorage.setItem(STORAGE_KEYS.SESSION, JSON.stringify(state.session));

        if (loginRes.workbook && Number(loginRes.revision || 0) > 0) {
          state.revision = Number(loginRes.revision);
          state.dirty = false;
          saveLocalMirror(state.session.username, loginRes.workbook, state.revision, false);
          if (typeof state.onRemoteWorkbook === "function") {
            state.onRemoteWorkbook(loginRes.workbook, loginRes.updatedByDevice || "السحابة");
          }
        } else {
          await pushWorkbookNow(currentWorkbook);
        }
        startBackgroundSync();
        emitStatus("synced", "تم الربط والمزامنة مع Google Sheets");
        return;
      }

      // إذا لم يكن مسجلاً في السحابة بعد، ننشئه تلقائياً مع رفع المصنف الحالي
      const regRes = await callCloudApi({
        action: "register",
        username: state.session.username,
        displayName: state.session.displayName,
        passwordHash: state.session.passwordHash,
        deviceId: getOrCreateDeviceId(),
        initialWorkbook: currentWorkbook
      });
      if (!regRes.ok) throw new Error(regRes.error || "تعذر ربط الحساب بالسحابة.");

      state.session.token = regRes.user.token;
      state.session.mode = "cloud";
      state.revision = Number(regRes.revision || 1);
      state.dirty = false;
      localStorage.setItem(STORAGE_KEYS.SESSION, JSON.stringify(state.session));
      saveLocalMirror(state.session.username, currentWorkbook, state.revision, false);
      startBackgroundSync();
      emitStatus("synced", "تم رفع البيانات وتفعيل المزامنة السحابية");
    } catch (err) {
      emitStatus("error", err.message || "خطأ في الاتصال بالسحابة");
      throw err;
    }
  }

  function scheduleSave(workbook, activeSheet) {
    if (!state.session) return;
    state.dirty = true;
    state.saveSeq += 1;
    saveLocalMirror(state.session.username, workbook, state.revision, true);

    if (!hasCloudConfigured()) {
      emitStatus("local", "محفوظ محلياً (اضغط لربط السحابة)");
      return;
    }

    emitStatus("syncing", "جاري الحفظ والمزامنة...");
    if (state.saveTimer) clearTimeout(state.saveTimer);
    const delay = (window.APP_CONFIG && window.APP_CONFIG.AUTO_SAVE_DEBOUNCE_MS) || 1200;
    state.saveTimer = setTimeout(function () {
      pushWorkbookNow(workbook, activeSheet).catch(function () {});
    }, delay);
  }

  async function pushWorkbookNow(workbook, activeSheet) {
    if (!state.session) return;
    if (state.saveTimer) {
      clearTimeout(state.saveTimer);
      state.saveTimer = null;
    }

    saveLocalMirror(state.session.username, workbook, state.revision, true);

    if (!hasCloudConfigured()) {
      emitStatus("local", "محفوظ محلياً (اربط Google Sheets للمزامنة)");
      return;
    }

    if (state.session.mode === "local" || state.session.token === "local") {
      await bridgeLocalAccountToCloud(workbook);
      return;
    }

    if (state.isSaving) {
      state.queuedSave = { workbook: workbook, activeSheet: activeSheet };
      return;
    }
    state.isSaving = true;
    const seqAtStart = state.saveSeq;
    emitStatus("syncing", "جاري الرفع إلى Google Sheets...");

    try {
      const summary = activeSheet ? window.SpreadsheetEngine.buildReadableSummaryForCloud(activeSheet) : null;
      const res = await callCloudApi({
        action: "save",
        username: state.session.username,
        token: state.session.token,
        deviceId: getOrCreateDeviceId(),
        workbook: workbook,
        readableSummary: summary
      });
      if (!res.ok) throw new Error(res.error || "تعذر الحفظ السحابي");

      state.revision = Number(res.revision || (state.revision + 1));
      if (state.saveSeq === seqAtStart && !state.queuedSave) {
        state.dirty = false;
        saveLocalMirror(state.session.username, workbook, state.revision, false);
        emitStatus("synced", "تمت المزامنة سحابياً ✓");
      }
    } catch (err) {
      emitStatus("error", "حُفظ محلياً - بانتظار الشبكة للمزامنة");
      throw err;
    } finally {
      state.isSaving = false;
      if (state.queuedSave) {
        const next = state.queuedSave;
        state.queuedSave = null;
        pushWorkbookNow(next.workbook, next.activeSheet).catch(function () {});
      }
    }
  }

  async function pollRemoteNow() {
    if (!state.session || !hasCloudConfigured()) return false;
    syncCloudAclQuietly(false).catch(function () {});
    if (state.session.mode === "local" || state.isSaving || state.isPolling) return false;

    // إذا كان هناك تعديلات محلية لم تُرفع بعد، ارفعها أولاً بدلاً من الكتابة فوقها
    if (state.dirty) {
      const mirror = loadLocalMirror(state.session.username);
      if (mirror && mirror.workbook) {
        await pushWorkbookNow(mirror.workbook);
      }
      return false;
    }

    state.isPolling = true;
    try {
      const res = await callCloudApi({
        action: "poll",
        username: state.session.username,
        token: state.session.token,
        clientRevision: state.revision
      });
      if (!res.ok) {
        emitStatus("error", res.error || "تعذر التحقق من التحديثات");
        return false;
      }

      // في حال قام المستخدم بالنقر أو التعديل أثناء انتظار رد الفحص السحابي، لا نكتب فوق تعديله المحلي
      if (state.dirty || state.isSaving) {
        return false;
      }

      if (res.hasUpdate && res.workbook) {
        state.revision = Number(res.revision || state.revision);
        state.dirty = false;
        saveLocalMirror(state.session.username, res.workbook, state.revision, false);
        emitStatus("synced", "متزامن سحابياً (تحديث جديد)");
        if (typeof state.onRemoteWorkbook === "function") {
          state.onRemoteWorkbook(res.workbook, res.updatedByDevice || "جهاز آخر");
        }
        return true;
      }

      emitStatus("synced", "متزامن سحابياً ✓");
      return false;
    } catch (_) {
      emitStatus("error", "غير متصل مؤقتاً - يعمل محلياً");
      return false;
    } finally {
      state.isPolling = false;
    }
  }

  function startBackgroundSync() {
    stopBackgroundSync();
    const interval = (window.APP_CONFIG && window.APP_CONFIG.AUTO_POLL_INTERVAL_MS) || 12000;
    state.pollTimer = setInterval(function () {
      if (document.visibilityState === "visible") {
        pollRemoteNow().catch(function () {});
      }
    }, interval);
  }

  function stopBackgroundSync() {
    if (state.pollTimer) {
      clearInterval(state.pollTimer);
      state.pollTimer = null;
    }
  }

  function logout() {
    stopBackgroundSync();
    if (state.saveTimer) clearTimeout(state.saveTimer);
    state.session = null;
    state.revision = 0;
    state.dirty = false;
    localStorage.removeItem(STORAGE_KEYS.SESSION);
  }

  async function testCloudConnection(candidateUrl) {
    const clean = String(candidateUrl || "").trim();
    if (!clean) throw new Error("يرجى لصق رابط تطبيق الويب (Web App URL) أولاً.");
    const resp = await fetch(clean, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ action: "ping" }),
      redirect: "follow"
    });
    if (!resp.ok) throw new Error("فشل الاتصال بالرابط (HTTP " + resp.status + ")");
    const data = await resp.json();
    if (!data || !data.ok) throw new Error((data && data.error) || "استجابة غير صالحة");
    return data;
  }

  // مزامنة فورية عند العودة إلى نافذة المتصفح أو التبديل بين التبويبات المفتوحة على نفس الجهاز
  window.addEventListener("focus", function () {
    if (state.session && hasCloudConfigured()) {
      pollRemoteNow().catch(function () {});
    }
  });

  window.addEventListener("storage", function (ev) {
    if (ev.key === STORAGE_KEYS.ACL_CACHE) {
      emitPermissionsChange();
      return;
    }
    if (!state.session) return;
    const expectedKey = STORAGE_KEYS.WB_PREFIX + state.session.username;
    if (ev.key === expectedKey && ev.newValue) {
      try {
        const packet = JSON.parse(ev.newValue);
        if (packet && packet.workbook && packet.deviceId === getOrCreateDeviceId()) {
          if (typeof state.onRemoteWorkbook === "function") {
            state.onRemoteWorkbook(packet.workbook, "تبويب آخر");
          }
        }
      } catch (_) {}
    }
  });

  window.SyncManager = {
    getScriptUrl: getScriptUrl,
    getDefaultScriptUrl: getDefaultScriptUrl,
    hasFixedDefaultUrl: hasFixedDefaultUrl,
    hasCustomUrlOverride: hasCustomUrlOverride,
    resetToDefaultScriptUrl: resetToDefaultScriptUrl,
    setScriptUrl: setScriptUrl,
    hasCloudConfigured: hasCloudConfigured,
    getDeviceId: getOrCreateDeviceId,
    isAdminUser: isAdminUser,
    isCurrentUserAdmin: isCurrentUserAdmin,
    getAclConfig: getAclConfig,
    getEffectivePermissions: getEffectivePermissions,
    getExportLockSettings: getExportLockSettings,
    getManagedUsersList: getManagedUsersList,
    syncCloudAclQuietly: syncCloudAclQuietly,
    saveAdminAclSettings: saveAdminAclSettings,
    adminUpsertUserAccount: adminUpsertUserAccount,
    adminRemoveUserFromAcl: adminRemoveUserFromAcl,
    registerUser: registerUser,
    loginUser: loginUser,
    restoreSession: restoreSession,
    scheduleSave: scheduleSave,
    pushWorkbookNow: pushWorkbookNow,
    pollRemoteNow: pollRemoteNow,
    bridgeLocalAccountToCloud: bridgeLocalAccountToCloud,
    testCloudConnection: testCloudConnection,
    logout: logout,
    setListeners: function (handlers) {
      state.onStatusChange = handlers.onStatusChange || null;
      state.onRemoteWorkbook = handlers.onRemoteWorkbook || null;
      state.onPermissionsChange = handlers.onPermissionsChange || null;
    },
    getSession: function () {
      return state.session;
    }
  };
})();
