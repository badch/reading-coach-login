/**
 * 智慧朗讀教練 - Firebase 雲端整合模組
 * 負責 Firebase 初始化、學生身分登入、Cloud Firestore 朗讀分數儲存與查詢
 */

(function () {
  // 1. Firebase 預設配置物件 (已配置專案：reading-coach-a3dfb)
  const defaultFirebaseConfig = {
    apiKey: "AIzaSyCifbtjE42LomANuB7d0RYKjY91rhE6XPY",
    authDomain: "reading-coach-a3dfb.firebaseapp.com",
    projectId: "reading-coach-a3dfb",
    storageBucket: "reading-coach-a3dfb.firebasestorage.app",
    messagingSenderId: "990437777421",
    appId: "1:990437777421:web:c6f677e32760528a663544",
    measurementId: "G-E8T378HCFX"
  };

  const STORAGE_KEY_CONFIG = 'reading_coach_firebase_config';
  const STORAGE_KEY_STUDENT = 'reading_coach_current_student';
  const STORAGE_KEY_LOCAL_SCORES = 'reading_coach_local_records';
  const STORAGE_KEY_CLOUD_SAMPLES_CACHE = 'reading_coach_cloud_samples_cache_v1';
  const STORAGE_KEY_SHEETS_SYNC = 'reading_coach_sheets_sync_v1';
  const STORAGE_KEY_SHEETS_SYNCED_IDS = 'reading_coach_sheets_synced_ids_v1';

  let firebaseApp = null;
  let firestoreDb = null;
  let firebaseAuth = null;
  let isFirebaseReady = false;
  let isPersistenceAttempted = false;

  // 取得有效配置（優先從 localStorage，次之為程式碼預設）
  function getEffectiveConfig() {
    const saved = localStorage.getItem(STORAGE_KEY_CONFIG);
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (parsed.projectId && parsed.apiKey) return parsed;
      } catch (e) {}
    }
    return defaultFirebaseConfig;
  }

  // 檢查配置是否已填寫完備
  function isConfigComplete(cfg) {
    return !!(cfg && cfg.apiKey && cfg.projectId);
  }

  // 初始化 Firebase
  function initFirebase() {
    const config = getEffectiveConfig();
    if (!isConfigComplete(config)) {
      console.info('ℹ️ Firebase 尚未配置 API Key，系統將使用 LocalStorage 離線模式保存成績。');
      isFirebaseReady = false;
      return false;
    }

    try {
      if (typeof firebase !== 'undefined') {
        if (!firebase.apps.length) {
          firebaseApp = firebase.initializeApp(config);
        } else {
          firebaseApp = firebase.app();
        }
        firestoreDb = firebase.firestore();
        if (!isPersistenceAttempted && firestoreDb && typeof firestoreDb.enablePersistence === 'function') {
          isPersistenceAttempted = true;
          firestoreDb.enablePersistence({ synchronizeTabs: true }).catch((err) => {
            if (err && err.code !== 'failed-precondition' && err.code !== 'unimplemented') {
              console.warn('Firestore 離線快取啟用略過：', err.code || err.message);
            }
          });
        }
        firebaseAuth = firebase.auth();
        isFirebaseReady = true;
        console.log('✅ Firebase 初始化成功，專案：', config.projectId);
        loadSheetsSyncConfigFromCloud();
        return true;
      }
    } catch (err) {
      console.warn('⚠️ Firebase 初始化失敗，將使用本機模擬模式：', err);
      isFirebaseReady = false;
      return false;
    }
    return false;
  }

  // 儲存/更新 Firebase 設定
  function saveFirebaseConfig(newConfig) {
    if (!newConfig || !newConfig.projectId) {
      throw new Error('請提供完整的 Firebase 設定 (至少包含 apiKey 與 projectId)');
    }
    localStorage.setItem(STORAGE_KEY_CONFIG, JSON.stringify(newConfig));
    return initFirebase();
  }

  // 清除自訂 Firebase 設定 (恢復預設)
  function clearFirebaseConfig() {
    localStorage.removeItem(STORAGE_KEY_CONFIG);
    location.reload();
  }

  // 取得目前學生資訊
  function getCurrentStudent() {
    const saved = localStorage.getItem(STORAGE_KEY_STUDENT);
    if (saved) {
      try {
        return JSON.parse(saved);
      } catch (e) {
        return null;
      }
    }
    return null;
  }

  // 學生以「班級、座號、姓名」登入
  async function loginStudent({ classId, seatNum, studentName }) {
    if (!classId || !seatNum || !studentName) {
      throw new Error('請填寫完整的班級、座號與學生姓名！');
    }

    const cleanClass = classId.trim();
    const cleanSeat = seatNum.toString().trim().padStart(2, '0');
    const cleanName = studentName.trim();
    const studentUid = `student_${cleanClass}_${cleanSeat}`;

    const studentProfile = {
      uid: studentUid,
      classId: cleanClass,
      seatNum: cleanSeat,
      name: cleanName,
      loginType: 'student_id',
      lastLoginAt: new Date().toISOString()
    };

    localStorage.setItem(STORAGE_KEY_STUDENT, JSON.stringify(studentProfile));

    // 如果 Firebase 有連線，嘗試匿名登入確保有 Auth Context
    if (isFirebaseReady && firebaseAuth) {
      try {
        if (!firebaseAuth.currentUser) {
          await firebaseAuth.signInAnonymously();
        }
      } catch (e) {
        console.warn('Firebase 匿名認證提示 (不影響 Firestore 操作)：', e.message);
      }
    }

    // 觸發自訂事件
    window.dispatchEvent(new CustomEvent('student-login-changed', { detail: studentProfile }));
    return studentProfile;
  }

  // Google 一鍵登入
  async function loginWithGoogle() {
    if (!isFirebaseReady || !firebaseAuth) {
      throw new Error('請先在設定中配置 Firebase 專案才能使用 Google 登入！');
    }
    const provider = new firebase.auth.GoogleAuthProvider();
    const result = await firebaseAuth.signInWithPopup(provider);
    const user = result.user;

    const studentProfile = {
      uid: user.uid,
      classId: 'Google帳號',
      seatNum: '--',
      name: user.displayName || user.email.split('@')[0],
      email: user.email,
      photoURL: user.photoURL,
      loginType: 'google',
      lastLoginAt: new Date().toISOString()
    };

    localStorage.setItem(STORAGE_KEY_STUDENT, JSON.stringify(studentProfile));
    window.dispatchEvent(new CustomEvent('student-login-changed', { detail: studentProfile }));
    return studentProfile;
  }

  // 登出學生
  async function logoutStudent() {
    localStorage.removeItem(STORAGE_KEY_STUDENT);
    if (isFirebaseReady && firebaseAuth && firebaseAuth.currentUser) {
      try {
        await firebaseAuth.signOut();
      } catch (e) {}
    }
    window.dispatchEvent(new CustomEvent('student-login-changed', { detail: null }));
  }

  // 本機紀錄輔助函數
  function getLocalRecords() {
    try {
      const records = localStorage.getItem(STORAGE_KEY_LOCAL_SCORES);
      return records ? JSON.parse(records) : [];
    } catch (e) {
      return [];
    }
  }

  function saveLocalRecord(record) {
    const list = getLocalRecords();
    list.unshift(record);
    // 最多保留 300 筆本機紀錄
    if (list.length > 300) list.pop();
    localStorage.setItem(STORAGE_KEY_LOCAL_SCORES, JSON.stringify(list));
    return record;
  }

  // 核心功能：記錄每次朗讀成績
  async function recordReadingScore(scoreData) {
    const student = getCurrentStudent();
    if (!student) {
      console.warn('⚠️ 尚未登入學生身分，暫不儲存歷史紀錄。');
      return { success: false, reason: 'not_logged_in' };
    }

    const record = {
      id: 'rec_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5),
      studentUid: student.uid,
      classId: student.classId,
      seatNum: student.seatNum,
      studentName: student.name,
      articleTitle: scoreData.articleTitle || '未命名課文',
      accuracyRate: scoreData.accuracyRate ?? 0,
      starRating: scoreData.starRating ?? 0,
      correctCount: scoreData.correctCount ?? 0,
      missedCount: scoreData.missedCount ?? 0,
      extraCount: scoreData.extraCount ?? 0,
      totalChars: scoreData.totalChars ?? 0,
      durationSeconds: scoreData.durationSeconds ?? 0,
      spokenText: scoreData.spokenText || '',
      targetText: scoreData.targetText || '',
      recordedAt: new Date().toISOString(),
      timestamp: Date.now()
    };

    // 1. 一律同步存一份到本機快取
    saveLocalRecord(record);

    // 2. 若已設定 Google 試算表自動同步，背景即時推播一筆
    const sheetsCfg = getSheetsSyncConfig();
    if (sheetsCfg.enabled && sheetsCfg.webhookUrl) {
      syncRecordsToGoogleSheets([record]).catch((err) => {
        console.warn('背景自動同步 Google 試算表失敗：', err);
      });
    }

    // 3. 若 Firebase 連線正常，同步寫入 Cloud Firestore
    if (isFirebaseReady && firestoreDb) {
      try {
        await firestoreDb.collection('reading_records').doc(record.id).set(record);
        console.log('☁️ 成績已成功寫入 Cloud Firestore：', record.id);
        return { success: true, mode: 'cloud', record };
      } catch (err) {
        console.error('寫入 Cloud Firestore 失敗，退回使用本機儲存：', err);
        return { success: true, mode: 'local_fallback', record, error: err.message };
      }
    }

    return { success: true, mode: 'local', record };
  }

  // 取得學生的歷史朗讀紀錄
  async function getStudentRecords(studentUid) {
    const targetUid = studentUid || (getCurrentStudent() ? getCurrentStudent().uid : null);
    if (!targetUid) return [];

    // 若 Firebase 連線正常，從 Firestore 讀取最新
    if (isFirebaseReady && firestoreDb) {
      try {
        const snapshot = await firestoreDb.collection('reading_records')
          .where('studentUid', '==', targetUid)
          .orderBy('timestamp', 'desc')
          .limit(100)
          .get();

        const results = [];
        snapshot.forEach(doc => results.push(doc.data()));
        if (results.length > 0) return results;
      } catch (err) {
        console.warn('從 Firestore 讀取紀錄失敗，改讀本機快取：', err);
      }
    }

    // 本機篩選
    const local = getLocalRecords();
    return local.filter(r => r.studentUid === targetUid);
  }

  // 取得全班的朗讀紀錄 (供老師檢視/匯出)
  async function getClassRecords(classId) {
    if (!classId) return [];

    if (isFirebaseReady && firestoreDb) {
      try {
        const snapshot = await firestoreDb.collection('reading_records')
          .where('classId', '==', classId.trim())
          .get();

        const results = [];
        snapshot.forEach(doc => results.push({ id: doc.id, ...doc.data() }));
        results.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
        if (results.length > 0) return results;
      } catch (err) {
        console.warn('從 Firestore 讀取全班紀錄失敗，改讀本機：', err);
      }
    }

    const local = getLocalRecords();
    return local.filter(r => r.classId === classId.trim());
  }

  // 取得所有朗讀紀錄（供教師看板檢視與大數據分析）
  async function getAllRecords(options = {}) {
    const classId = options.classId && options.classId !== 'all' ? options.classId.trim() : null;

    if (isFirebaseReady && firestoreDb) {
      try {
        let query = firestoreDb.collection('reading_records');
        if (classId) {
          query = query.where('classId', '==', classId);
        }
        const snapshot = await query.get();
        const results = [];
        snapshot.forEach(doc => results.push({ id: doc.id, ...doc.data() }));
        results.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
        if (results.length > 0) return results;
      } catch (err) {
        console.warn('從 Firestore 載入所有紀錄失敗，改讀本機快取：', err);
      }
    }

    const local = getLocalRecords();
    if (classId) {
      return local.filter(r => r.classId === classId);
    }
    return local;
  }

  // 即時監聽所有學生作答紀錄 (快取優先秒開 + Firestore onSnapshot 增量更新)
  function subscribeAllRecords(callback, options = {}) {
    const classId = options.classId && options.classId !== 'all' ? options.classId.trim() : null;
    const maxLimit = options.limit === 'all' || options.limit === 0 ? 0 : (Number(options.limit) || 200);

    // 1. 先立即回傳本機快取資料，讓教師看板秒開不卡頓
    const cachedRecords = getLocalRecords()
      .filter(r => !classId || r.classId === classId)
      .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));

    if (cachedRecords.length > 0 && typeof callback === 'function') {
      callback(maxLimit > 0 ? cachedRecords.slice(0, maxLimit) : cachedRecords, {
        isFirst: true,
        source: isFirebaseReady && firestoreDb ? 'cache' : 'local'
      });
    }

    if (!isFirebaseReady || !firestoreDb) {
      if (cachedRecords.length === 0 && typeof callback === 'function') {
        callback([], { isFirst: true, source: 'local' });
      }

      const onStorage = (e) => {
        if (e.key === STORAGE_KEY_LOCAL_SCORES) {
          const updated = getLocalRecords()
            .filter(r => !classId || r.classId === classId)
            .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
          if (typeof callback === 'function') callback(updated, { isFirst: false, source: 'local' });
        }
      };
      window.addEventListener('storage', onStorage);
      return () => window.removeEventListener('storage', onStorage);
    }

    try {
      let query = firestoreDb.collection('reading_records');
      if (classId) {
        query = query.where('classId', '==', classId);
      } else {
        query = query.orderBy('timestamp', 'desc');
      }
      if (maxLimit > 0) {
        query = query.limit(maxLimit);
      }

      let isFirst = true;
      const unsubscribe = query.onSnapshot((snapshot) => {
        const results = [];
        snapshot.forEach(doc => {
          results.push({ id: doc.id, ...doc.data() });
        });
        results.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));

        try {
          if (results.length > 0) {
            localStorage.setItem(STORAGE_KEY_LOCAL_SCORES, JSON.stringify(results.slice(0, 300)));
          }
        } catch (e) {}

        if (typeof callback === 'function') {
          callback(results, {
            isFirst,
            docChanges: snapshot.docChanges ? snapshot.docChanges() : [],
            source: 'cloud',
            hasMore: maxLimit > 0 && results.length >= maxLimit
          });
        }
        isFirst = false;
      }, (err) => {
        console.warn('Firestore 監聽失敗，改讀本機：', err);
        const fallback = getLocalRecords().filter(r => !classId || r.classId === classId);
        if (typeof callback === 'function') callback(fallback, { isFirst: false, source: 'local_fallback', error: err.message });
      });

      return unsubscribe;
    } catch (err) {
      console.warn('建立即時監聽異常：', err);
      const fallback = getLocalRecords().filter(r => !classId || r.classId === classId);
      if (typeof callback === 'function') callback(fallback, { isFirst: true, source: 'local_fallback' });
      return null;
    }
  }

  // 刪除特定單筆作答紀錄
  async function deleteReadingRecord(recordId) {
    if (!recordId) return false;

    // 1. 本機快取刪除
    const local = getLocalRecords();
    const updated = local.filter(r => r.id !== recordId);
    localStorage.setItem(STORAGE_KEY_LOCAL_SCORES, JSON.stringify(updated));

    // 2. 雲端 Firestore 刪除
    if (isFirebaseReady && firestoreDb) {
      try {
        await firestoreDb.collection('reading_records').doc(recordId).delete();
        console.log('🗑️ 雲端紀錄已刪除：', recordId);
        return true;
      } catch (err) {
        console.warn('雲端刪除失敗：', err);
        return false;
      }
    }
    return true;
  }

  // 清除特定班級或全部紀錄 (方便老師測試完清理資料)
  async function clearAllRecords(targetClassId = null) {
    const local = getLocalRecords();
    const cleanClass = targetClassId && targetClassId !== 'all' ? targetClassId.trim() : null;

    if (cleanClass) {
      const remaining = local.filter(r => r.classId !== cleanClass);
      localStorage.setItem(STORAGE_KEY_LOCAL_SCORES, JSON.stringify(remaining));
    } else {
      localStorage.removeItem(STORAGE_KEY_LOCAL_SCORES);
    }

    if (isFirebaseReady && firestoreDb) {
      try {
        let query = firestoreDb.collection('reading_records');
        if (cleanClass) {
          query = query.where('classId', '==', cleanClass);
        }
        const snapshot = await query.get();
        const batch = firestoreDb.batch();
        snapshot.forEach(doc => {
          batch.delete(doc.ref);
        });
        await batch.commit();
        console.log('🗑️ 雲端資料批次清理完成');
        return true;
      } catch (err) {
        console.warn('雲端清理失敗：', err);
        return false;
      }
    }
    return true;
  }

  // 匯出 CSV 檔案
  function exportRecordsToCsv(records, filename = '朗讀成績歷程.csv') {
    if (!records || records.length === 0) {
      alert('目前沒有任何成績紀錄可供匯出！');
      return;
    }

    const headers = ['紀錄編號', '班級', '座號', '姓名', '文章標題', '總字數', '正確率(%)', '星等', '唸對字數', '漏讀字數', '多讀字數', '耗時(秒)', '朗讀時間', '學生錄音朗讀內容'];
    const rows = records.map(r => [
      `"${r.id || ''}"`,
      `"${r.classId || ''}"`,
      `"${r.seatNum || ''}"`,
      `"${r.studentName || ''}"`,
      `"${(r.articleTitle || '').replace(/"/g, '""')}"`,
      r.totalChars || 0,
      r.accuracyRate || 0,
      r.starRating || 0,
      r.correctCount || 0,
      r.missedCount || 0,
      r.extraCount || 0,
      r.durationSeconds || 0,
      `"${new Date(r.recordedAt || r.timestamp).toLocaleString('zh-TW')}"`,
      `"${(r.spokenText || '').replace(/"/g, '""')}"`
    ]);

    // 加入 UTF-8 BOM 避免 Excel 開啟亂碼
    const csvContent = '\uFEFF' + [headers.join(','), ...rows.map(e => e.join(','))].join('\r\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  // ==========================================
  // --- Google 試算表自動同步 (Apps Script Webhook) ---
  // ==========================================

  function getSheetsSyncConfig() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY_SHEETS_SYNC);
      if (raw) {
        const parsed = JSON.parse(raw);
        return {
          webhookUrl: (parsed.webhookUrl || '').trim(),
          sheetUrl: (parsed.sheetUrl || '').trim(),
          enabled: !!parsed.enabled,
          lastSyncAt: parsed.lastSyncAt || null,
          lastSyncCount: parsed.lastSyncCount || 0
        };
      }
    } catch (e) {}
    return { webhookUrl: '', sheetUrl: '', enabled: false, lastSyncAt: null, lastSyncCount: 0 };
  }

  async function saveSheetsSyncConfig(cfg) {
    const prev = getSheetsSyncConfig();
    const next = {
      webhookUrl: (cfg && cfg.webhookUrl !== undefined ? cfg.webhookUrl : prev.webhookUrl).trim(),
      sheetUrl: (cfg && cfg.sheetUrl !== undefined ? cfg.sheetUrl : prev.sheetUrl).trim(),
      enabled: cfg && cfg.enabled !== undefined ? !!cfg.enabled : prev.enabled,
      lastSyncAt: cfg && cfg.lastSyncAt !== undefined ? cfg.lastSyncAt : prev.lastSyncAt,
      lastSyncCount: cfg && cfg.lastSyncCount !== undefined ? cfg.lastSyncCount : prev.lastSyncCount,
      updatedAt: new Date().toISOString()
    };

    try {
      localStorage.setItem(STORAGE_KEY_SHEETS_SYNC, JSON.stringify(next));
    } catch (e) {}

    if (isFirebaseReady && firestoreDb) {
      try {
        await firestoreDb.collection('app_settings').doc('google_sheets_sync').set({
          webhookUrl: next.webhookUrl,
          sheetUrl: next.sheetUrl,
          enabled: next.enabled,
          updatedAt: next.updatedAt
        }, { merge: true });
      } catch (err) {
        console.warn('儲存 Google 試算表設定到雲端失敗（僅本機生效）：', err.message || err);
      }
    }
    return next;
  }

  async function loadSheetsSyncConfigFromCloud() {
    if (!isFirebaseReady || !firestoreDb) return getSheetsSyncConfig();
    try {
      const doc = await firestoreDb.collection('app_settings').doc('google_sheets_sync').get();
      if (doc.exists) {
        const data = doc.data() || {};
        const local = getSheetsSyncConfig();
        const merged = {
          webhookUrl: (data.webhookUrl || local.webhookUrl || '').trim(),
          sheetUrl: (data.sheetUrl || local.sheetUrl || '').trim(),
          enabled: data.enabled !== undefined ? !!data.enabled : local.enabled,
          lastSyncAt: local.lastSyncAt,
          lastSyncCount: local.lastSyncCount
        };
        try {
          localStorage.setItem(STORAGE_KEY_SHEETS_SYNC, JSON.stringify(merged));
        } catch (e) {}
        return merged;
      }
    } catch (err) {
      console.warn('讀取雲端 Google 試算表設定略過：', err.message || err);
    }
    return getSheetsSyncConfig();
  }

  function getSyncedRecordIdsSet() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY_SHEETS_SYNCED_IDS);
      return new Set(raw ? JSON.parse(raw) : []);
    } catch (e) {
      return new Set();
    }
  }

  function markRecordIdsSynced(ids) {
    if (!ids || !ids.length) return;
    try {
      const set = getSyncedRecordIdsSet();
      ids.forEach(id => { if (id) set.add(String(id)); });
      const arr = Array.from(set).slice(-1500);
      localStorage.setItem(STORAGE_KEY_SHEETS_SYNCED_IDS, JSON.stringify(arr));
    } catch (e) {}
  }

  function getUnsyncedRecords(records) {
    if (!Array.isArray(records) || records.length === 0) return [];
    const synced = getSyncedRecordIdsSet();
    return records.filter(r => r && r.id && !synced.has(String(r.id)));
  }

  async function syncRecordsToGoogleSheets(records, options = {}) {
    const cfg = getSheetsSyncConfig();
    const webhookUrl = (options.webhookUrl || cfg.webhookUrl || '').trim();
    if (!webhookUrl) {
      return { success: false, reason: 'missing_webhook', error: '尚未設定 Google Apps Script 網址' };
    }
    if (!Array.isArray(records) || records.length === 0) {
      return { success: true, added: 0, total: 0 };
    }

    const payloadRecords = records.map(r => ({
      id: r.id || '',
      recordedAt: r.recordedAt || (r.timestamp ? new Date(r.timestamp).toISOString() : ''),
      classId: r.classId || '',
      seatNum: r.seatNum || '',
      studentName: r.studentName || '',
      articleTitle: r.articleTitle || '',
      accuracyRate: Number(r.accuracyRate) || 0,
      starRating: Number(r.starRating) || 0,
      correctCount: Number(r.correctCount) || 0,
      missedCount: Number(r.missedCount) || 0,
      extraCount: Number(r.extraCount) || 0,
      totalChars: Number(r.totalChars) || 0,
      durationSeconds: Number(r.durationSeconds) || 0,
      spokenText: r.spokenText || ''
    }));

    const body = JSON.stringify({ records: payloadRecords });

    try {
      const res = await fetch(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body
      });

      let resultData = { ok: true, added: payloadRecords.length };
      try {
        const text = await res.text();
        if (text) {
          const parsed = JSON.parse(text);
          if (parsed && parsed.ok === false) {
            return { success: false, error: parsed.error || 'Apps Script 回傳錯誤' };
          }
          resultData = parsed;
        }
      } catch (parseErr) {}

      if (options.markSynced !== false) {
        markRecordIdsSynced(payloadRecords.map(r => r.id));
        await saveSheetsSyncConfig({
          lastSyncAt: new Date().toISOString(),
          lastSyncCount: payloadRecords.length
        });
      }

      return {
        success: true,
        added: resultData.added !== undefined ? resultData.added : payloadRecords.length,
        total: payloadRecords.length
      };
    } catch (err) {
      // 若瀏覽器阻擋讀取跨網域回應，嘗試以 no-cors 送出
      try {
        await fetch(webhookUrl, {
          method: 'POST',
          mode: 'no-cors',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body
        });
        if (options.markSynced !== false) {
          markRecordIdsSynced(payloadRecords.map(r => r.id));
          await saveSheetsSyncConfig({
            lastSyncAt: new Date().toISOString(),
            lastSyncCount: payloadRecords.length
          });
        }
        return { success: true, added: payloadRecords.length, total: payloadRecords.length, opaque: true };
      } catch (err2) {
        return { success: false, error: err2.message || err.message || '連線失敗' };
      }
    }
  }

  // 雲端教材同步：發布全班課文教材到 Firestore
  async function publishClassMaterials(classId, materials) {
    if (!classId) throw new Error('請提供班級代碼');
    const cleanClass = classId.toString().trim();
    if (isFirebaseReady && firestoreDb) {
      try {
        await firestoreDb.collection('class_materials').doc(cleanClass).set({
          classId: cleanClass,
          materials: materials || [],
          updatedAt: new Date().toISOString()
        });
        return { success: true, mode: 'cloud' };
      } catch (err) {
        console.warn('雲端儲存教材失敗：', err);
        return { success: false, mode: 'error', error: err.message };
      }
    }
    return { success: false, mode: 'offline' };
  }

  // 雲端教材同步：學生端從 Firestore 讀取班級課文教材
  async function fetchClassMaterials(classId) {
    if (!classId) return null;
    const cleanClass = classId.toString().trim();
    if (isFirebaseReady && firestoreDb) {
      try {
        const doc = await firestoreDb.collection('class_materials').doc(cleanClass).get();
        if (doc.exists) {
          return doc.data();
        }
      } catch (err) {
        console.warn('從 Firestore 載入班級教材失敗：', err);
      }
    }
    return null;
  }

  // ==========================================
  // --- 雲端共用範例課文庫 (Cloud Sample Repository) ---
  // ==========================================

  // 即時監聽與自動同步雲端範例庫 (全班平板進入網站即自動讀取)
  function subscribeCloudSamples(callback) {
    if (!isFirebaseReady || !firestoreDb) {
      // 離線回傳本機快取
      const cached = localStorage.getItem(STORAGE_KEY_CLOUD_SAMPLES_CACHE);
      if (cached && typeof callback === 'function') {
        try { callback(JSON.parse(cached)); } catch(e){}
      }
      return null;
    }

    try {
      const unsubscribe = firestoreDb.collection('reading_samples')
        .orderBy('createdAt', 'desc')
        .onSnapshot(async (snapshot) => {
          // 若雲端為空，自動以標準精選課文進行初始寫入
          if (snapshot.empty) {
            console.log('🌱 雲端資料庫 reading_samples 首次連線，自動初始化預設範例教材...');
            const seedSamples = [
              {
                id: 'sample_seed_poem',
                title: '唐詩《春曉》',
                content: '春眠不覺曉，處處聞啼鳥。\n夜來風雨聲，花落知多少。',
                isDefault: true,
                createdAt: new Date().toISOString()
              },
              {
                id: 'sample_seed_essay',
                title: '《雅量》節錄',
                content: '朋友買了一件衣料，綠色的底子帶白色的圓點，一見面就高興地問我們：\n「你猜這像什麼？」\n「我看倒有點像棋盤似的。」我看了一看，說。\n「我看倒有點像稿紙。」我的一個朋友說。',
                isDefault: true,
                createdAt: new Date(Date.now() - 1000).toISOString()
              },
              {
                id: 'sample_seed_prose',
                title: '《背影》片段',
                content: '我與父親不相見已二年餘了，我最不能忘記的是他的背影。\n那年冬天，祖母死了，父親的差使也交卸了，正是禍不單行的日子。',
                isDefault: true,
                createdAt: new Date(Date.now() - 2000).toISOString()
              }
            ];

            const batch = firestoreDb.batch();
            seedSamples.forEach(item => {
              const ref = firestoreDb.collection('reading_samples').doc(item.id);
              batch.set(ref, item);
            });
            await batch.commit();
            return;
          }

          const samples = [];
          snapshot.forEach(doc => {
            samples.push(doc.data());
          });

          // 同步存入本機 LocalStorage 作為離線備援
          try {
            localStorage.setItem(STORAGE_KEY_CLOUD_SAMPLES_CACHE, JSON.stringify(samples));
          } catch (e) {}

          if (typeof callback === 'function') {
            callback(samples);
          }
        }, (err) => {
          console.warn('雲端範例庫即時監聽異常，降級使用本地快取：', err);
          const cached = localStorage.getItem(STORAGE_KEY_CLOUD_SAMPLES_CACHE);
          if (cached && typeof callback === 'function') {
            try { callback(JSON.parse(cached)); } catch(e){}
          }
        });

      return unsubscribe;
    } catch (err) {
      console.warn('註冊雲端範例即時監聽失敗：', err);
      return null;
    }
  }

  // 取得快取或雲端範例清單
  async function getCloudSamples() {
    if (isFirebaseReady && firestoreDb) {
      try {
        const snapshot = await firestoreDb.collection('reading_samples').orderBy('createdAt', 'desc').get();
        if (!snapshot.empty) {
          const list = [];
          snapshot.forEach(doc => list.push(doc.data()));
          return list;
        }
      } catch (e) {}
    }
    const cached = localStorage.getItem(STORAGE_KEY_CLOUD_SAMPLES_CACHE);
    return cached ? JSON.parse(cached) : [];
  }

  // 儲存/新增一篇課文到雲端資料庫
  async function saveCloudSample(sample) {
    if (!sample || !sample.title || !sample.content) {
      throw new Error('課文標題與內容不能為空！');
    }
    const sampleId = sample.id || ('sample_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4));
    const sampleDoc = {
      id: sampleId,
      title: sample.title.trim(),
      content: sample.content.trim(),
      isDefault: !!sample.isDefault,
      createdAt: sample.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    if (isFirebaseReady && firestoreDb) {
      await firestoreDb.collection('reading_samples').doc(sampleId).set(sampleDoc);
      return { success: true, mode: 'cloud', sample: sampleDoc };
    }

    return { success: true, mode: 'local', sample: sampleDoc };
  }

  // 刪除一篇雲端課文
  async function deleteCloudSample(sampleId) {
    if (!sampleId) return false;
    if (isFirebaseReady && firestoreDb) {
      try {
        await firestoreDb.collection('reading_samples').doc(sampleId).delete();
        return true;
      } catch (err) {
        console.error('刪除雲端範例失敗：', err);
        return false;
      }
    }
    return false;
  }

  // 自動在頁面載入時嘗試初始化
  document.addEventListener('DOMContentLoaded', () => {
    initFirebase();
  });

  // 對外曝露 API
  window.ReadingCoachFirebase = {
    initFirebase,
    isFirebaseReady: () => isFirebaseReady,
    getEffectiveConfig,
    isConfigComplete,
    saveFirebaseConfig,
    clearFirebaseConfig,
    getCurrentStudent,
    loginStudent,
    loginWithGoogle,
    logoutStudent,
    recordReadingScore,
    getStudentRecords,
    getClassRecords,
    getAllRecords,
    subscribeAllRecords,
    deleteReadingRecord,
    clearAllRecords,
    getLocalRecords,
    exportRecordsToCsv,
    getSheetsSyncConfig,
    saveSheetsSyncConfig,
    loadSheetsSyncConfigFromCloud,
    getUnsyncedRecords,
    syncRecordsToGoogleSheets,
    publishClassMaterials,
    fetchClassMaterials,
    subscribeCloudSamples,
    getCloudSamples,
    saveCloudSample,
    deleteCloudSample
  };
})();
