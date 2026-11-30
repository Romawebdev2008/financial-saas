/**
 * ============================================================================
 * المتحكم التفاعلي لواجهة الإكسيل الداخلية والمزامنة بين الأجهزة (app.js)
 * ============================================================================
 */

(function () {
  "use strict";

  const Engine = window.SpreadsheetEngine;
  const Sync = window.SyncManager;

  // حالة التطبيق التفاعلية
  const ui = {
    authMode: "login", // "login" | "register"
    workbook: null,
    calcCache: null,   // ناتج computeSheetMatrix للورقة النشطة
    activeCell: { r: 0, c: 1 },
    selection: { r1: 0, c1: 1, r2: 0, c2: 1 },
    isMouseSelecting: false,
    isFillDragging: false,
    isBrushPainting: false,
    brushDragValue: "",
    lastBrushStampAt: 0,
    lastBrushHintAt: 0,
    fillSourceVal: "",
    inlineEditing: null, // { r, c, inputEl }
    brushStamp: null,    // عند تفعيل وضع الختم المباشر بالنقرة
    lastStampCode: "ح",
    undoStack: [],
    redoStack: []
  };

  function $(id) {
    return document.getElementById(id);
  }

  function showToast(msg, kind) {
    const container = $("toastContainer");
    if (!container) return;
    const div = document.createElement("div");
    div.className = "toast-msg " + (kind || "");
    div.textContent = msg;
    container.appendChild(div);
    setTimeout(function () {
      if (div.parentNode) div.parentNode.removeChild(div);
    }, 3400);
  }

  function getActiveSheet() {
    if (!ui.workbook || !Array.isArray(ui.workbook.sheets) || ui.workbook.sheets.length === 0) {
      return null;
    }
    const found = ui.workbook.sheets.find(function (s) { return s.id === ui.workbook.activeSheetId; });
    if (found) return found;
    ui.workbook.activeSheetId = ui.workbook.sheets[0].id;
    return ui.workbook.sheets[0];
  }

  function pushUndoSnapshot() {
    const sheet = getActiveSheet();
    if (!sheet) return;
    const snap = JSON.stringify({
      sheetId: sheet.id,
      rows: sheet.rows,
      styles: sheet.styles || {}
    });
    if (ui.undoStack.length > 0 && ui.undoStack[ui.undoStack.length - 1] === snap) return;
    ui.undoStack.push(snap);
    if (ui.undoStack.length > 40) ui.undoStack.shift();
    ui.redoStack = [];
  }

  function performUndo() {
    if (ui.undoStack.length === 0) {
      showToast("لا توجد خطوات سابقة للتراجع عنها", "info");
      return;
    }
    const sheet = getActiveSheet();
    if (!sheet) return;
    ui.redoStack.push(JSON.stringify({ sheetId: sheet.id, rows: sheet.rows, styles: sheet.styles || {} }));
    const prev = JSON.parse(ui.undoStack.pop());
    const targetSheet = ui.workbook.sheets.find(function (s) { return s.id === prev.sheetId; }) || sheet;
    targetSheet.rows = prev.rows;
    targetSheet.styles = prev.styles || {};
    ui.workbook.activeSheetId = targetSheet.id;
    renderAll(true);
  }

  function performRedo() {
    if (ui.redoStack.length === 0) return;
    const sheet = getActiveSheet();
    if (!sheet) return;
    ui.undoStack.push(JSON.stringify({ sheetId: sheet.id, rows: sheet.rows, styles: sheet.styles || {} }));
    const next = JSON.parse(ui.redoStack.pop());
    const targetSheet = ui.workbook.sheets.find(function (s) { return s.id === next.sheetId; }) || sheet;
    targetSheet.rows = next.rows;
    targetSheet.styles = next.styles || {};
    ui.workbook.activeSheetId = targetSheet.id;
    renderAll(true);
  }

  // ==========================================================================
  // 1. إدارة شاشة تسجيل الدخول وإنشاء الحساب
  // ==========================================================================
  function refreshAuthCloudBanner() {
    const hasCloud = Sync.hasCloudConfigured();
    const txt = $("authCloudStatusText");
    if (txt) {
      txt.textContent = hasCloud
        ? "☁️ متصل بقاعدة البيانات السحابية تلقائياً — سجل دخولك مباشرة من أي جهاز"
        : "💻 سجل دخولك للوصول إلى مساحة العمل وإعدادات قاعدة البيانات من الداخل";
    }
  }

  function setAuthMode(mode) {
    ui.authMode = mode;
    $("tabLogin").classList.toggle("active", mode === "login");
    $("tabRegister").classList.toggle("active", mode === "register");
    $("registerNameGroup").classList.toggle("hidden", mode === "login");
    $("btnSubmitAuth").textContent = mode === "login" ? "تسجيل الدخول وفتح الشيت" : "إنشاء الحساب وبدء العمل";
    hideAuthAlert();
  }

  function showAuthAlert(msg, type) {
    const el = $("authAlert");
    el.textContent = msg;
    el.className = "auth-alert " + (type || "error");
    el.classList.remove("hidden");
  }

  function hideAuthAlert() {
    $("authAlert").classList.add("hidden");
  }

  async function handleAuthSubmit(ev) {
    ev.preventDefault();
    hideAuthAlert();
    const username = $("inpUsername").value.trim();
    const password = $("inpPassword").value;
    const displayName = $("inpDisplayName").value.trim();
    const btn = $("btnSubmitAuth");

    btn.disabled = true;
    const origText = btn.textContent;
    btn.textContent = "جاري التحقق والمزامنة...";

    try {
      let result;
      if (ui.authMode === "register") {
        result = await Sync.registerUser(username, displayName || username, password);
        showToast("مرحباً بك! تم إنشاء حسابك وتجهيز ورقة الحضور والنبطشيات والسهر.");
      } else {
        result = await Sync.loginUser(username, password);
        showToast("تم تسجيل الدخول وتحميل أحدث بياناتك بنجاح.");
      }
      enterWorkspace(result.session, result.workbook);
    } catch (err) {
      showAuthAlert(err.message || "حدث خطأ أثناء تسجيل الدخول", "error");
    } finally {
      btn.disabled = false;
      btn.textContent = origText;
    }
  }

  function canUser(permKey) {
    const perms = Sync.getEffectivePermissions();
    if (perms.isAdmin) return true;
    return Boolean(perms[permKey]);
  }

  function isColEditableForUser(col, sheet) {
    if (!col || !col.editable) return false;
    if (Sync.isCurrentUserAdmin()) return true;
    if (!sheet || sheet.type === "free") {
      return canUser("editAttendance") || canUser("editEmployees") || canUser("editFinancials");
    }
    if (col.kind === "day") return canUser("editAttendance");
    if (col.kind === "meta") return canUser("editEmployees");
    if (col.kind === "rate") return canUser("viewFinancials") && canUser("editFinancials");
    if (col.kind === "notes") return canUser("editAttendance") || canUser("editEmployees") || canUser("editFinancials");
    return false;
  }

  function notifyPermissionDenied(customMsg) {
    showToast("🔒 " + (customMsg || "ليس لديك صلاحية لتنفيذ هذا الإجراء (متاح عبر المسؤول admin)"), "info");
  }

  function enterWorkspace(session, workbook) {
    ui.workbook = workbook && Array.isArray(workbook.sheets) && workbook.sheets.length > 0
      ? workbook
      : Engine.createDefaultWorkbook();

    const isAdmin = Sync.isAdminUser(session.username);
    $("authScreen").classList.add("hidden");
    $("workspaceScreen").classList.remove("hidden");
    $("lblCurrentUser").textContent = (isAdmin ? "🛡️ " : "👤 ") + (session.displayName || session.username) + " (" + session.username + ")";
    $("lblDeviceBadge").textContent = "الجهاز: " + Sync.getDeviceId();
    $("inpWorkbookTitle").value = ui.workbook.workbookTitle || "سجل الحضور والنبطشيات والسهر الموحد";
    if ($("btnOpenAdminModal")) {
      $("btnOpenAdminModal").classList.toggle("hidden", !isAdmin);
    }

    ui.activeCell = { r: 0, c: 1 };
    ui.selection = { r1: 0, c1: 1, r2: 0, c2: 1 };
    ui.undoStack = [];
    ui.redoStack = [];

    syncBrushModeUI();
    renderStampButtons();
    updateStatusModeLabel();
    populateMonthYearSelectors();
    renderAll(false);
  }

  // ==========================================================================
  // 2. بناء وعرض شبكة الإكسيل وشريط الأوراق والمؤشرات
  // ==========================================================================
  function populateMonthYearSelectors() {
    const selMonth = $("selMonth");
    selMonth.innerHTML = "";
    window.APP_CONFIG.ARABIC_MONTHS.forEach(function (mName, i) {
      const opt = document.createElement("option");
      opt.value = String(i + 1);
      opt.textContent = (i + 1) + " - " + mName;
      selMonth.appendChild(opt);
    });
  }

  function syncBrushModeUI() {
    const btn = $("btnToggleBrushMode");
    const vp = $("gridViewport");
    const isActive = ui.brushStamp !== null;
    if (btn) {
      btn.classList.toggle("active", isActive);
      btn.textContent = isActive
        ? "🖌 ختم بالنقر: مفعل (" + (ui.brushStamp || "مسح") + ") ✓"
        : "🖌 ختم بالنقر";
    }
    if (vp) {
      vp.classList.toggle("brush-mode-active", isActive);
    }
  }

  function hasDayInCurrentSelection() {
    const sheet = getActiveSheet();
    if (!sheet || !ui.calcCache) return false;
    if (sheet.type === "free") return true;
    const norm = getNormalizedSelection();
    for (let c = norm.minC; c <= norm.maxC; c++) {
      const col = ui.calcCache.cols[c];
      if (col && !col.hidden && col.editable && col.kind === "day") {
        return true;
      }
    }
    return false;
  }

  function renderStampButtons() {
    const container = $("stampButtonsContainer");
    container.innerHTML = "";
    const allowStamps = canUser("editAttendance");
    if (!allowStamps && ui.brushStamp !== null) {
      ui.brushStamp = null;
    }
    syncBrushModeUI();
    if ($("btnToggleBrushMode")) {
      $("btnToggleBrushMode").disabled = !allowStamps;
    }
    const stamps = [
      { code: "ح", title: "حضور (ح)", bg: "#ecfdf5", color: "#047857" },
      { code: "ن", title: "نبطشية (ن)", bg: "#eff6ff", color: "#1d4ed8" },
      { code: "س", title: "سهر (س)", bg: "#fffbeb", color: "#b45309" },
      { code: "س2", title: "سهر ساعتين (س2)", bg: "#fef3c7", color: "#92400e" },
      { code: "ح+ن", title: "حضور + نبطشية (ح+ن)", bg: "#e0f2fe", color: "#1e40af" },
      { code: "ح+س", title: "حضور + سهر (ح+س)", bg: "#ccfbf1", color: "#0f766e" },
      { code: "ح+س2", title: "حضور + سهر2 (ح+س2)", bg: "#d1fae5", color: "#065f46" },
      { code: "ح+ن+س", title: "حضور + نبطشية + سهر", bg: "#ede9fe", color: "#5b21b6" },
      { code: "غ", title: "غياب (غ)", bg: "#fef2f2", color: "#dc2626" },
      { code: "إ", title: "إجازة (إ)", bg: "#f5f3ff", color: "#6d28d9" },
      { code: "م", title: "مأمورية (م)", bg: "#f0f9ff", color: "#0369a1" },
      { code: "ر", title: "راحة (ر)", bg: "#ecfeff", color: "#0e7490" },
      { code: "ع", title: "عطلة (ع)", bg: "#f1f5f9", color: "#475569" },
      { code: "", title: "مسح الخلية ⌫", bg: "#ffffff", color: "#334155" }
    ];

    stamps.forEach(function (st) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "stamp-btn" + (ui.brushStamp === st.code ? " active-stamp" : "");
      btn.style.background = st.bg;
      btn.style.color = st.color;
      btn.textContent = st.title;
      btn.disabled = !allowStamps;
      btn.addEventListener("click", function () {
        if (!canUser("editAttendance")) {
          notifyPermissionDenied("صلاحية تسجيل وتعديل الحضور غير مفعلة لحسابك");
          return;
        }
        ui.lastStampCode = st.code;
        if (ui.brushStamp !== null) {
          ui.brushStamp = st.code;
          renderStampButtons();
          updateStatusModeLabel();
        } else if (hasDayInCurrentSelection()) {
          applyValueToSelection(st.code, true);
        } else {
          ui.brushStamp = st.code;
          renderStampButtons();
          updateStatusModeLabel();
          showToast("🖌 تم تفعيل الختم بالنقر (" + (st.code || "مسح") + ") — انقر الآن على خلايا الأيام لتسجيله", "info");
        }
        $("gridViewport").focus({ preventScroll: true });
      });
      container.appendChild(btn);
    });
  }

  function renderAll(triggerSave) {
    const sheet = getActiveSheet();
    if (!sheet) return;

    commitInlineEditIfAny(false);

    sheet._hideFinancials = !canUser("viewFinancials");
    try {
      ui.calcCache = Engine.computeSheetMatrix(sheet);
    } finally {
      delete sheet._hideFinancials;
    }

    const clamped = clampCoords(ui.activeCell.r, ui.activeCell.c);
    ui.activeCell = clamped;

    syncRibbonControlsWithSheet(sheet);
    renderStampButtons();
    renderSheetTabs();
    renderGrid(sheet, ui.calcCache);
    renderKPIs(sheet, ui.calcCache);
    updateSelectionHighlights();
    updateFormulaBar();
    updateStatusStatistics();

    if (triggerSave) {
      Sync.scheduleSave(ui.workbook, sheet);
    }
  }

  function syncRibbonControlsWithSheet(sheet) {
    const isUnified = sheet.type === "unified";
    const isAdmin = Sync.isCurrentUserAdmin();
    const canManageSheets = canUser("manageSheets");
    const canEditEmp = canUser("editEmployees");
    const canViewFin = canUser("viewFinancials");
    const canEditFin = canViewFin && canUser("editFinancials");
    const canImport = canUser("importData");
    const canExport = canUser("exportPrint");
    const canAnyEdit = canUser("editAttendance") || canEditEmp || canEditFin || canManageSheets;

    if ($("btnOpenAdminModal")) {
      $("btnOpenAdminModal").classList.toggle("hidden", !isAdmin);
    }
    if ($("btnOpenCloudModal")) {
      $("btnOpenCloudModal").classList.toggle("hidden", !isAdmin && Sync.hasCloudConfigured());
    }
    $("inpWorkbookTitle").readOnly = !canManageSheets;

    $("btnUndo").disabled = !canAnyEdit;
    $("btnRedo").disabled = !canAnyEdit;

    $("selMonth").disabled = !isUnified || !canManageSheets;
    $("inpYear").disabled = !isUnified || !canManageSheets;
    $("btnToggleDays").disabled = !isUnified;
    $("btnOpenRatesModal").disabled = !isUnified || !canEditFin;
    $("btnCloneNextMonth").disabled = !isUnified || !canManageSheets;

    $("btnAddRow").disabled = !canEditEmp;
    $("btnAdd5Rows").disabled = !canEditEmp;
    $("btnDeleteRow").disabled = !canEditEmp;

    $("btnBoldCell").disabled = !canAnyEdit;
    $("inpCellBg").disabled = !canAnyEdit;
    $("btnClearFormat").disabled = !canAnyEdit;

    $("btnExportExcel").disabled = !canExport;
    $("btnExportCsv").disabled = !canExport;
    $("btnPrintSheet").disabled = !canExport;
    $("btnImportCsv").disabled = !canImport;

    $("btnAddUnifiedSheet").disabled = !canManageSheets;
    $("btnAddFreeSheet").disabled = !canManageSheets;

    const lockCfg = Sync.getExportLockSettings();
    $("btnExportExcel").textContent = lockCfg.lockExcel ? "📥 تصدير Excel (.xlsx) 🔒" : "📥 تصدير Excel (.xlsx)";

    if (isUnified) {
      $("selMonth").value = String(sheet.month || 11);
      $("inpYear").value = String(sheet.year || 2026);
      $("btnToggleDays").textContent = sheet.hideDays ? "📅 إظهار أيام الشهر" : "📅 طي أيام الشهر";
      $("btnToggleDays").classList.toggle("active", Boolean(sheet.hideDays));
    }

    $("printOrgTitle").textContent = ui.workbook.orgName || "الإدارة المالية وشؤون العاملين";
    $("printSheetTitle").textContent = (ui.workbook.workbookTitle || "") + " — " + sheet.title;
    $("printDateLabel").textContent = "تاريخ الطباعة: " + new Date().toLocaleDateString("ar-EG");
  }

  function renderKPIs(sheet, calc) {
    const strip = $("kpiStrip");
    if (!calc.kpis || sheet.type !== "unified") {
      strip.classList.add("hidden");
      return;
    }
    strip.classList.remove("hidden");
    $("kpiEmpCount").textContent = calc.kpis.employees;
    $("kpiTotAtt").textContent = Engine.formatMoney(calc.kpis.totAtt);
    $("kpiTotShift").textContent = Engine.formatMoney(calc.kpis.totShift);
    $("kpiTotOt").textContent = Engine.formatMoney(calc.kpis.totOt);
    const netEl = $("kpiNetMoney");
    if (netEl) {
      netEl.textContent = Engine.formatMoney(calc.kpis.netTotal) + " ج.م";
      if (netEl.parentElement) {
        netEl.parentElement.classList.toggle("hidden", !canUser("viewFinancials"));
      }
    }
  }

  function renderSheetTabs() {
    const list = $("sheetTabsList");
    list.innerHTML = "";
    const canManage = canUser("manageSheets");
    ui.workbook.sheets.forEach(function (sh) {
      const tab = document.createElement("div");
      tab.className = "sheet-tab" + (sh.id === ui.workbook.activeSheetId ? " active" : "");

      const titleSpan = document.createElement("span");
      titleSpan.textContent = (sh.type === "free" ? "📄 " : "📊 ") + sh.title;
      if (canManage) {
        titleSpan.title = "نقر مزدوج لإعادة تسمية الورقة";
        titleSpan.addEventListener("dblclick", function (ev) {
          ev.stopPropagation();
          if (!canUser("manageSheets")) return;
          const newName = window.prompt("أدخل الاسم الجديد للورقة:", sh.title);
          if (newName && newName.trim()) {
            sh.title = newName.trim();
            renderAll(true);
          }
        });
      }
      tab.appendChild(titleSpan);

      if (ui.workbook.sheets.length > 1 && canManage) {
        const closeBtn = document.createElement("span");
        closeBtn.className = "tab-action";
        closeBtn.textContent = "✕";
        closeBtn.title = "حذف هذه الورقة";
        closeBtn.addEventListener("click", function (ev) {
          ev.stopPropagation();
          if (!canUser("manageSheets")) return;
          if (window.confirm("هل تريد حذف الورقة (" + sh.title + ") نهائياً؟")) {
            ui.workbook.sheets = ui.workbook.sheets.filter(function (x) { return x.id !== sh.id; });
            if (ui.workbook.activeSheetId === sh.id) {
              ui.workbook.activeSheetId = ui.workbook.sheets[0].id;
            }
            ui.activeCell = { r: 0, c: 0 };
            ui.selection = { r1: 0, c1: 0, r2: 0, c2: 0 };
            renderAll(true);
          }
        });
        tab.appendChild(closeBtn);
      }

      tab.addEventListener("click", function () {
        if (ui.workbook.activeSheetId !== sh.id) {
          ui.workbook.activeSheetId = sh.id;
          ui.activeCell = { r: 0, c: sh.type === "unified" ? 1 : 0 };
          ui.selection = { r1: ui.activeCell.r, c1: ui.activeCell.c, r2: ui.activeCell.r, c2: ui.activeCell.c };
          renderAll(false);
        }
      });

      list.appendChild(tab);
    });
  }

  function renderGrid(sheet, calc) {
    const vp = $("gridViewport");
    const savedScrollTop = vp ? vp.scrollTop : 0;
    const savedScrollLeft = vp ? vp.scrollLeft : 0;

    const thead = $("excelThead");
    const tbody = $("excelTbody");
    const tfoot = $("excelTfoot");

    thead.innerHTML = "";
    tbody.innerHTML = "";
    tfoot.innerHTML = "";

    const cols = calc.cols;

    // 1) صف حروف الإكسيل (A, B, C ... AA, AB)
    const lettersTr = document.createElement("tr");
    lettersTr.className = "excel-letters-row";
    const cornerTh = document.createElement("th");
    cornerTh.className = "sticky-col-0";
    cornerTh.textContent = "#";
    lettersTr.appendChild(cornerTh);

    cols.forEach(function (col, cIdx) {
      if (col.hidden) return;
      const th = document.createElement("th");
      if (col.sticky) th.classList.add(col.sticky);
      th.textContent = Engine.colToLetter(cIdx);
      lettersTr.appendChild(th);
    });
    thead.appendChild(lettersTr);

    // 2) صف عناوين الأعمدة الفعلية
    if (sheet.type === "unified") {
      const hdrTr = document.createElement("tr");
      hdrTr.className = "sheet-columns-row";

      const idxTh = document.createElement("th");
      idxTh.className = "sticky-col-0";
      idxTh.textContent = "م";
      hdrTr.appendChild(idxTh);

      cols.forEach(function (col) {
        if (col.hidden) return;
        const th = document.createElement("th");
        if (col.sticky) th.classList.add(col.sticky);
        if (col.headerClass) th.classList.add(col.headerClass);

        if (col.kind === "day") {
          th.classList.add("day-col-header");
          if (col.isWeekend) th.classList.add("is-weekend");
          th.innerHTML = '<span class="day-num">' + col.dayNum + '</span><span class="day-name">' + col.dayName + '</span>';
        } else {
          th.textContent = col.title;
        }
        hdrTr.appendChild(th);
      });
      thead.appendChild(hdrTr);
    }

    // 3) صفوف البيانات
    const stylesMap = sheet.styles || {};
    calc.displayMatrix.forEach(function (rowCells, rIdx) {
      const tr = document.createElement("tr");

      const rowNumTd = document.createElement("td");
      rowNumTd.className = "sticky-col-0";
      rowNumTd.textContent = String(rIdx + 1);
      tr.appendChild(rowNumTd);

      cols.forEach(function (col, cIdx) {
        if (col.hidden) return;
        const cellInfo = rowCells[cIdx];
        const td = document.createElement("td");
        td.dataset.r = String(rIdx);
        td.dataset.c = String(cIdx);

        if (col.sticky) td.classList.add(col.sticky);
        if (col.cellClass) td.classList.add(col.cellClass);
        if (!isColEditableForUser(col, sheet)) td.classList.add("readonly-calc");

        if (col.kind === "day") {
          td.classList.add("day-cell");
          if (col.isWeekend) td.classList.add("is-weekend-col");
          if (cellInfo.cssClass) td.classList.add(cellInfo.cssClass);
        } else if (cellInfo.cssClass) {
          td.classList.add(cellInfo.cssClass);
        }

        if (col.key === "national_id" && cellInfo.cssClass === "nid-warning") {
          td.title = "تنبيه: الرقم القومي المصري يتكون من 14 رقماً (المدخل حالياً: " + String(cellInfo.display || "").length + ")";
        }

        // تطبيق التنسيقات المخصصة للخلية (خط عريض / لون تعبئة)
        const customStyle = stylesMap[rIdx + ":" + cIdx];
        if (customStyle) {
          if (customStyle.bold) td.style.fontWeight = "800";
          if (customStyle.bg) td.style.backgroundColor = customStyle.bg;
        }

        const val = cellInfo.display;
        if (col.kind === "calc_money" || col.kind === "calc_net") {
          td.textContent = val === 0 ? "0" : Engine.formatMoney(val);
        } else {
          td.textContent = val === undefined || val === null ? "" : String(val);
        }

        tr.appendChild(td);
      });

      tbody.appendChild(tr);
    });

    // 4) صف الإجماليات السفلي للورقة الموحدة
    if (calc.totalsRow) {
      const footTr = document.createElement("tr");
      footTr.className = "totals-footer-row";

      const fIdx = document.createElement("td");
      fIdx.className = "sticky-col-0";
      fIdx.textContent = "∑";
      footTr.appendChild(fIdx);

      cols.forEach(function (col) {
        if (col.hidden) return;
        const td = document.createElement("td");
        if (col.sticky) td.classList.add(col.sticky);
        if (col.key === "net_total") td.classList.add("col-net-total");
        const tv = calc.totalsRow[col.key];
        if (col.kind === "calc_money" || col.kind === "calc_net") {
          td.textContent = Engine.formatMoney(tv);
        } else {
          td.textContent = tv === undefined || tv === null ? "" : String(tv);
        }
        footTr.appendChild(td);
      });

      tfoot.appendChild(footTr);
    }

    if (vp) {
      vp.scrollTop = savedScrollTop;
      vp.scrollLeft = savedScrollLeft;
    }
  }

  // ==========================================================================
  // 3. التحديد، شريط الصيغة (fx)، التحرير المباشر، ومقبض التعبئة
  // ==========================================================================
  function clampCoords(r, c) {
    const sheet = getActiveSheet();
    if (!sheet || !ui.calcCache) return { r: 0, c: 0 };
    const maxR = Math.max(0, sheet.rows.length - 1);
    const maxC = Math.max(0, ui.calcCache.cols.length - 1);
    let nr = Math.max(0, Math.min(maxR, r));
    let nc = Math.max(0, Math.min(maxC, c));

    // تخطي الأعمدة المخفية عند طي الأيام
    if (ui.calcCache.cols[nc] && ui.calcCache.cols[nc].hidden) {
      const dir = c >= ui.activeCell.c ? 1 : -1;
      while (nc >= 0 && nc <= maxC && ui.calcCache.cols[nc].hidden) {
        nc += dir;
      }
      nc = Math.max(0, Math.min(maxC, nc));
    }
    return { r: nr, c: nc };
  }

  function getNormalizedSelection() {
    return {
      minR: Math.min(ui.selection.r1, ui.selection.r2),
      maxR: Math.max(ui.selection.r1, ui.selection.r2),
      minC: Math.min(ui.selection.c1, ui.selection.c2),
      maxC: Math.max(ui.selection.c1, ui.selection.c2)
    };
  }

  function updateSelectionHighlights() {
    const tbody = $("excelTbody");
    if (!tbody) return;

    const oldHandles = tbody.querySelectorAll(".fill-handle");
    oldHandles.forEach(function (h) { h.parentNode.removeChild(h); });

    const prevCells = tbody.querySelectorAll(".cell-selected, .cell-active");
    prevCells.forEach(function (el) {
      el.classList.remove("cell-selected", "cell-active");
    });

    const norm = getNormalizedSelection();
    for (let r = norm.minR; r <= norm.maxR; r++) {
      for (let c = norm.minC; c <= norm.maxC; c++) {
        const td = tbody.querySelector('td[data-r="' + r + '"][data-c="' + c + '"]');
        if (td) td.classList.add("cell-selected");
      }
    }

    const activeTd = tbody.querySelector('td[data-r="' + ui.activeCell.r + '"][data-c="' + ui.activeCell.c + '"]');
    if (activeTd) {
      activeTd.classList.add("cell-active");
      const sheet = getActiveSheet();
      const activeCol = ui.calcCache && ui.calcCache.cols[ui.activeCell.c];
      // إضافة مقبض التعبئة السريعة في زاوية التحديد السفلى اليسرى (عند السماح بالتعديل وعدم تفعيل وضع الختم بالنقر)
      const cornerTd = tbody.querySelector('td[data-r="' + norm.maxR + '"][data-c="' + norm.maxC + '"]') || activeTd;
      if (!ui.inlineEditing && ui.brushStamp === null && isColEditableForUser(activeCol, sheet)) {
        cornerTd.style.position = cornerTd.classList.contains("sticky-col-1") || cornerTd.classList.contains("sticky-col-2") ? "sticky" : "relative";
        const handle = document.createElement("div");
        handle.className = "fill-handle";
        handle.title = "اسحب لتعبئة الخلايا المجاورة تلقائياً";
        cornerTd.appendChild(handle);
      }
    }
  }

  function scrollActiveCellIntoView() {
    const tbody = $("excelTbody");
    const td = tbody && tbody.querySelector('td[data-r="' + ui.activeCell.r + '"][data-c="' + ui.activeCell.c + '"]');
    if (td && td.scrollIntoView) {
      td.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }

  function getNationalIdHint(rawVal) {
    const clean = Engine.normalizeNationalId(rawVal);
    if (!clean) return "الرقم القومي للموظف (14 رقماً)";
    if (/^\d{14}$/.test(clean)) return "الرقم القومي للموظف (14 رقماً ✓)";
    if (/^\d+$/.test(clean)) return "⚠️ الرقم القومي يتكون من 14 رقماً (المدخل: " + clean.length + " من 14)";
    return "⚠️ الرقم القومي يجب أن يتكون من 14 رقماً";
  }

  function updateFormulaBar() {
    const sheet = getActiveSheet();
    if (!sheet || !ui.calcCache) return;
    const r = ui.activeCell.r;
    const c = ui.activeCell.c;
    const col = ui.calcCache.cols[c];
    if (!col) return;

    $("lblCellAddress").textContent = Engine.colToLetter(c) + (r + 1);
    const fInput = $("inpFormulaBar");
    const hint = $("lblCellHint");
    fInput.dir = col.key === "national_id" ? "ltr" : "";

    if (!col.editable) {
      const disp = ui.calcCache.displayMatrix[r] && ui.calcCache.displayMatrix[r][c]
        ? ui.calcCache.displayMatrix[r][c].display
        : "";
      fInput.value = disp === undefined ? "" : String(disp);
      fInput.readOnly = true;
      hint.textContent = "🔒 عمود محسوب تلقائياً (" + col.title + ")";
    } else if (!isColEditableForUser(col, sheet)) {
      const rawLocked = sheet.rows[r] && sheet.rows[r][col.key] !== undefined ? sheet.rows[r][col.key] : "";
      fInput.value = String(rawLocked);
      fInput.readOnly = true;
      hint.textContent = "🔒 للعرض فقط حسب صلاحيات حسابك (" + col.title + ")";
    } else {
      const raw = sheet.rows[r] && sheet.rows[r][col.key] !== undefined ? sheet.rows[r][col.key] : "";
      fInput.value = String(raw);
      fInput.readOnly = false;
      if (col.kind === "day") {
        hint.textContent = "رموز اليوم: ح | ن | س | س3 | ح+ن | ح+س2 | غ | إ | م | ر | ع";
      } else if (col.key === "national_id") {
        hint.textContent = getNationalIdHint(raw);
      } else {
        hint.textContent = col.title + " (يدعم القيم والمعادلات مثل =SUM أو =150*2)";
      }
    }
  }

  function updateStatusStatistics() {
    if (!ui.calcCache) return;
    const norm = getNormalizedSelection();
    let nonEmpty = 0;
    let numCount = 0;
    let sum = 0;

    for (let r = norm.minR; r <= norm.maxR; r++) {
      const rowArr = ui.calcCache.displayMatrix[r];
      if (!rowArr) continue;
      for (let c = norm.minC; c <= norm.maxC; c++) {
        const col = ui.calcCache.cols[c];
        if (col && col.hidden) continue;
        const v = rowArr[c] ? rowArr[c].display : "";
        if (v !== "" && v !== null && v !== undefined) {
          nonEmpty++;
          if (!col || col.key !== "national_id") {
            const num = Number(v);
            if (!isNaN(num) && String(v).trim() !== "") {
              numCount++;
              sum += num;
            }
          }
        }
      }
    }

    $("statCount").textContent = "العدد: " + nonEmpty;
    $("statAvg").textContent = "المتوسط: " + (numCount > 0 ? Engine.formatMoney(sum / numCount) : "0");
    $("statSum").textContent = "المجموع: " + Engine.formatMoney(sum);
  }

  function startInlineEdit(r, c, initialText) {
    const sheet = getActiveSheet();
    if (!sheet || !ui.calcCache) return;
    const col = ui.calcCache.cols[c];
    if (!col || !col.editable) {
      showToast("هذه الخلية تُحسب تلقائياً من أيام الشهر والأسعار", "info");
      return;
    }
    if (!isColEditableForUser(col, sheet)) {
      notifyPermissionDenied("غير مسموح لحسابك بتعديل عمود (" + col.title + ")");
      return;
    }

    commitInlineEditIfAny(false);

    const tbody = $("excelTbody");
    const td = tbody.querySelector('td[data-r="' + r + '"][data-c="' + c + '"]');
    if (!td) return;

    const currentRaw = sheet.rows[r] && sheet.rows[r][col.key] !== undefined ? String(sheet.rows[r][col.key]) : "";
    const startVal = initialText !== undefined ? initialText : currentRaw;

    td.innerHTML = "";
    const inp = document.createElement("input");
    inp.type = "text";
    inp.className = "inline-cell-editor";
    if (col.key === "national_id") {
      inp.classList.add("ltr-cell-editor");
      inp.dir = "ltr";
      inp.inputMode = "numeric";
      inp.placeholder = "14 رقماً";
    }
    inp.value = startVal;
    td.appendChild(inp);
    inp.focus();
    if (initialText === undefined) {
      inp.select();
    } else {
      inp.setSelectionRange(inp.value.length, inp.value.length);
    }

    ui.inlineEditing = { r: r, c: c, inputEl: inp, originalVal: currentRaw };
    if (col.key === "national_id") {
      $("inpFormulaBar").value = inp.value;
      $("lblCellHint").textContent = getNationalIdHint(inp.value);
    }

    inp.addEventListener("input", function () {
      $("inpFormulaBar").value = inp.value;
      if (col.key === "national_id") {
        $("lblCellHint").textContent = getNationalIdHint(inp.value);
      }
    });

    inp.addEventListener("keydown", function (ev) {
      if (ev.key === "Enter") {
        ev.preventDefault();
        commitInlineEditIfAny(true);
        moveSelection(1, 0, false);
      } else if (ev.key === "Tab") {
        ev.preventDefault();
        commitInlineEditIfAny(true);
        moveSelection(0, ev.shiftKey ? -1 : 1, false);
      } else if (ev.key === "Escape") {
        ev.preventDefault();
        ui.inlineEditing = null;
        renderAll(false);
      }
    });
  }

  function commitInlineEditIfAny(reRender) {
    if (!ui.inlineEditing) return;
    const edit = ui.inlineEditing;
    ui.inlineEditing = null;
    const sheet = getActiveSheet();
    if (!sheet || !ui.calcCache) return;
    const col = ui.calcCache.cols[edit.c];
    if (!isColEditableForUser(col, sheet)) return;

    const newVal = edit.inputEl.value.trim();
    const oldVal = String(sheet.rows[edit.r][col.key] !== undefined ? sheet.rows[edit.r][col.key] : "");
    if (newVal !== oldVal) {
      pushUndoSnapshot();
      sheet.rows[edit.r][col.key] = normalizeTypedValue(newVal, col);
      if (reRender !== false) {
        renderAll(true);
      } else {
        Sync.scheduleSave(ui.workbook, sheet);
      }
    } else if (reRender !== false) {
      renderAll(false);
    }
  }

  function normalizeTypedValue(val, col) {
    if (val === "") return "";
    if (col.key === "national_id") {
      if (val.startsWith("=") && !/^="[^"]*"$/.test(val)) return val;
      return Engine.normalizeNationalId(val);
    }
    if (val.startsWith("=")) return val;
    if (col.kind === "rate" || col.kind === "free") {
      const num = Number(val);
      if (!isNaN(num) && val !== "") return num;
    }
    return val;
  }

  function applyValueToSelection(newVal, onlyDaysIfStamp) {
    const sheet = getActiveSheet();
    if (!sheet || !ui.calcCache) return;
    const norm = getNormalizedSelection();
    let changed = false;
    let pushedUndo = false;
    let blockedByPerm = false;

    for (let r = norm.minR; r <= norm.maxR; r++) {
      for (let c = norm.minC; c <= norm.maxC; c++) {
        const col = ui.calcCache.cols[c];
        if (!col || col.hidden || !col.editable) continue;
        if (onlyDaysIfStamp && sheet.type === "unified" && col.kind !== "day") continue;
        if (!isColEditableForUser(col, sheet)) {
          blockedByPerm = true;
          continue;
        }

        if (!pushedUndo) {
          pushUndoSnapshot();
          pushedUndo = true;
        }
        sheet.rows[r][col.key] = normalizeTypedValue(String(newVal), col);
        changed = true;
      }
    }

    if (changed) {
      renderAll(true);
    } else if (blockedByPerm) {
      notifyPermissionDenied("ليس لديك صلاحية لتعديل الخلايا المحددة");
    } else if (onlyDaysIfStamp && sheet.type === "unified") {
      showToast("حدد خلية أو مجموعة خلايا في أعمدة أيام الشهر (1-31) لتطبيق الختم السريع", "info");
    }
  }

  function moveSelection(dRow, dCol, expandShift) {
    if (expandShift) {
      const next = clampCoords(ui.selection.r2 + dRow, ui.selection.c2 + dCol);
      ui.selection.r2 = next.r;
      ui.selection.c2 = next.c;
    } else {
      const next = clampCoords(ui.activeCell.r + dRow, ui.activeCell.c + dCol);
      ui.activeCell = next;
      ui.selection = { r1: next.r, c1: next.c, r2: next.r, c2: next.c };
    }
    updateSelectionHighlights();
    updateFormulaBar();
    updateStatusStatistics();
    scrollActiveCellIntoView();
  }

  // ==========================================================================
  // 4. النسخ واللصق المتوافق مع Microsoft Excel الحقيقي (Ctrl+C / Ctrl+V)
  // ==========================================================================
  async function copySelectionToClipboard() {
    if (!ui.calcCache) return;
    const norm = getNormalizedSelection();
    const lines = [];
    for (let r = norm.minR; r <= norm.maxR; r++) {
      const rowVals = [];
      for (let c = norm.minC; c <= norm.maxC; c++) {
        if (ui.calcCache.cols[c] && ui.calcCache.cols[c].hidden) continue;
        const v = ui.calcCache.displayMatrix[r][c].display;
        rowVals.push(v === undefined || v === null ? "" : String(v));
      }
      lines.push(rowVals.join("\t"));
    }
    const tsv = lines.join("\r\n");
    try {
      await navigator.clipboard.writeText(tsv);
      showToast("تم نسخ النطاق المحدد للحافظة (متوافق مع Excel)");
    } catch (_) {}
  }

  function pasteTextAtActiveCell(tsvText) {
    if (!tsvText) return;
    const sheet = getActiveSheet();
    if (!sheet || !ui.calcCache) return;

    const rowsText = tsvText.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
    if (rowsText.length > 1 && rowsText[rowsText.length - 1] === "") rowsText.pop();

    const startR = ui.activeCell.r;
    const startC = ui.activeCell.c;
    let changed = false;
    let pushedUndo = false;

    rowsText.forEach(function (line, rOffset) {
      const targetR = startR + rOffset;
      if (targetR >= sheet.rows.length && !canUser("editEmployees")) {
        return;
      }
      while (sheet.rows.length <= targetR) {
        sheet.rows.push({});
      }
      const cells = line.split("\t");
      let colCursor = startC;
      cells.forEach(function (cellVal) {
        while (colCursor < ui.calcCache.cols.length && ui.calcCache.cols[colCursor].hidden) {
          colCursor++;
        }
        const col = ui.calcCache.cols[colCursor];
        if (col && isColEditableForUser(col, sheet)) {
          if (!pushedUndo) {
            pushUndoSnapshot();
            pushedUndo = true;
          }
          sheet.rows[targetR][col.key] = normalizeTypedValue(cellVal.trim(), col);
          changed = true;
        }
        colCursor++;
      });
    });

    if (changed) {
      renderAll(true);
      showToast("تم لصق البيانات بنجاح");
    } else {
      notifyPermissionDenied("لا تملك صلاحية اللصق في الأعمدة المحددة");
    }
  }

  // ==========================================================================
  // 5. نوافذ الإعدادات (Google Sheets Cloud Modal & Batch Rates Modal)
  // ==========================================================================
  function openCloudModal() {
    if (!Sync.getSession()) return;
    $("inpGasUrl").value = Sync.getScriptUrl();
    $("gasTestResult").classList.add("hidden");
    const fixedNotice = $("fixedUrlNotice");
    if (fixedNotice) {
      fixedNotice.classList.toggle("hidden", !Sync.hasFixedDefaultUrl());
    }
    const resetBtn = $("btnResetDefaultGas");
    if (resetBtn) {
      resetBtn.classList.toggle("hidden", !(Sync.hasFixedDefaultUrl() && Sync.hasCustomUrlOverride()));
    }
    $("cloudModal").classList.remove("hidden");
  }

  function closeCloudModal() {
    $("cloudModal").classList.add("hidden");
    refreshAuthCloudBanner();
  }

  function openRatesModal() {
    if (!canUser("viewFinancials") || !canUser("editFinancials")) {
      notifyPermissionDenied("صلاحية تعديل الأسعار وقواعد الحساب غير مفعلة لحسابك");
      return;
    }
    const sheet = getActiveSheet();
    if (!sheet || sheet.type !== "unified") return;
    const settings = sheet.settings || {};
    const firstRow = sheet.rows[0] || {};

    $("inpBatchRateAtt").value = firstRow.rate_att !== undefined ? firstRow.rate_att : 150;
    $("inpBatchRateShift").value = firstRow.rate_shift !== undefined ? firstRow.rate_shift : 250;
    $("inpBatchRateOt").value = firstRow.rate_ot !== undefined ? firstRow.rate_ot : 50;
    $("inpDefaultOtUnit").value = settings.defaultOvertimeUnit !== undefined ? settings.defaultOvertimeUnit : 1;
    $("chkShiftCountsAtt").checked = Boolean(settings.shiftCountsAsAttendance);
    $("chkMissionCountsAtt").checked = settings.missionCountsAsAttendance !== false;
    $("inpAbsPenalty").value = settings.absencePenaltyDays !== undefined ? settings.absencePenaltyDays : 0;

    $("ratesModal").classList.remove("hidden");
  }

  function applyRatesAndSettings() {
    if (!canUser("viewFinancials") || !canUser("editFinancials")) {
      notifyPermissionDenied();
      return;
    }
    const sheet = getActiveSheet();
    if (!sheet || sheet.type !== "unified") return;

    pushUndoSnapshot();
    sheet.settings = {
      defaultOvertimeUnit: Math.max(0.25, Number($("inpDefaultOtUnit").value || 1)),
      shiftCountsAsAttendance: $("chkShiftCountsAtt").checked,
      missionCountsAsAttendance: $("chkMissionCountsAtt").checked,
      absencePenaltyDays: Math.max(0, Number($("inpAbsPenalty").value || 0))
    };

    if ($("chkApplyRatesAll").checked) {
      const rAtt = $("inpBatchRateAtt").value.trim();
      const rShift = $("inpBatchRateShift").value.trim();
      const rOt = $("inpBatchRateOt").value.trim();

      sheet.rows.forEach(function (row) {
        if (rAtt !== "") row.rate_att = Number(rAtt);
        if (rShift !== "") row.rate_shift = Number(rShift);
        if (rOt !== "") row.rate_ot = Number(rOt);
      });
    }

    $("ratesModal").classList.add("hidden");
    renderAll(true);
    showToast("تم تطبيق الفئات المالية وقواعد الاحتساب على الورقة");
  }

  // ==========================================================================
  // 5-ب. لوحة تحكم المسؤول (لكل مستخدم يبدأ اسمه بـ admin) — صلاحيات اليوزرات وقفل الإكسيل
  // ==========================================================================
  const adminPanelState = {
    selectedTarget: "__default__", // "__default__" أو اسم المستخدم
    defaultPermissions: null,
    usersMap: {} // { username: { username, displayName, isAdmin, permissions } }
  };

  const ROLE_PRESETS = {
    viewer: {
      active: true, editAttendance: false, editEmployees: false,
      viewFinancials: true, editFinancials: false, manageSheets: false,
      importData: false, exportPrint: true
    },
    attendance: {
      active: true, editAttendance: true, editEmployees: false,
      viewFinancials: false, editFinancials: false, manageSheets: false,
      importData: false, exportPrint: true
    },
    hr: {
      active: true, editAttendance: true, editEmployees: true,
      viewFinancials: false, editFinancials: false, manageSheets: false,
      importData: true, exportPrint: true
    },
    full: {
      active: true, editAttendance: true, editEmployees: true,
      viewFinancials: true, editFinancials: true, manageSheets: true,
      importData: true, exportPrint: true
    },
    blocked: {
      active: false, editAttendance: false, editEmployees: false,
      viewFinancials: false, editFinancials: false, manageSheets: false,
      importData: false, exportPrint: false
    }
  };

  function loadAdminPanelDraftFromSync(preserveUnsavedEdits) {
    const acl = Sync.getAclConfig();
    const list = Sync.getManagedUsersList();
    if (!preserveUnsavedEdits || !adminPanelState.defaultPermissions) {
      adminPanelState.defaultPermissions = Object.assign({}, acl.defaultPermissions);
    }
    const prevMap = preserveUnsavedEdits ? adminPanelState.usersMap : {};
    const nextMap = {};
    list.forEach(function (item) {
      const existingDraft = prevMap[item.username];
      nextMap[item.username] = {
        username: item.username,
        displayName: item.displayName || (existingDraft && existingDraft.displayName) || item.username,
        isAdmin: Boolean(item.isAdmin),
        permissions: existingDraft && !item.isAdmin
          ? Object.assign({}, existingDraft.permissions)
          : Object.assign({}, item.permissions)
      };
    });
    adminPanelState.usersMap = nextMap;
    if (!preserveUnsavedEdits || (adminPanelState.selectedTarget !== "__default__" && !adminPanelState.usersMap[adminPanelState.selectedTarget])) {
      const firstNonAdmin = list.find(function (u) { return !u.isAdmin; });
      adminPanelState.selectedTarget = firstNonAdmin ? firstNonAdmin.username : "__default__";
    }
    if (!preserveUnsavedEdits) {
      const expCfg = Sync.getExportLockSettings();
      $("chkLockExcelExport").checked = expCfg.lockExcel !== false;
      $("inpExcelLockPassword").value = expCfg.lockPassword || "Admin@2026";
    }
  }

  function readPermCheckboxesFromUI() {
    const viewFin = $("chkPermViewFin").checked;
    return {
      active: $("chkPermActive").checked,
      editAttendance: $("chkPermEditAtt").checked,
      editEmployees: $("chkPermEditEmp").checked,
      viewFinancials: viewFin,
      editFinancials: viewFin ? $("chkPermEditFin").checked : false,
      manageSheets: $("chkPermManageSheets").checked,
      importData: $("chkPermImport").checked,
      exportPrint: $("chkPermExport").checked
    };
  }

  function syncDraftWithCurrentCheckboxes() {
    const t = adminPanelState.selectedTarget;
    if (t === "__default__") {
      adminPanelState.defaultPermissions = readPermCheckboxesFromUI();
    } else if (adminPanelState.usersMap[t] && !adminPanelState.usersMap[t].isAdmin) {
      adminPanelState.usersMap[t].permissions = readPermCheckboxesFromUI();
    }
  }

  function summarizeRoleBadge(uItem) {
    if (uItem.isAdmin) return "🛡️ مسؤول";
    const p = uItem.permissions || {};
    if (!p.active) return "🚫 موقوف";
    if (!p.editAttendance && !p.editEmployees && !p.editFinancials) return "👁️ مشاهد";
    if (p.editAttendance && !p.viewFinancials) return "📝 حضور";
    if (p.editAttendance && p.editEmployees && p.editFinancials) return "✅ كامل";
    return "⚙️ مخصص";
  }

  function renderAdminPanelUI() {
    const chipsContainer = $("adminUsersChips");
    chipsContainer.innerHTML = "";

    // شريحة الصلاحيات الافتراضية للمستخدمين الجدد
    const defChip = document.createElement("button");
    defChip.type = "button";
    defChip.className = "user-perm-chip" + (adminPanelState.selectedTarget === "__default__" ? " active" : "");
    defChip.textContent = "⚙️ افتراضي لأي يوزر جديد";
    defChip.addEventListener("click", function () {
      syncDraftWithCurrentCheckboxes();
      adminPanelState.selectedTarget = "__default__";
      renderAdminPanelUI();
    });
    chipsContainer.appendChild(defChip);

    Object.keys(adminPanelState.usersMap).sort().forEach(function (uKey) {
      const item = adminPanelState.usersMap[uKey];
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "user-perm-chip" + (adminPanelState.selectedTarget === uKey ? " active" : "") + (!item.isAdmin && item.permissions && !item.permissions.active ? " is-blocked" : "");
      const uSpan = document.createElement("span");
      uSpan.className = "chip-uname";
      uSpan.textContent = item.username;
      const rSpan = document.createElement("span");
      rSpan.className = "chip-role";
      rSpan.textContent = summarizeRoleBadge(item);
      chip.appendChild(uSpan);
      chip.appendChild(rSpan);
      chip.addEventListener("click", function () {
        syncDraftWithCurrentCheckboxes();
        adminPanelState.selectedTarget = uKey;
        renderAdminPanelUI();
      });
      chipsContainer.appendChild(chip);
    });

    const target = adminPanelState.selectedTarget;
    const isDefault = target === "__default__";
    const uObj = !isDefault ? adminPanelState.usersMap[target] : null;
    const isTargetAdmin = Boolean(uObj && uObj.isAdmin);

    if (isDefault) {
      $("lblAdminTargetTitle").textContent = "⚙️ الصلاحيات الافتراضية لأي مستخدم جديد (لا يبدأ بـ admin)";
    } else if (uObj) {
      $("lblAdminTargetTitle").textContent = "👤 صلاحيات المستخدم: " + uObj.username + (uObj.displayName && uObj.displayName !== uObj.username ? " (" + uObj.displayName + ")" : "");
    }

    const currentSessionUser = Sync.getSession() ? Sync.getSession().username : "";
    $("btnAdminDeleteUser").classList.toggle("hidden", isDefault || !uObj || uObj.username === currentSessionUser);
    $("adminTargetAdminBadge").classList.toggle("hidden", !isTargetAdmin);
    $("adminPermControlsWrap").classList.toggle("hidden", isTargetAdmin);

    if (!isTargetAdmin) {
      const p = isDefault ? adminPanelState.defaultPermissions : (uObj ? uObj.permissions : adminPanelState.defaultPermissions);
      $("chkPermActive").checked = Boolean(p.active);
      $("chkPermActive").disabled = isDefault; // الحسابات الافتراضية مفعلة، ويمكن إيقاف حساب بعينه
      $("chkPermEditAtt").checked = Boolean(p.editAttendance);
      $("chkPermEditEmp").checked = Boolean(p.editEmployees);
      $("chkPermViewFin").checked = Boolean(p.viewFinancials);
      $("chkPermEditFin").checked = Boolean(p.viewFinancials && p.editFinancials);
      $("chkPermEditFin").disabled = !p.viewFinancials;
      $("chkPermManageSheets").checked = Boolean(p.manageSheets);
      $("chkPermImport").checked = Boolean(p.importData);
      $("chkPermExport").checked = Boolean(p.exportPrint);
    }
  }

  async function openAdminModal() {
    if (!Sync.isCurrentUserAdmin()) {
      notifyPermissionDenied("لوحة التحكم متاحة فقط لحسابات المسؤول التي تبدأ بـ admin");
      return;
    }
    loadAdminPanelDraftFromSync(false);
    renderAdminPanelUI();
    $("adminModal").classList.remove("hidden");

    if (Sync.hasCloudConfigured()) {
      await Sync.syncCloudAclQuietly(true);
      loadAdminPanelDraftFromSync(true);
      renderAdminPanelUI();
    }
  }

  function closeAdminModal() {
    $("adminModal").classList.add("hidden");
  }

  function updateStatusModeLabel() {
    const el = $("statusModeText");
    if (ui.brushStamp !== null) {
      el.textContent = "🖌️ وضع الختم السريع مفعل: انقر على أي خلية يوم لوضع (" + (ui.brushStamp || "مسح") + ")";
    } else {
      el.textContent = "جاهز — استخدم الأسهم، أو انقر مرتين للتحرير، أو اسحب مقبض الزاوية للتعبئة";
    }
  }

  function setMobileToolsOpen(isOpen) {
    const ws = $("workspaceScreen");
    const btn = $("btnToggleMobileTools");
    if (!ws || !btn) return;
    ws.classList.toggle("mobile-tools-open", Boolean(isOpen));
    btn.classList.toggle("active", Boolean(isOpen));
    btn.setAttribute("aria-expanded", isOpen ? "true" : "false");
    btn.textContent = isOpen ? "🛠️ إخفاء" : "🛠️ الأدوات";
  }

  // ==========================================================================
  // 6. ربط الأحداث والاختصارات وتشغيل النظام
  // ==========================================================================
  function bindEvents() {
    // أحداث شاشة الدخول
    $("tabLogin").addEventListener("click", function () { setAuthMode("login"); });
    $("tabRegister").addEventListener("click", function () { setAuthMode("register"); });
    $("authForm").addEventListener("submit", handleAuthSubmit);

    // أحداث الشريط العلوي
    $("inpWorkbookTitle").addEventListener("change", function () {
      if (!ui.workbook || !canUser("manageSheets")) return;
      ui.workbook.workbookTitle = $("inpWorkbookTitle").value.trim() || "سجل الحضور والنبطشيات والسهر";
      Sync.scheduleSave(ui.workbook, getActiveSheet());
    });

    if ($("btnToggleMobileTools")) {
      $("btnToggleMobileTools").addEventListener("click", function () {
        const ws = $("workspaceScreen");
        setMobileToolsOpen(!ws.classList.contains("mobile-tools-open"));
      });
    }

    if ($("btnOpenAdminModal")) {
      $("btnOpenAdminModal").addEventListener("click", openAdminModal);
    }

    $("syncStatusPill").addEventListener("click", function () {
      if (!Sync.isCurrentUserAdmin() && Sync.hasCloudConfigured()) {
        showToast("☁️ الاتصال السحابي مفعل تلقائياً", "info");
        return;
      }
      openCloudModal();
    });
    $("btnOpenCloudModal").addEventListener("click", openCloudModal);

    $("btnSyncNow").addEventListener("click", async function () {
      if (!Sync.hasCloudConfigured()) {
        openCloudModal();
        return;
      }
      try {
        await Sync.pushWorkbookNow(ui.workbook, getActiveSheet());
        await Sync.pollRemoteNow();
        showToast("تمت المزامنة السحابية الفورية بنجاح ✓");
      } catch (err) {
        showToast(err.message || "تعذر إتمام المزامنة الآن", "error");
      }
    });

    $("btnLogout").addEventListener("click", function () {
      if (window.confirm("هل تريد تسجيل الخروج من هذا الجهاز؟ (بياناتك محفوظة بأمان)")) {
        Sync.logout();
        $("workspaceScreen").classList.add("hidden");
        $("authScreen").classList.remove("hidden");
        $("inpPassword").value = "";
        refreshAuthCloudBanner();
      }
    });

    // أحداث شريط الأدوات (Ribbon)
    $("btnUndo").addEventListener("click", performUndo);
    $("btnRedo").addEventListener("click", performRedo);

    $("selMonth").addEventListener("change", function () {
      if (!canUser("manageSheets")) { notifyPermissionDenied(); return; }
      const sheet = getActiveSheet();
      if (!sheet || sheet.type !== "unified") return;
      sheet.month = Number($("selMonth").value);
      const mName = window.APP_CONFIG.ARABIC_MONTHS[sheet.month - 1];
      if (/^كشف\s/.test(sheet.title)) {
        sheet.title = "كشف " + mName + " " + sheet.year;
      }
      renderAll(true);
    });

    $("inpYear").addEventListener("change", function () {
      if (!canUser("manageSheets")) { notifyPermissionDenied(); return; }
      const sheet = getActiveSheet();
      if (!sheet || sheet.type !== "unified") return;
      const y = Math.max(2020, Math.min(2099, Number($("inpYear").value || 2026)));
      sheet.year = y;
      const mName = window.APP_CONFIG.ARABIC_MONTHS[sheet.month - 1];
      if (/^كشف\s/.test(sheet.title)) {
        sheet.title = "كشف " + mName + " " + sheet.year;
      }
      renderAll(true);
    });

    $("btnToggleDays").addEventListener("click", function () {
      const sheet = getActiveSheet();
      if (!sheet || sheet.type !== "unified") return;
      sheet.hideDays = !sheet.hideDays;
      if (sheet.hideDays && ui.calcCache && ui.calcCache.cols[ui.activeCell.c] && ui.calcCache.cols[ui.activeCell.c].hidden) {
        ui.activeCell.c = 1;
        ui.selection = { r1: ui.activeCell.r, c1: 1, r2: ui.activeCell.r, c2: 1 };
      }
      renderAll(true);
    });

    $("btnAddRow").addEventListener("click", function () {
      if (!canUser("editEmployees")) { notifyPermissionDenied("لا تملك صلاحية إضافة موظفين"); return; }
      const sheet = getActiveSheet();
      if (!sheet) return;
      pushUndoSnapshot();
      const last = sheet.rows[sheet.rows.length - 1] || {};
      const nextCode = !isNaN(Number(last.code)) && last.code !== "" ? String(Number(last.code) + 1) : "";
      sheet.rows.push({
        code: nextCode,
        name: "",
        national_id: "",
        dept: "",
        rate_att: last.rate_att !== undefined ? last.rate_att : "",
        rate_shift: last.rate_shift !== undefined ? last.rate_shift : "",
        rate_ot: last.rate_ot !== undefined ? last.rate_ot : ""
      });
      renderAll(true);
    });

    $("btnAdd5Rows").addEventListener("click", function () {
      if (!canUser("editEmployees")) { notifyPermissionDenied("لا تملك صلاحية إضافة صفوف"); return; }
      const sheet = getActiveSheet();
      if (!sheet) return;
      pushUndoSnapshot();
      for (let i = 0; i < 5; i++) {
        const last = sheet.rows[sheet.rows.length - 1] || {};
        const nextCode = !isNaN(Number(last.code)) && last.code !== "" ? String(Number(last.code) + 1) : "";
        sheet.rows.push({
          code: nextCode,
          name: "",
          national_id: "",
          dept: "",
          rate_att: last.rate_att !== undefined ? last.rate_att : "",
          rate_shift: last.rate_shift !== undefined ? last.rate_shift : "",
          rate_ot: last.rate_ot !== undefined ? last.rate_ot : ""
        });
      }
      renderAll(true);
    });

    $("btnDeleteRow").addEventListener("click", function () {
      if (!canUser("editEmployees")) { notifyPermissionDenied("لا تملك صلاحية حذف صفوف الموظفين"); return; }
      const sheet = getActiveSheet();
      if (!sheet || sheet.rows.length <= 1) return;
      pushUndoSnapshot();
      const norm = getNormalizedSelection();
      sheet.rows.splice(norm.minR, norm.maxR - norm.minR + 1);
      if (sheet.rows.length === 0) sheet.rows.push({});
      ui.activeCell.r = Math.min(ui.activeCell.r, sheet.rows.length - 1);
      ui.selection = { r1: ui.activeCell.r, c1: ui.activeCell.c, r2: ui.activeCell.r, c2: ui.activeCell.c };
      renderAll(true);
    });

    // تنسيق الخلايا
    $("btnBoldCell").addEventListener("click", function () {
      if (!canUser("editAttendance") && !canUser("editEmployees") && !canUser("editFinancials")) { notifyPermissionDenied(); return; }
      const sheet = getActiveSheet();
      if (!sheet) return;
      pushUndoSnapshot();
      sheet.styles = sheet.styles || {};
      const norm = getNormalizedSelection();
      const firstKey = norm.minR + ":" + norm.minC;
      const targetBold = !(sheet.styles[firstKey] && sheet.styles[firstKey].bold);
      for (let r = norm.minR; r <= norm.maxR; r++) {
        for (let c = norm.minC; c <= norm.maxC; c++) {
          const k = r + ":" + c;
          sheet.styles[k] = Object.assign({}, sheet.styles[k] || {}, { bold: targetBold });
        }
      }
      renderAll(true);
    });

    $("inpCellBg").addEventListener("input", function () {
      if (!canUser("editAttendance") && !canUser("editEmployees") && !canUser("editFinancials")) return;
      const sheet = getActiveSheet();
      if (!sheet) return;
      pushUndoSnapshot();
      sheet.styles = sheet.styles || {};
      const color = $("inpCellBg").value;
      const norm = getNormalizedSelection();
      for (let r = norm.minR; r <= norm.maxR; r++) {
        for (let c = norm.minC; c <= norm.maxC; c++) {
          const k = r + ":" + c;
          sheet.styles[k] = Object.assign({}, sheet.styles[k] || {}, { bg: color });
        }
      }
      renderAll(true);
    });

    $("btnClearFormat").addEventListener("click", function () {
      if (!canUser("editAttendance") && !canUser("editEmployees") && !canUser("editFinancials")) { notifyPermissionDenied(); return; }
      const sheet = getActiveSheet();
      if (!sheet || !sheet.styles) return;
      pushUndoSnapshot();
      const norm = getNormalizedSelection();
      for (let r = norm.minR; r <= norm.maxR; r++) {
        for (let c = norm.minC; c <= norm.maxC; c++) {
          delete sheet.styles[r + ":" + c];
        }
      }
      renderAll(true);
    });

    $("btnOpenRatesModal").addEventListener("click", openRatesModal);

    $("btnCloneNextMonth").addEventListener("click", function () {
      if (!canUser("manageSheets")) { notifyPermissionDenied("لا تملك صلاحية ترحيل أو إنشاء أوراق جديدة"); return; }
      const sheet = getActiveSheet();
      if (!sheet || sheet.type !== "unified") return;
      let nextMonth = Number(sheet.month) + 1;
      let nextYear = Number(sheet.year);
      if (nextMonth > 12) {
        nextMonth = 1;
        nextYear++;
      }
      const newSheet = Engine.createUnifiedSheet({
        year: nextYear,
        month: nextMonth,
        templateEmployees: sheet.rows
      });
      newSheet.settings = Object.assign({}, sheet.settings || {});
      ui.workbook.sheets.push(newSheet);
      ui.workbook.activeSheetId = newSheet.id;
      renderAll(true);
      showToast("تم إنشاء ورقة (" + newSheet.title + ") مع نقل أسماء الموظفين وأسعارهم تلقائياً!");
    });

    // التصدير (مقفل ضد التعديل تلقائياً) والاستيراد (يدعم .xlsx و .xls و .csv) والطباعة
    $("btnExportExcel").addEventListener("click", function () {
      if (!canUser("exportPrint")) { notifyPermissionDenied("لا تملك صلاحية تصدير الملفات"); return; }
      const sheet = getActiveSheet();
      if (!sheet) return;
      const lockCfg = Sync.getExportLockSettings();
      const exportClone = Object.assign({}, sheet, { _hideFinancials: !canUser("viewFinancials") });
      Engine.exportSheetToExcelXML(exportClone, ui.workbook.orgName, {
        locked: lockCfg.lockExcel !== false,
        password: lockCfg.lockPassword || "Admin@2026"
      });
      showToast(lockCfg.lockExcel !== false ? "📥 تم تصدير ملف Excel (.xlsx) مقفلاً ضد التعديل 🔒" : "📥 تم تصدير ملف Excel (.xlsx)");
    });

    $("btnExportCsv").addEventListener("click", function () {
      if (!canUser("exportPrint")) { notifyPermissionDenied("لا تملك صلاحية التصدير"); return; }
      const sheet = getActiveSheet();
      if (!sheet) return;
      const exportClone = Object.assign({}, sheet, { _hideFinancials: !canUser("viewFinancials") });
      Engine.exportSheetToCSV(exportClone);
    });

    $("btnImportCsv").addEventListener("click", function () {
      if (!canUser("importData")) { notifyPermissionDenied("لا تملك صلاحية استيراد الملفات"); return; }
      $("fileImportCsv").click();
    });

    $("fileImportCsv").addEventListener("change", async function (ev) {
      const file = ev.target.files && ev.target.files[0];
      ev.target.value = "";
      if (!file) return;
      if (!canUser("importData")) {
        notifyPermissionDenied("لا تملك صلاحية استيراد الملفات");
        return;
      }
      const sheet = getActiveSheet();
      if (!sheet) return;

      try {
        const parsed = await window.ExcelIO.parseSpreadsheetFile(file);
        const importedRows = window.ExcelIO.mapGridToSheetRows(parsed.rows, sheet, normalizeTypedValue);
        if (!importedRows || importedRows.length === 0) {
          showToast("لم يتم العثور على صفوف بيانات صالحة داخل الملف المختار", "error");
          return;
        }
        pushUndoSnapshot();
        sheet.rows = importedRows;
        ui.activeCell = { r: 0, c: sheet.type === "unified" ? 1 : 0 };
        ui.selection = { r1: ui.activeCell.r, c1: ui.activeCell.c, r2: ui.activeCell.r, c2: ui.activeCell.c };
        renderAll(true);
        showToast("✅ تم استيراد " + importedRows.length + " صف بنجاح من (" + file.name + ")");
      } catch (err) {
        showToast("❌ " + (err.message || "تعذر قراءة ملف الإكسيل المختار"), "error");
      }
    });

    $("btnPrintSheet").addEventListener("click", function () {
      if (!canUser("exportPrint")) { notifyPermissionDenied("لا تملك صلاحية الطباعة"); return; }
      window.print();
    });

    // وضع الفرشاة / الختم المباشر
    $("btnToggleBrushMode").addEventListener("click", function () {
      if (!canUser("editAttendance")) { notifyPermissionDenied("صلاحية تسجيل الحضور غير مفعلة لحسابك"); return; }
      if (ui.brushStamp === null) {
        ui.brushStamp = (ui.lastStampCode !== null && ui.lastStampCode !== undefined)
          ? ui.lastStampCode
          : "ح";
        showToast("🖌 وضع الختم بالنقر مفعل (" + (ui.brushStamp || "مسح") + ") — انقر أو اسحب على خلايا الأيام", "info");
      } else {
        ui.brushStamp = null;
        showToast("تم إيقاف وضع الختم بالنقر", "info");
      }
      renderStampButtons();
      updateStatusModeLabel();
      updateSelectionHighlights();
      $("gridViewport").focus({ preventScroll: true });
    });

    // شريط الصيغة (fx) + زر الحفظ السريع للهاتف
    function commitFormulaBarInput(fromButton) {
      const sheet = getActiveSheet();
      const col = ui.calcCache && ui.calcCache.cols[ui.activeCell.c];
      if (!sheet || !col) return;
      if (!col.editable) {
        showToast("هذه الخلية تُحسب تلقائياً", "info");
        return;
      }
      if (!isColEditableForUser(col, sheet)) {
        notifyPermissionDenied("غير مسموح لحسابك بتعديل هذا العمود");
        return;
      }
      pushUndoSnapshot();
      sheet.rows[ui.activeCell.r][col.key] = normalizeTypedValue($("inpFormulaBar").value.trim(), col);
      renderAll(true);
      moveSelection(1, 0, false);
      if (fromButton) {
        $("inpFormulaBar").blur();
      } else {
        $("gridViewport").focus({ preventScroll: true });
      }
    }

    $("inpFormulaBar").addEventListener("input", function () {
      const col = ui.calcCache && ui.calcCache.cols[ui.activeCell.c];
      if (col && col.key === "national_id") {
        $("lblCellHint").textContent = getNationalIdHint($("inpFormulaBar").value);
      }
    });

    $("inpFormulaBar").addEventListener("keydown", function (ev) {
      if (ev.key === "Enter") {
        ev.preventDefault();
        commitFormulaBarInput(false);
      }
    });

    if ($("btnFormulaCommit")) {
      $("btnFormulaCommit").addEventListener("click", function () {
        commitFormulaBarInput(true);
      });
    }

    // إضافة أوراق عمل جديدة من الشريط السفلي
    $("btnAddUnifiedSheet").addEventListener("click", function () {
      if (!canUser("manageSheets")) { notifyPermissionDenied("لا تملك صلاحية إضافة أوراق جديدة"); return; }
      const curr = getActiveSheet();
      const newSheet = Engine.createUnifiedSheet({
        templateEmployees: curr && curr.type === "unified" ? curr.rows : null
      });
      newSheet.title = newSheet.title + " (" + (ui.workbook.sheets.length + 1) + ")";
      ui.workbook.sheets.push(newSheet);
      ui.workbook.activeSheetId = newSheet.id;
      renderAll(true);
    });

    $("btnAddFreeSheet").addEventListener("click", function () {
      if (!canUser("manageSheets")) { notifyPermissionDenied("لا تملك صلاحية إضافة أوراق جديدة"); return; }
      const newSheet = Engine.createFreeSheet("ورقة حرة " + (ui.workbook.sheets.length + 1));
      ui.workbook.sheets.push(newSheet);
      ui.workbook.activeSheetId = newSheet.id;
      ui.activeCell = { r: 0, c: 0 };
      ui.selection = { r1: 0, c1: 0, r2: 0, c2: 0 };
      renderAll(true);
    });

    // أحداث الماوس واللمس على شبكة الخلايا (تحديد، ختم بالنقر والسحب، مقبض التعبئة، نقر مزدوج)
    const tbody = $("excelTbody");
    const DAY_CODE_CLASSES = [
      "code-att", "code-shift", "code-overtime", "code-att-shift",
      "code-att-ot", "code-triple", "code-absent", "code-leave",
      "code-mission", "code-rest", "code-off"
    ];

    function getTargetElement(ev) {
      const t = ev && ev.target;
      if (!t) return null;
      return t.nodeType === 1 ? t : t.parentElement;
    }

    function paintBrushCellInPlace(sheet, col, r, c, valToApply, td) {
      sheet.rows[r][col.key] = valToApply;
      const cellEl = td || tbody.querySelector('td[data-r="' + r + '"][data-c="' + c + '"]');
      if (cellEl) {
        cellEl.textContent = valToApply === undefined || valToApply === null ? "" : String(valToApply);
        if (col.kind === "day") {
          DAY_CODE_CLASSES.forEach(function (cls) { cellEl.classList.remove(cls); });
          const parsed = Engine.parseDayCell(valToApply, sheet.settings);
          if (parsed && parsed.cssClass) {
            cellEl.classList.add(parsed.cssClass);
          }
        }
      }
    }

    function notifyNonDayBrushClick(sheet) {
      const now = Date.now();
      if (now - ui.lastBrushHintAt < 2000) return;
      ui.lastBrushHintAt = now;
      if (sheet && sheet.hideDays) {
        showToast("أعمدة الأيام مطوية حالياً — اضغط (📅 إظهار أيام الشهر) أولاً للختم بالنقر", "info");
      } else {
        showToast("انقر على خلايا أيام الشهر (1 - 31) لتطبيق الختم (" + (ui.brushStamp || "مسح") + ")", "info");
      }
    }

    tbody.addEventListener("mousedown", function (ev) {
      if (ev.button !== undefined && ev.button !== 0) return;
      const targetEl = getTargetElement(ev);
      if (!targetEl) return;
      if (targetEl.classList.contains("inline-cell-editor")) return;

      if ($("workspaceScreen").classList.contains("mobile-tools-open")) {
        setMobileToolsOpen(false);
      }

      // فحص مقبض التعبئة السريعة (Fill Handle)
      if (targetEl.classList.contains("fill-handle")) {
        ev.preventDefault();
        const sheet = getActiveSheet();
        const col = ui.calcCache.cols[ui.activeCell.c];
        ui.isFillDragging = true;
        ui.fillSourceVal = (sheet && col && sheet.rows[ui.activeCell.r][col.key] !== undefined)
          ? sheet.rows[ui.activeCell.r][col.key]
          : "";
        return;
      }

      const td = targetEl.closest("td[data-r][data-c]");
      if (!td) return;

      const r = parseInt(td.dataset.r, 10);
      const c = parseInt(td.dataset.c, 10);
      const wasAlreadyActiveSingle = (
        !ui.inlineEditing &&
        ui.brushStamp === null &&
        ui.activeCell.r === r &&
        ui.activeCell.c === c &&
        ui.selection.r1 === r &&
        ui.selection.r2 === r &&
        ui.selection.c1 === c &&
        ui.selection.c2 === c
      );

      if (ui.inlineEditing && (ui.inlineEditing.r !== r || ui.inlineEditing.c !== c)) {
        commitInlineEditIfAny(true);
      }

      // على شاشات اللمس (الهاتف): النقر الثاني على نفس الخلية المحددة يفتح التحرير المباشر فوراً مثل Excel Mobile
      const isTouchPointer = Boolean(window.matchMedia && window.matchMedia("(pointer: coarse)").matches);
      if (isTouchPointer && wasAlreadyActiveSingle && !ev.shiftKey) {
        ev.preventDefault();
        startInlineEdit(r, c);
        return;
      }

      $("gridViewport").focus({ preventScroll: true });

      if (ev.shiftKey && ui.brushStamp === null) {
        ui.selection.r2 = r;
        ui.selection.c2 = c;
      } else {
        ui.activeCell = { r: r, c: c };
        ui.selection = { r1: r, c1: c, r2: r, c2: c };
        ui.isMouseSelecting = true;
      }

      // إذا كان وضع فرشاة الختم السريع مفعلاً، نطبق الرمز فوراً بدون هدم الجدول أثناء الضغط!
      if (ui.brushStamp !== null) {
        const sheet = getActiveSheet();
        const col = ui.calcCache && ui.calcCache.cols[c];
        if (sheet && col && isColEditableForUser(col, sheet) && (sheet.type === "free" || col.kind === "day")) {
          ev.preventDefault();
          const currentVal = String(sheet.rows[r][col.key] !== undefined ? sheet.rows[r][col.key] : "").trim();
          const nextVal = (ui.brushStamp !== "" && currentVal === ui.brushStamp) ? "" : ui.brushStamp;
          pushUndoSnapshot();
          ui.isBrushPainting = true;
          ui.brushDragValue = nextVal;
          ui.lastBrushStampAt = Date.now();
          paintBrushCellInPlace(sheet, col, r, c, nextVal, null);
          updateSelectionHighlights();
          updateFormulaBar();
          return;
        }
        if (sheet && sheet.type === "unified") {
          notifyNonDayBrushClick(sheet);
        }
      }

      updateSelectionHighlights();
      updateFormulaBar();
      updateStatusStatistics();
    });

    tbody.addEventListener("mouseover", function (ev) {
      if (!ui.isMouseSelecting && !ui.isFillDragging && !ui.isBrushPainting) return;
      const targetEl = getTargetElement(ev);
      if (!targetEl) return;
      const td = targetEl.closest("td[data-r][data-c]");
      if (!td) return;
      const r = parseInt(td.dataset.r, 10);
      const c = parseInt(td.dataset.c, 10);
      ui.selection.r2 = r;
      ui.selection.c2 = c;

      if (ui.isBrushPainting && ui.brushStamp !== null) {
        const sheet = getActiveSheet();
        const col = ui.calcCache && ui.calcCache.cols[c];
        if (sheet && col && isColEditableForUser(col, sheet) && (sheet.type === "free" || col.kind === "day")) {
          paintBrushCellInPlace(sheet, col, r, c, ui.brushDragValue, td);
          ui.lastBrushStampAt = Date.now();
        }
      }

      updateSelectionHighlights();
      updateStatusStatistics();
    });

    window.addEventListener("mouseup", function () {
      if (ui.isFillDragging) {
        ui.isFillDragging = false;
        applyValueToSelection(ui.fillSourceVal, false);
      }
      if (ui.isBrushPainting) {
        ui.isBrushPainting = false;
        ui.isMouseSelecting = false;
        ui.lastBrushStampAt = Date.now();
        renderAll(true);
        return;
      }
      if (ui.isMouseSelecting) {
        ui.isMouseSelecting = false;
      }
    });

    // دعم احتياطي للنقر على شاشات اللمس والموبايل في حال تم تجاوز mousedown داخل الحاوية القابلة للتمرير
    tbody.addEventListener("click", function (ev) {
      if (ui.brushStamp === null) return;
      if (Date.now() - ui.lastBrushStampAt < 350) return;
      const targetEl = getTargetElement(ev);
      if (!targetEl || targetEl.classList.contains("inline-cell-editor")) return;
      const td = targetEl.closest("td[data-r][data-c]");
      if (!td) return;
      const r = parseInt(td.dataset.r, 10);
      const c = parseInt(td.dataset.c, 10);
      const sheet = getActiveSheet();
      const col = ui.calcCache && ui.calcCache.cols[c];
      if (sheet && col && isColEditableForUser(col, sheet) && (sheet.type === "free" || col.kind === "day")) {
        const currentVal = String(sheet.rows[r][col.key] !== undefined ? sheet.rows[r][col.key] : "").trim();
        const nextVal = (ui.brushStamp !== "" && currentVal === ui.brushStamp) ? "" : ui.brushStamp;
        pushUndoSnapshot();
        ui.activeCell = { r: r, c: c };
        ui.selection = { r1: r, c1: c, r2: r, c2: c };
        sheet.rows[r][col.key] = nextVal;
        ui.lastBrushStampAt = Date.now();
        renderAll(true);
      } else if (sheet && sheet.type === "unified") {
        notifyNonDayBrushClick(sheet);
      }
    });

    tbody.addEventListener("dblclick", function (ev) {
      if (ui.brushStamp !== null) return;
      const targetEl = getTargetElement(ev);
      if (!targetEl) return;
      const td = targetEl.closest("td[data-r][data-c]");
      if (!td) return;
      startInlineEdit(parseInt(td.dataset.r, 10), parseInt(td.dataset.c, 10));
    });

    // اختصارات لوحة المفاتيح الشاملة مثل برنامج الإكسيل
    window.addEventListener("keydown", function (ev) {
      if ($("workspaceScreen").classList.contains("hidden")) return;
      if (
        !$("cloudModal").classList.contains("hidden") ||
        !$("ratesModal").classList.contains("hidden") ||
        ($("adminModal") && !$("adminModal").classList.contains("hidden"))
      ) {
        return;
      }

      const activeTag = document.activeElement ? document.activeElement.tagName : "";
      if (activeTag === "INPUT" || activeTag === "TEXTAREA" || activeTag === "SELECT") {
        return;
      }

      if (ev.key === "Escape" && ui.brushStamp !== null) {
        ev.preventDefault();
        ui.brushStamp = null;
        renderStampButtons();
        updateStatusModeLabel();
        updateSelectionHighlights();
        showToast("تم إيقاف وضع الختم بالنقر", "info");
        return;
      }

      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "z") {
        ev.preventDefault();
        performUndo();
        return;
      }
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "y") {
        ev.preventDefault();
        performRedo();
        return;
      }
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "s") {
        ev.preventDefault();
        Sync.pushWorkbookNow(ui.workbook, getActiveSheet())
          .then(function () { showToast("تم الحفظ والمزامنة ✓"); })
          .catch(function () { showToast("تم الحفظ محلياً", "info"); });
        return;
      }
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "c") {
        ev.preventDefault();
        copySelectionToClipboard();
        return;
      }

      // حركة الأسهم (مضبوطة لاتجاه RTL العربي: السهم الأيسر يتقدم للعمود التالي يساراً!)
      if (ev.key === "ArrowDown") { ev.preventDefault(); moveSelection(1, 0, ev.shiftKey); return; }
      if (ev.key === "ArrowUp") { ev.preventDefault(); moveSelection(-1, 0, ev.shiftKey); return; }
      if (ev.key === "ArrowLeft") { ev.preventDefault(); moveSelection(0, 1, ev.shiftKey); return; }
      if (ev.key === "ArrowRight") { ev.preventDefault(); moveSelection(0, -1, ev.shiftKey); return; }
      if (ev.key === "Tab") { ev.preventDefault(); moveSelection(0, ev.shiftKey ? -1 : 1, false); return; }

      if (ev.key === "Enter" || ev.key === "F2") {
        ev.preventDefault();
        startInlineEdit(ui.activeCell.r, ui.activeCell.c);
        return;
      }

      if (ev.key === "Delete" || ev.key === "Backspace") {
        ev.preventDefault();
        applyValueToSelection("", false);
        return;
      }

      // الكتابة المباشرة في الخلية بمجرد ضغط أي حرف أو رقم أو علامة =
      if (!ev.ctrlKey && !ev.metaKey && !ev.altKey && ev.key.length === 1) {
        ev.preventDefault();
        startInlineEdit(ui.activeCell.r, ui.activeCell.c, ev.key);
      }
    });

    window.addEventListener("paste", function (ev) {
      if ($("workspaceScreen").classList.contains("hidden")) return;
      const activeTag = document.activeElement ? document.activeElement.tagName : "";
      if (activeTag === "INPUT" || activeTag === "TEXTAREA") return;
      const text = ev.clipboardData && ev.clipboardData.getData("text/plain");
      if (text) {
        ev.preventDefault();
        pasteTextAtActiveCell(text);
      }
    });

    // أحداث نافذة إعداد Google Sheets السحابية
    $("btnCloseCloudModal").addEventListener("click", closeCloudModal);
    $("btnTestGas").addEventListener("click", async function () {
      const box = $("gasTestResult");
      box.classList.remove("hidden");
      box.className = "auth-alert info";
      box.textContent = "جاري فحص الاتصال بـ Google Sheets...";
      try {
        const res = await Sync.testCloudConnection($("inpGasUrl").value);
        box.textContent = "✅ " + (res.message || "الاتصال ناجح وجاهز للمزامنة!");
      } catch (err) {
        box.className = "auth-alert error";
        box.textContent = "❌ " + (err.message || "تعذر الاتصال");
      }
    });

    if ($("btnResetDefaultGas")) {
      $("btnResetDefaultGas").addEventListener("click", function () {
        const def = Sync.resetToDefaultScriptUrl();
        $("inpGasUrl").value = def;
        $("btnResetDefaultGas").classList.add("hidden");
        showToast("تمت استعادة رابط الداتا بيز الثابت المدمج في الكود");
      });
    }

    $("btnSaveGas").addEventListener("click", async function () {
      const url = $("inpGasUrl").value.trim();
      Sync.setScriptUrl(url);
      const effectiveUrl = Sync.getScriptUrl();
      closeCloudModal();
      if (effectiveUrl && Sync.getSession()) {
        try {
          if (Sync.getSession().mode === "local") {
            await Sync.bridgeLocalAccountToCloud(ui.workbook);
          } else {
            await Sync.pushWorkbookNow(ui.workbook, getActiveSheet());
          }
          showToast("تم تفعيل رابط قاعدة البيانات والمزامنة بنجاح!");
        } catch (err) {
          showToast(err.message || "تم حفظ الرابط", "info");
        }
      } else {
        showToast(effectiveUrl ? "تم حفظ رابط السحابة بنجاح" : "تم التحويل للوضع المحلي");
      }
    });

    $("btnCopyQuickLink").addEventListener("click", async function () {
      const url = $("inpGasUrl").value.trim() || Sync.getScriptUrl();
      if (!url) {
        showToast("أدخل واحفظ رابط Google Apps Script أولاً", "error");
        return;
      }
      const base = window.location.href.split("?")[0];
      const quickLink = base + "?api=" + encodeURIComponent(url);
      try {
        await navigator.clipboard.writeText(quickLink);
        showToast("تم نسخ رابط الدخول السريع! افتحه على أي جهاز آخر وسيتصل بالسحابة تلقائياً.");
      } catch (_) {
        window.prompt("انسخ هذا الرابط وافتحه على أجهزتك الأخرى:", quickLink);
      }
    });

    $("btnCopyGasCode").addEventListener("click", async function () {
      const codeEl = $("gasScriptCodePreview");
      if (!codeEl) return;
      try {
        await navigator.clipboard.writeText(codeEl.textContent);
        showToast("تم نسخ كود Google Apps Script بالكامل! الصقه في مشروع Apps Script.");
      } catch (_) {
        showToast("يرجى نسخ الكود من ملف google-apps-script/Code.gs", "info");
      }
    });

    // أحداث نافذة الأسعار وقواعد الحساب
    $("btnCloseRatesModal").addEventListener("click", function () {
      $("ratesModal").classList.add("hidden");
    });
    $("btnApplyRatesSettings").addEventListener("click", applyRatesAndSettings);

    // أحداث لوحة تحكم صلاحيات المستخدمين (admin)
    if ($("btnCloseAdminModal")) {
      $("btnCloseAdminModal").addEventListener("click", closeAdminModal);
    }

    const permChkIds = [
      "chkPermActive", "chkPermEditAtt", "chkPermEditEmp",
      "chkPermViewFin", "chkPermEditFin", "chkPermManageSheets",
      "chkPermImport", "chkPermExport"
    ];
    permChkIds.forEach(function (cid) {
      const el = $(cid);
      if (!el) return;
      el.addEventListener("change", function () {
        if (cid === "chkPermViewFin" && !$("chkPermViewFin").checked) {
          $("chkPermEditFin").checked = false;
        }
        $("chkPermEditFin").disabled = !$("chkPermViewFin").checked;
        syncDraftWithCurrentCheckboxes();
        renderAdminPanelUI();
      });
    });

    document.querySelectorAll(".preset-pill[data-preset]").forEach(function (pill) {
      pill.addEventListener("click", function () {
        const presetKey = pill.getAttribute("data-preset");
        const preset = ROLE_PRESETS[presetKey];
        if (!preset) return;
        const isDef = adminPanelState.selectedTarget === "__default__";
        const copy = Object.assign({}, preset, isDef ? { active: true } : {});
        if (isDef) {
          adminPanelState.defaultPermissions = copy;
        } else if (adminPanelState.usersMap[adminPanelState.selectedTarget] && !adminPanelState.usersMap[adminPanelState.selectedTarget].isAdmin) {
          adminPanelState.usersMap[adminPanelState.selectedTarget].permissions = copy;
        }
        renderAdminPanelUI();
      });
    });

    if ($("btnAdminAddUser")) {
      $("btnAdminAddUser").addEventListener("click", async function () {
        const rawUser = $("inpAdminNewUser").value.trim().toLowerCase();
        const rawName = $("inpAdminNewName").value.trim();
        const rawPass = $("inpAdminNewPass").value;
        if (!rawUser) {
          showToast("أدخل اسم المستخدم (Username) أولاً", "error");
          return;
        }
        syncDraftWithCurrentCheckboxes();
        const btn = $("btnAdminAddUser");
        btn.disabled = true;
        try {
          const res = await Sync.adminUpsertUserAccount({
            username: rawUser,
            displayName: rawName || rawUser,
            password: rawPass,
            permissions: adminPanelState.usersMap[rawUser]
              ? adminPanelState.usersMap[rawUser].permissions
              : adminPanelState.defaultPermissions
          });
          $("inpAdminNewUser").value = "";
          $("inpAdminNewName").value = "";
          $("inpAdminNewPass").value = "";
          loadAdminPanelDraftFromSync(true);
          adminPanelState.selectedTarget = res.username;
          renderAdminPanelUI();
          showToast(
            res.createdAccount
              ? "✅ تم إنشاء حساب (" + res.username + ") وإضافته لقائمة الصلاحيات!"
              : "✅ تم إدراج وتحديد المستخدم (" + res.username + ") لضبط صلاحياته"
          );
        } catch (err) {
          showToast(err.message || "تعذر إضافة المستخدم", "error");
        } finally {
          btn.disabled = false;
        }
      });
    }

    if ($("btnAdminDeleteUser")) {
      $("btnAdminDeleteUser").addEventListener("click", async function () {
        const target = adminPanelState.selectedTarget;
        if (!target || target === "__default__") return;
        if (!window.confirm("هل تريد حذف المستخدم (" + target + ") من سجل الصلاحيات؟")) return;
        try {
          await Sync.adminRemoveUserFromAcl(target);
          adminPanelState.selectedTarget = "__default__";
          loadAdminPanelDraftFromSync(false);
          renderAdminPanelUI();
          showToast("تم حذف المستخدم من قائمة الصلاحيات");
        } catch (err) {
          showToast(err.message || "تعذر الحذف", "error");
        }
      });
    }

    if ($("btnSaveAdminSettings")) {
      $("btnSaveAdminSettings").addEventListener("click", async function () {
        syncDraftWithCurrentCheckboxes();
        const btn = $("btnSaveAdminSettings");
        btn.disabled = true;
        const origText = btn.textContent;
        btn.textContent = "جاري حفظ ومزامنة الصلاحيات...";
        try {
          await Sync.saveAdminAclSettings({
            defaultPermissions: adminPanelState.defaultPermissions,
            exportSettings: {
              lockExcel: $("chkLockExcelExport").checked,
              lockPassword: $("inpExcelLockPassword").value.trim() || "Admin@2026"
            },
            users: adminPanelState.usersMap
          });
          closeAdminModal();
          renderAll(false);
          showToast("🛡️ تم حفظ صلاحيات المستخدمين وإعدادات قفل التصدير ومزامنتها بنجاح!");
        } catch (err) {
          showToast(err.message || "تعذر حفظ الصلاحيات", "error");
        } finally {
          btn.disabled = false;
          btn.textContent = origText;
        }
      });
    }

    // مستمعات حالة المزامنة وتحديثات الأجهزة الأخرى والصلاحيات اللحظية
    Sync.setListeners({
      onStatusChange: function (st) {
        const pill = $("syncStatusPill");
        const txt = $("syncStatusText");
        if (pill && txt) {
          pill.className = "sync-pill " + (st.kind || "local");
          txt.textContent = st.text;
        }
      },
      onRemoteWorkbook: function (remoteWb, fromDevice) {
        if (!remoteWb || !Array.isArray(remoteWb.sheets)) return;
        const prevSheetId = ui.workbook ? ui.workbook.activeSheetId : null;
        ui.workbook = remoteWb;
        if (prevSheetId && ui.workbook.sheets.some(function (s) { return s.id === prevSheetId; })) {
          ui.workbook.activeSheetId = prevSheetId;
        }
        $("inpWorkbookTitle").value = ui.workbook.workbookTitle || "سجل الحضور والنبطشيات والسهر";
        renderAll(false);
        showToast("🔄 تمت مزامنة تحديثات جديدة من (" + fromDevice + ")", "info");
      },
      onPermissionsChange: function (info) {
        const sess = Sync.getSession();
        if (!sess) return;
        if (!Sync.isAdminUser(sess.username) && info && info.permissions && !info.permissions.active) {
          Sync.logout();
          $("workspaceScreen").classList.add("hidden");
          $("authScreen").classList.remove("hidden");
          showAuthAlert("تم إيقاف صلاحية دخول هذا الحساب من قِبل المسؤول (admin).", "error");
          return;
        }
        renderAll(false);
      }
    });
  }

  async function initApp() {
    bindEvents();
    refreshAuthCloudBanner();

    const restored = await Sync.restoreSession();
    if (restored && restored.session) {
      enterWorkspace(restored.session, restored.workbook);
    }
  }

  document.addEventListener("DOMContentLoaded", initApp);
})();
