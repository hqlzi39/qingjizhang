(function () {
  'use strict';

  const STORAGE_KEY = 'pocket_ledger_v2';

  const DAILY_SLOTS = [
    { id: 'breakfast', name: '早', color: '#e0a13c' },
    { id: 'lunch', name: '中', color: '#4f8cff' },
    { id: 'dinner', name: '晚', color: '#8b5cf6' },
    { id: 'play', name: '玩乐', color: '#ec4899' },
    { id: 'other', name: '其他', color: '#3fb96f' }
  ];

  function roundMoney(n) {
    return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
  }

  function formatMoney(n) {
    const val = roundMoney(n || 0);
    const absStr = Math.abs(val).toLocaleString('zh-CN', {
      minimumFractionDigits: val % 1 === 0 ? 0 : 2,
      maximumFractionDigits: 2
    });
    return (val < 0 ? '-' : '') + '¥' + absStr;
  }

  function formatPlain(n) {
    const val = roundMoney(n || 0);
    if (val === 0) return '';
    return val % 1 === 0 ? String(val) : val.toFixed(2).replace(/0$/, '');
  }

  function evaluateExpr(raw) {
    const s = String(raw || '').replace(/\s+/g, '');
    if (!s || !/^[0-9+\-.]+$/.test(s)) return { valid: false, value: 0 };
    if (/[+-]{2,}|^[+]|[+-]$/.test(s)) return { valid: false, value: 0 };
    const normalized = s.startsWith('-') ? '0' + s : s;
    const parts = normalized.split(/([+-])/);
    let sum = 0;
    let sign = 1;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (i % 2 === 1) {
        sign = part === '-' ? -1 : 1;
      } else {
        if (!/^(\d+(\.\d*)?|\.\d+)$/.test(part)) return { valid: false, value: 0 };
        const num = Number(part);
        if (!Number.isFinite(num)) return { valid: false, value: 0 };
        sum += sign * num;
      }
    }
    return { valid: true, value: roundMoney(sum) };
  }

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function shiftMonth(ym, delta) {
    const [y, m] = ym.split('-').map(Number);
    const d = new Date(y, m - 1 + delta, 1);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
  }

  function daysInMonth(ym) {
    const [y, m] = ym.split('-').map(Number);
    return new Date(y, m, 0).getDate();
  }

  function clampStartDay(startDay) {
    const n = Number(startDay);
    if (!Number.isFinite(n)) return 5;
    return Math.max(1, Math.min(28, Math.floor(n)));
  }

  function getCycleKeyForDate(dateStr, cycleStartDay) {
    const sDay = clampStartDay(cycleStartDay);
    const ym = dateStr.slice(0, 7);
    const d = Number(dateStr.slice(8, 10));
    return d >= sDay ? ym : shiftMonth(ym, -1);
  }

  function getCycleDates(cycleKey, cycleStartDay) {
    const sDay = clampStartDay(cycleStartDay);
    const [y, m] = cycleKey.split('-').map(Number);
    const start = new Date(y, m - 1, sDay);
    let end;
    if (sDay === 1) {
      end = new Date(y, m, 0);
    } else {
      const nextYm = shiftMonth(cycleKey, 1);
      const [ny, nm] = nextYm.split('-').map(Number);
      end = new Date(ny, nm - 1, sDay - 1);
    }
    const dates = [];
    const cur = new Date(start.getTime());
    while (cur <= end) {
      dates.push(`${cur.getFullYear()}-${pad2(cur.getMonth() + 1)}-${pad2(cur.getDate())}`);
      cur.setDate(cur.getDate() + 1);
    }
    return {
      startDate: dates[0],
      endDate: dates[dates.length - 1],
      dates
    };
  }

  /**
   * Monthly plan over [startDate, endDate] (default 5th to next month's 4th):
   * - totalAllowance (default 1500) = bankSavings (default 500) + dailyBaseBudget (default 1000)
   * - expectedDaily(i) = remainingDailyAtStartOfDay(i) / (totalDays - i)
   */
  function computeCyclePlan(transactions, cycleKey, settings) {
    const totalAllowance = roundMoney(settings?.totalAllowance ?? 1500);
    const bankSavingsBase = roundMoney(settings?.bankSavings ?? 500);
    const dailyBaseBudget = roundMoney(Math.max(0, totalAllowance - bankSavingsBase));
    const cycleStartDay = clampStartDay(settings?.cycleStartDay ?? 5);

    const { startDate, endDate, dates } = getCycleDates(cycleKey, cycleStartDay);
    const totalDays = dates.length;
    const dateIndex = new Map();

    const days = dates.map((dateStr, idx) => {
      dateIndex.set(dateStr, idx);
      return {
        idx,
        date: dateStr,
        breakfast: 0,
        lunch: 0,
        dinner: 0,
        play: 0,
        other: 0,
        dailyTopup: 0,
        dailyTotal: 0,
        startDailyRemaining: 0,
        remainingDays: totalDays - idx,
        expectedDaily: 0,
        endDailyRemaining: 0
      };
    });

    let dailySpentCycle = 0;
    let dailyTopupCycle = 0;
    let extraSavedCycle = 0;
    let foodSpentCycle = 0;
    let playSpentCycle = 0;

    for (const tx of transactions) {
      if (!tx.date || !dateIndex.has(tx.date)) continue;
      const row = days[dateIndex.get(tx.date)];
      const amt = roundMoney(tx.amount || 0);
      if (amt <= 0) continue;

      if (tx.kind === 'save') {
        extraSavedCycle = roundMoney(extraSavedCycle + amt);
      } else if (tx.kind === 'topup') {
        row.dailyTopup = roundMoney(row.dailyTopup + amt);
        dailyTopupCycle = roundMoney(dailyTopupCycle + amt);
      } else {
        if (tx.slot === 'breakfast') {
          row.breakfast = roundMoney(row.breakfast + amt);
          foodSpentCycle = roundMoney(foodSpentCycle + amt);
        } else if (tx.slot === 'lunch') {
          row.lunch = roundMoney(row.lunch + amt);
          foodSpentCycle = roundMoney(foodSpentCycle + amt);
        } else if (tx.slot === 'dinner') {
          row.dinner = roundMoney(row.dinner + amt);
          foodSpentCycle = roundMoney(foodSpentCycle + amt);
        } else if (tx.slot === 'play') {
          row.play = roundMoney(row.play + amt);
          playSpentCycle = roundMoney(playSpentCycle + amt);
        } else {
          row.other = roundMoney(row.other + amt);
        }
        row.dailyTotal = roundMoney(row.dailyTotal + amt);
        dailySpentCycle = roundMoney(dailySpentCycle + amt);
      }
    }

    let runningRemaining = dailyBaseBudget;
    for (const row of days) {
      runningRemaining = roundMoney(runningRemaining + row.dailyTopup);
      row.startDailyRemaining = runningRemaining;
      row.startExpectedDaily = roundMoney(runningRemaining / row.remainingDays);
      runningRemaining = roundMoney(runningRemaining - row.dailyTotal);
      row.endDailyRemaining = runningRemaining;
      const daysAfter = row.remainingDays - 1;
      row.expectedDaily = row.dailyTotal > 0
        ? (daysAfter > 0 ? roundMoney(runningRemaining / daysAfter) : runningRemaining)
        : row.startExpectedDaily;
    }

    const dailyTotalBudget = roundMoney(dailyBaseBudget + dailyTopupCycle);
    const bankSavedTotal = roundMoney(bankSavingsBase + extraSavedCycle);

    return {
      cycleKey,
      cycleStartDay,
      startDate,
      endDate,
      totalDays,
      totalAllowance,
      bankSavingsBase,
      extraSavedCycle,
      bankSavedTotal,
      dailyBaseBudget,
      dailyTotalBudget,
      dailySpent: dailySpentCycle,
      dailyRemaining: roundMoney(dailyTotalBudget - dailySpentCycle),
      foodSpent: foodSpentCycle,
      playSpent: playSpentCycle,
      days
    };
  }

  function toCsv(transactions) {
    const slotNames = {};
    DAILY_SLOTS.forEach((s) => { slotNames[s.id] = s.name; });
    const header = ['日期', '类型', '项目', '金额', '备注'];
    const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = [header.map(esc).join(',')];
    const sorted = [...transactions].sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt);
    for (const tx of sorted) {
      const kindName = tx.kind === 'topup' ? '加额/退款' : tx.kind === 'save' ? '额外存卡' : '日常支出';
      const itemName = tx.kind === 'topup' ? '补充日常可用' : tx.kind === 'save' ? '存入银行卡' : (slotNames[tx.slot] || '其他');
      rows.push([
        tx.date,
        kindName,
        itemName,
        roundMoney(tx.amount).toFixed(2),
        tx.note || ''
      ].map(esc).join(','));
    }
    return '\uFEFF' + rows.join('\r\n');
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      evaluateExpr,
      computeCyclePlan,
      getCycleDates,
      getCycleKeyForDate,
      daysInMonth,
      toCsv
    };
  }

  if (typeof document === 'undefined') return;

  // --- Browser Controller ---
  function todayStr(offsetDays) {
    const d = new Date();
    if (offsetDays) d.setDate(d.getDate() + offsetDays);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }

  function defaultState() {
    return {
      version: 2,
      transactions: [],
      settings: {
        totalAllowance: 1500,
        bankSavings: 500,
        cycleStartDay: 5,
        theme: 'dark',
        accent: 'blue',
        showAllDays: false
      }
    };
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultState();
      const parsed = JSON.parse(raw);
      return {
        version: 2,
        transactions: Array.isArray(parsed.transactions) ? parsed.transactions : [],
        settings: Object.assign({
          totalAllowance: 1500,
          bankSavings: 500,
          cycleStartDay: 5,
          theme: 'dark',
          accent: 'blue',
          showAllDays: false
        }, parsed.settings || {})
      };
    } catch (_) {
      return defaultState();
    }
  }

  let state = loadState();
  let ui = {
    tab: 'table',
    cycleKey: getCycleKeyForDate(todayStr(0), state.settings.cycleStartDay),
    listSlotFilter: 'all',
    searchQuery: '',
    selectedSliceId: null,
    editingId: null,
    entryKind: 'spend',
    entrySlot: 'breakfast',
    entryDate: todayStr(0),
    entryExpr: '0',
    entryNote: '',
    lastDeleted: null,
    toastTimer: null
  };

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (_) {
      showToast('存储空间不足，请先导出备份');
    }
  }

  function haptic() {
    if (navigator.vibrate) navigator.vibrate(8);
  }

  function applyTheme() {
    const root = document.documentElement;
    const t = state.settings.theme || 'dark';
    const dark = t === 'dark' || (t === 'auto' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    root.setAttribute('data-theme', dark ? 'dark' : 'light');
    root.setAttribute('data-accent', state.settings.accent || 'blue');
  }

  function showToast(msg, actionLabel, onAction) {
    const el = document.getElementById('toast');
    const txt = document.getElementById('toastText');
    const act = document.getElementById('toastAction');
    txt.textContent = msg;
    if (actionLabel && onAction) {
      act.textContent = actionLabel;
      act.style.display = 'inline';
      act.onclick = () => {
        el.classList.remove('show');
        onAction();
      };
    } else {
      act.style.display = 'none';
      act.onclick = null;
    }
    el.classList.add('show');
    clearTimeout(ui.toastTimer);
    ui.toastTimer = setTimeout(() => el.classList.remove('show'), 3600);
  }

  function escHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function slotMeta(slotId, kind) {
    if (kind === 'topup') return { id: 'topup', name: '加额/退款', color: '#3fb96f' };
    if (kind === 'save') return { id: 'save', name: '额外存卡', color: '#4f8cff' };
    return DAILY_SLOTS.find((s) => s.id === slotId) || { id: slotId, name: '其他', color: '#9aa7bd' };
  }

  function formatShortMD(dateStr) {
    return `${Number(dateStr.slice(5, 7))}.${Number(dateStr.slice(8, 10))}`;
  }

  function renderHeader() {
    const { startDate, endDate } = getCycleDates(ui.cycleKey, state.settings.cycleStartDay);
    document.getElementById('monthLabel').textContent = `${formatShortMD(startDate)}–${formatShortMD(endDate)}`;
    document.getElementById('monthPickerWrap').style.display = ui.tab === 'settings' ? 'none' : 'inline-flex';
  }

  function renderHeroCard(plan) {
    const todayStrVal = todayStr(0);
    const todayRow = plan.days.find((r) => r.date === todayStrVal);
    const isCurrentCycle = Boolean(todayRow);
    const isFutureCycle = plan.startDate > todayStrVal;

    let tomorrowExpected = 0;
    let remDaysAfterToday = 0;
    if (isCurrentCycle) {
      remDaysAfterToday = plan.totalDays - todayRow.idx - 1;
      tomorrowExpected = remDaysAfterToday > 0
        ? roundMoney(plan.dailyRemaining / remDaysAfterToday)
        : plan.dailyRemaining;
    }

    const dailyPct = plan.dailyTotalBudget > 0
      ? Math.min(100, Math.max(0, Math.round((plan.dailySpent / plan.dailyTotalBudget) * 100)))
      : 0;
    const dailyCls = plan.dailyRemaining < 0 ? 'over' : dailyPct >= 85 ? 'warn' : '';

    let headlineLabel = `本账期日均预期（${formatShortMD(plan.startDate)}–${formatShortMD(plan.endDate)}）`;
    let headlineVal = roundMoney(plan.dailyTotalBudget / plan.totalDays);
    let headlineSub = `日常可用 ${formatMoney(plan.dailyTotalBudget)} ÷ ${plan.totalDays}天`;

    if (isCurrentCycle && todayRow) {
      const denomDays = todayRow.dailyTotal > 0
        ? Math.max(1, remDaysAfterToday)
        : todayRow.remainingDays;
      const denomLabel = todayRow.dailyTotal > 0
        ? (remDaysAfterToday > 0 ? `剩余 ${remDaysAfterToday} 天（明日起）` : '本期最后 1 天')
        : `含今天共剩 ${todayRow.remainingDays} 天`;
      headlineLabel = `实时日均预期 · 当前剩余 ÷ 剩余天数`;
      headlineVal = roundMoney(plan.dailyRemaining / denomDays);
      const diff = roundMoney(todayRow.startExpectedDaily - todayRow.dailyTotal);
      const todayNote = todayRow.dailyTotal === 0
        ? '今日暂未花钱'
        : diff >= 0
          ? `今日已花 ${formatMoney(todayRow.dailyTotal)}（比原预期省 ${formatMoney(diff)}）`
          : `今日已花 ${formatMoney(todayRow.dailyTotal)}（比原预期超 ${formatMoney(Math.abs(diff))}）`;
      headlineSub = `当前剩 ${formatMoney(plan.dailyRemaining)} ÷ ${denomLabel} · ${todayNote}`;
    } else if (!isFutureCycle) {
      headlineLabel = `本期日均实际花销（${formatShortMD(plan.startDate)}–${formatShortMD(plan.endDate)}）`;
      headlineVal = roundMoney(plan.dailySpent / plan.totalDays);
      headlineSub = `共花 ${formatMoney(plan.dailySpent)} · 期末结余 ${formatMoney(plan.dailyRemaining)}`;
    }

    return `
      <div class="hero-card">
        <div class="hero-top">
          <div>
            <div class="hero-label">${headlineLabel}</div>
            <div class="hero-amount num" style="color:${headlineVal < 0 ? 'var(--expense)' : 'var(--accent)'}">${formatMoney(headlineVal)} <span style="font-size:13px;font-weight:500;color:var(--text-2)">/ 天</span></div>
            <div class="hero-sub num">${headlineSub}</div>
          </div>
          ${isCurrentCycle && todayRow ? `
            <div class="tomorrow-pill">
              <div style="font-size:11px;color:var(--text-2)">今日原预期</div>
              <div class="num" style="font-size:15px;font-weight:700;color:var(--text)">${formatMoney(todayRow.startExpectedDaily)}</div>
            </div>` : ''}
        </div>

        <div class="pool-grid">
          <div class="pool-box">
            <div class="pool-head">
              <span>💳 日常可用</span>
              <span class="num" style="font-weight:700;color:${plan.dailyRemaining < 0 ? 'var(--expense)' : 'var(--text)'}">剩 ${formatMoney(plan.dailyRemaining)}</span>
            </div>
            <div class="pool-meta num">已花 ${formatMoney(plan.dailySpent)} / ${formatMoney(plan.dailyTotalBudget)}（吃 ${formatPlain(plan.foodSpent) || '0'} · 玩 ${formatPlain(plan.playSpent) || '0'}）</div>
            <div class="budget-bar-wrap"><div class="budget-bar-fill ${dailyCls}" style="width:${dailyPct}%"></div></div>
          </div>

          <div class="pool-box">
            <div class="pool-head">
              <span>🏦 存银行卡</span>
              <span class="num" style="font-weight:700;color:var(--income)">${formatMoney(plan.bankSavedTotal)}</span>
            </div>
            <div class="pool-meta num">本期总额 ${formatMoney(plan.totalAllowance)} = 存卡 ${formatMoney(plan.bankSavingsBase)} + 日常 ${formatMoney(plan.dailyBaseBudget)}</div>
            <div class="budget-bar-wrap"><div class="budget-bar-fill" style="width:100%;background:var(--income)"></div></div>
          </div>
        </div>
      </div>`;
  }

  function renderTableTab() {
    const plan = computeCyclePlan(state.transactions, ui.cycleKey, state.settings);
    const todayStrVal = todayStr(0);
    const isCurrentCycle = todayStrVal >= plan.startDate && todayStrVal <= plan.endDate;

    let rowsToShow = [...plan.days];
    if (!state.settings.showAllDays && isCurrentCycle) {
      rowsToShow = rowsToShow.filter((r) => r.date <= todayStrVal || r.dailyTotal > 0);
    }
    rowsToShow.sort((a, b) => b.date.localeCompare(a.date));

    const tbodyHtml = rowsToShow.map((r) => {
      const isToday = r.date === todayStrVal;
      const overExpected = r.dailyTotal > 0 && r.dailyTotal > r.startExpectedDaily;
      const savedExpected = r.dailyTotal > 0 && r.dailyTotal <= r.startExpectedDaily;
      const expCls = overExpected ? 'over' : savedExpected ? 'saved' : '';

      const cell = (slotId, val) => `
        <td class="cell-tap num ${val > 0 ? 'has-val' : ''}" data-cell-date="${r.date}" data-cell-slot="${slotId}">
          ${val > 0 ? formatPlain(val) : '<span class="cell-dot">·</span>'}
        </td>`;

      return `
        <tr class="${isToday ? 'today-row' : ''}">
          <td class="date-col num">
            <div>${formatShortMD(r.date)}${isToday ? '<span class="today-tag">今</span>' : ''}</div>
          </td>
          ${cell('breakfast', r.breakfast)}
          ${cell('lunch', r.lunch)}
          ${cell('dinner', r.dinner)}
          ${cell('play', r.play)}
          ${cell('other', r.other)}
          <td class="exp-col num ${expCls}">
            <div>${formatPlain(r.expectedDaily) || '0'}</div>
            ${r.dailyTotal > 0 ? `<div class="day-sum-mini">花 ${formatPlain(r.dailyTotal)}</div>` : ''}
          </td>
        </tr>`;
    }).join('');

    const emptyHint = state.transactions.length === 0 ? `
      <div class="card" style="padding:14px;display:flex;align-items:center;justify-content:space-between;gap:10px">
        <div style="font-size:13px;color:var(--text-2)">直接点击下表任意「早 / 中 / 晚 / 玩乐 / 其他」格子就能填金额，或先加载示例体验。</div>
        <button class="btn btn-secondary" style="padding:8px 12px;font-size:12.5px;flex-shrink:0" data-action="load-demo">加载示例</button>
      </div>` : '';

    document.getElementById('tableHero').innerHTML = renderHeroCard(plan);
    document.getElementById('tableBodyWrap').innerHTML = `
      ${emptyHint}
      <div class="card" style="padding:0;overflow:hidden">
        <div class="table-toolbar">
          <span style="font-weight:700;font-size:13.5px">账期 ${formatShortMD(plan.startDate)}–${formatShortMD(plan.endDate)}（${plan.totalDays}天）</span>
          ${isCurrentCycle ? `<button class="chip-mini ${state.settings.showAllDays ? 'on' : ''}" data-action="toggle-all-days">${state.settings.showAllDays ? '仅看至今日' : '显示整期'}</button>` : ''}
        </div>
        <div class="sheet-table-wrap">
          <table class="ledger-table">
            <thead>
              <tr>
                <th class="diag-th">
                  <span class="diag-top">项目</span>
                  <span class="diag-bot">日期</span>
                </th>
                <th>早</th>
                <th>中</th>
                <th>晚</th>
                <th>玩乐</th>
                <th>其他</th>
                <th>预期</th>
              </tr>
            </thead>
            <tbody>${tbodyHtml}</tbody>
          </table>
        </div>
      </div>`;
  }

  function renderListTab() {
    const { startDate, endDate } = getCycleDates(ui.cycleKey, state.settings.cycleStartDay);
    const q = ui.searchQuery.trim().toLowerCase();
    const list = state.transactions
      .filter((tx) => tx.date >= startDate && tx.date <= endDate)
      .filter((tx) => {
        if (ui.listSlotFilter === 'all') return true;
        if (ui.listSlotFilter === 'food') return tx.kind !== 'topup' && tx.kind !== 'save' && ['breakfast', 'lunch', 'dinner'].includes(tx.slot);
        if (ui.listSlotFilter === 'play') return tx.kind !== 'topup' && tx.kind !== 'save' && tx.slot === 'play';
        return true;
      })
      .filter((tx) => {
        if (!q) return true;
        const meta = slotMeta(tx.slot, tx.kind);
        return `${meta.name} ${tx.note || ''} ${tx.amount}`.toLowerCase().includes(q);
      })
      .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt);

    if (!list.length) {
      document.getElementById('listContent').innerHTML = `
        <div class="card empty-box">
          <div class="empty-title">本账期暂无匹配记录</div>
          <div class="empty-desc">点击底部「+ 记一笔」，或在「日表」里直接点早/中/晚/玩乐格子快速记账。</div>
          <div class="btn-row">
            <button class="btn btn-primary" data-action="open-add">立即记一笔</button>
            ${state.transactions.length === 0 ? '<button class="btn btn-secondary" data-action="load-demo">加载示例</button>' : ''}
          </div>
        </div>`;
      return;
    }

    const groups = new Map();
    for (const tx of list) {
      if (!groups.has(tx.date)) groups.set(tx.date, []);
      groups.get(tx.date).push(tx);
    }

    let html = '';
    for (const [dateStr, items] of groups) {
      const daySpend = items.filter((t) => t.kind !== 'topup' && t.kind !== 'save').reduce((s, t) => s + t.amount, 0);
      const rows = items.map((tx) => {
        const meta = slotMeta(tx.slot, tx.kind);
        const isPos = tx.kind === 'topup' || tx.kind === 'save';
        return `
          <div class="tx-item" data-tx-id="${escHtml(tx.id)}">
            <div class="cat-badge" style="background:${meta.color}22;color:${meta.color};font-weight:700;font-size:13px">
              ${escHtml(meta.name.slice(0, 2))}
            </div>
            <div class="tx-meta">
              <div class="tx-title">${escHtml(meta.name)}</div>
              ${tx.note ? `<div class="tx-note">${escHtml(tx.note)}</div>` : ''}
            </div>
            <div class="tx-right">
              <div class="tx-amount ${isPos ? 'income' : 'expense'} num">${tx.kind === 'topup' ? '+' : tx.kind === 'save' ? '存 ' : '-'}${formatMoney(tx.amount)}</div>
            </div>
          </div>`;
      }).join('');

      html += `
        <div class="day-group">
          <div class="day-header">
            <span class="day-date">${Number(dateStr.slice(5, 7))}月${Number(dateStr.slice(8, 10))}日${dateStr === todayStr(0) ? ' · 今天' : ''}</span>
            <span class="num">${daySpend > 0 ? '花销 ' + formatMoney(daySpend) : ''}</span>
          </div>
          ${rows}
        </div>`;
    }
    document.getElementById('listContent').innerHTML = html;
  }

  function renderChartsTab() {
    const plan = computeCyclePlan(state.transactions, ui.cycleKey, state.settings);
    const txs = state.transactions.filter((tx) => tx.date >= plan.startDate && tx.date <= plan.endDate && tx.kind !== 'topup' && tx.kind !== 'save');
    const total = plan.dailySpent;

    const bySlot = new Map();
    for (const tx of txs) {
      bySlot.set(tx.slot, (bySlot.get(tx.slot) || 0) + tx.amount);
    }
    const ranked = [...bySlot.entries()]
      .map(([id, amt]) => ({ id, amount: roundMoney(amt), meta: slotMeta(id, 'spend') }))
      .sort((a, b) => b.amount - a.amount);

    let donutHtml = '<div class="empty-desc" style="text-align:center;margin:20px 0">本账期暂无日常支出</div>';
    if (ranked.length) {
      const r = 72;
      const circ = 2 * Math.PI * r;
      let offset = 0;
      const arcs = ranked.map((item) => {
        const len = total > 0 ? (item.amount / total) * circ : 0;
        const active = ui.selectedSliceId === item.id;
        const s = `<circle cx="96" cy="96" r="${r}" fill="none" stroke="${item.meta.color}" stroke-width="${active ? 28 : 22}" stroke-dasharray="${Math.max(0, len - 2)} ${circ}" stroke-dashoffset="${-offset}" data-slice-id="${escHtml(item.id)}" style="cursor:pointer"/>`;
        offset += len;
        return s;
      }).join('');

      const activeItem = ranked.find((x) => x.id === ui.selectedSliceId);
      const barsHtml = ranked.map((item) => {
        const pct = total > 0 ? ((item.amount / total) * 100).toFixed(1) : '0.0';
        return `
          <div class="rank-item" data-slice-id="${escHtml(item.id)}">
            <div style="width:10px;height:10px;border-radius:50%;background:${item.meta.color};flex-shrink:0"></div>
            <div style="flex:1;min-width:0">
              <div style="display:flex;justify-content:space-between;font-size:13px;font-weight:600">
                <span>${escHtml(item.meta.name)} <span style="color:var(--text-3)">${pct}%</span></span>
                <span class="num">${formatMoney(item.amount)}</span>
              </div>
              <div class="rank-bar-bg"><div class="rank-bar-fill" style="width:${pct}%;background:${item.meta.color}"></div></div>
            </div>
          </div>`;
      }).join('');

      donutHtml = `
        <div class="donut-wrap">
          <div class="donut-svg-box">
            <svg width="192" height="192" viewBox="0 0 192 192" style="transform:rotate(-90deg)">
              <circle cx="96" cy="96" r="${r}" fill="none" stroke="var(--surface-3)" stroke-width="22"/>
              ${arcs}
            </svg>
            <div class="donut-center">
              <div style="font-size:12px;color:var(--text-2)">${activeItem ? escHtml(activeItem.meta.name) : '日常总支出'}</div>
              <div class="num" style="font-size:18px;font-weight:700;margin:2px 0">${formatMoney(activeItem ? activeItem.amount : total)}</div>
              <div style="font-size:11px;color:var(--text-3)">${activeItem && total > 0 ? ((activeItem.amount / total) * 100).toFixed(1) + '%' : `${txs.length} 笔`}</div>
            </div>
          </div>
          <div style="width:100%">${barsHtml}</div>
        </div>`;
    }

    const maxVal = Math.max(1, ...plan.days.map((d) => d.dailyTotal));
    const w = 360;
    const h = 132;
    const chartH = 100;
    const step = w / plan.days.length;
    const barW = Math.max(4, step * 0.62);
    const barsSvg = plan.days.map((d, i) => {
      const val = d.dailyTotal;
      const bh = val > 0 ? Math.max(4, (val / maxVal) * chartH) : 2;
      const x = i * step + (step - barW) / 2;
      const y = chartH - bh + 8;
      const lbl = (i === 0 || (i + 1) % 5 === 0 || i === plan.totalDays - 1) ? String(Number(d.date.slice(8, 10))) : '';
      return `
        <g>
          <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="2.5" fill="${val > 0 ? 'var(--accent)' : 'var(--surface-3)'}"/>
          ${lbl ? `<text x="${(i * step + step / 2).toFixed(1)}" y="${h - 4}" text-anchor="middle" font-size="10" fill="var(--text-3)">${lbl}</text>` : ''}
        </g>`;
    }).join('');

    document.getElementById('chartsContent').innerHTML = `
      <div class="kpi-grid">
        <div class="kpi-tile"><div class="kpi-label">日常已花 / ¥${plan.dailyTotalBudget}</div><div class="kpi-val num">${formatMoney(plan.dailySpent)}</div></div>
        <div class="kpi-tile"><div class="kpi-label">日常剩余</div><div class="kpi-val num" style="color:${plan.dailyRemaining < 0 ? 'var(--expense)' : 'var(--income)'}">${formatMoney(plan.dailyRemaining)}</div></div>
        <div class="kpi-tile"><div class="kpi-label">吃饭（早+中+晚）</div><div class="kpi-val num">${formatMoney(plan.foodSpent)}</div></div>
        <div class="kpi-tile"><div class="kpi-label">玩乐花销</div><div class="kpi-val num" style="color:var(--amber)">${formatMoney(plan.playSpent)}</div></div>
      </div>
      <div class="card">${donutHtml}</div>
      <div class="card">
        <div class="trend-tooltip">
          <span>本期每日花销（${formatShortMD(plan.startDate)}–${formatShortMD(plan.endDate)}）</span>
          <span class="num">单日峰值 ${formatMoney(total === 0 ? 0 : maxVal)}</span>
        </div>
        <svg viewBox="0 0 ${w} ${h}" width="100%" style="display:block;overflow:visible">${barsSvg}</svg>
      </div>`;
  }

  function renderSettingsTab() {
    const accents = [
      { id: 'blue', color: '#4f8cff' },
      { id: 'green', color: '#3fb96f' },
      { id: 'amber', color: '#e0a13c' },
      { id: 'violet', color: '#8b5cf6' }
    ];
    const swatchHtml = accents.map((a) =>
      `<button class="swatch ${state.settings.accent === a.id ? 'active' : ''}" style="background:${a.color}" data-accent="${a.id}" aria-label="${a.id}"></button>`
    ).join('');

    const dailyBase = Math.max(0, roundMoney((state.settings.totalAllowance || 1500) - (state.settings.bankSavings || 500)));
    const sDay = clampStartDay(state.settings.cycleStartDay ?? 5);

    document.getElementById('settingsContent').innerHTML = `
      <div class="card">
        <div style="font-weight:700;margin-bottom:12px">账期与资金分配设置</div>
        <div style="margin-bottom:12px">
          <div style="font-size:12.5px;color:var(--text-2);margin-bottom:6px">每月发钱 / 账期起始日（1–28 号，默认 5 号 = 本月5号至下月4号）</div>
          <input id="cycleStartInp" class="input-field num" type="number" min="1" max="28" step="1" value="${sDay}"/>
        </div>
        <div style="margin-bottom:12px">
          <div style="font-size:12.5px;color:var(--text-2);margin-bottom:6px">每期固定总额（元）</div>
          <input id="totalAllowanceInp" class="input-field num" type="number" min="0" step="50" value="${state.settings.totalAllowance}"/>
        </div>
        <div style="margin-bottom:10px">
          <div style="font-size:12.5px;color:var(--text-2);margin-bottom:6px">每期固定存银行卡（元）</div>
          <input id="bankSavingsInp" class="input-field num" type="number" min="0" step="50" value="${state.settings.bankSavings}"/>
        </div>
        <div style="font-size:12.5px;color:var(--accent);margin-bottom:12px">→ 每期日常可用（吃饭+玩乐+其他）：<b class="num">${formatMoney(dailyBase)}</b></div>
        <button class="btn btn-primary btn-block" data-action="save-budgets">保存预算与账期设置</button>
      </div>

      <div class="card">
        <div style="font-weight:700;margin-bottom:10px">外观与主题</div>
        <div class="row-item">
          <span>深浅模式</span>
          <div class="seg" style="width:190px">
            <button class="seg-btn ${state.settings.theme === 'dark' ? 'active' : ''}" data-theme-set="dark">深色</button>
            <button class="seg-btn ${state.settings.theme === 'light' ? 'active' : ''}" data-theme-set="light">浅色</button>
            <button class="seg-btn ${state.settings.theme === 'auto' ? 'active' : ''}" data-theme-set="auto">自动</button>
          </div>
        </div>
        <div class="row-item">
          <span>强调色</span>
          <div class="swatch-row">${swatchHtml}</div>
        </div>
      </div>

      <div class="card">
        <div style="font-weight:700;margin-bottom:4px">数据备份与恢复</div>
        <div style="font-size:12px;color:var(--text-2);margin-bottom:12px">当前共保存 ${state.transactions.length} 条记录（存在本机浏览器）。</div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
          <button class="btn btn-secondary" data-action="export-json">导出 JSON 备份</button>
          <button class="btn btn-secondary" data-action="export-csv">导出 CSV 表格</button>
          <button class="btn btn-secondary" data-action="import-json">导入恢复备份</button>
          <button class="btn btn-secondary" data-action="load-demo">加载示例账单</button>
        </div>
        <input id="importFileInput" type="file" accept=".json,application/json" style="display:none"/>
      </div>

      <div class="card">
        <button class="btn btn-danger btn-block" data-action="clear-all">清空全部账单记录</button>
      </div>`;
  }

  function renderAll() {
    applyTheme();
    renderHeader();
    document.querySelectorAll('.tab-panel').forEach((el) => {
      el.classList.toggle('active', el.id === `panel-${ui.tab}`);
    });
    document.querySelectorAll('.mode[data-tab]').forEach((el) => {
      el.classList.toggle('on', el.dataset.tab === ui.tab);
    });
    if (ui.tab === 'table') renderTableTab();
    else if (ui.tab === 'list') renderListTab();
    else if (ui.tab === 'charts') renderChartsTab();
    else if (ui.tab === 'settings') renderSettingsTab();
  }

  // --- Entry Sheet ---
  function openEntrySheet(opts) {
    const o = opts || {};
    if (o.tx) {
      ui.editingId = o.tx.id;
      ui.entryKind = o.tx.kind || 'spend';
      ui.entrySlot = o.tx.slot || 'breakfast';
      ui.entryDate = o.tx.date;
      ui.entryExpr = String(o.tx.amount);
      ui.entryNote = o.tx.note || '';
    } else {
      ui.editingId = null;
      ui.entryKind = o.kind || 'spend';
      ui.entrySlot = o.slot || 'breakfast';
      ui.entryDate = o.date || todayStr(0);
      ui.entryExpr = '0';
      ui.entryNote = '';
    }
    renderEntrySheet();
    document.getElementById('entryBackdrop').classList.add('open');
  }

  function closeEntrySheet() {
    document.getElementById('entryBackdrop').classList.remove('open');
  }

  function renderEntrySheet() {
    document.querySelectorAll('#entryKindSeg .seg-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.entryKind === ui.entryKind);
    });
    document.getElementById('entryDeleteBtn').style.display = ui.editingId ? 'inline-flex' : 'none';

    const body = document.getElementById('entryBody');
    if (ui.entryKind === 'topup') {
      body.innerHTML = `<div style="font-size:13px;color:var(--text-2)">记录退款、红包或兼职补贴，会增加本账期「日常可用」总额与后续每日预期。</div>`;
    } else if (ui.entryKind === 'save') {
      body.innerHTML = `<div style="font-size:13px;color:var(--text-2)">记录本账期除固定 ¥${state.settings.bankSavings} 外额外转入银行卡的存款。</div>`;
    } else {
      const existingSameCell = !ui.editingId
        ? state.transactions.filter((t) => t.date === ui.entryDate && t.kind === 'spend' && t.slot === ui.entrySlot)
        : [];
      const existingHtml = existingSameCell.length ? `
        <div class="same-cell-list">
          <div style="font-size:11.5px;color:var(--text-2);margin-bottom:6px">当天该格已有记录（点击可修改）：</div>
          <div style="display:flex;flex-wrap:wrap;gap:6px">
            ${existingSameCell.map((t) => `<button class="chip-mini" data-edit-existing="${escHtml(t.id)}">${formatMoney(t.amount)}${t.note ? ' · ' + escHtml(t.note) : ''}</button>`).join('')}
          </div>
        </div>` : '';

      body.innerHTML = `
        <div class="slot-row">
          ${DAILY_SLOTS.map((s) => `
            <button class="slot-pill ${s.id === ui.entrySlot ? 'on' : ''}" data-pick-slot="${s.id}">
              <span style="width:8px;height:8px;border-radius:50%;background:${s.color};display:inline-block"></span>
              ${escHtml(s.name)}
            </button>`).join('')}
        </div>
        ${existingHtml}`;
    }

    document.getElementById('entryDateInput').value = ui.entryDate;
    document.getElementById('entryDateText').textContent =
      ui.entryDate === todayStr(0) ? '今天' : ui.entryDate === todayStr(-1) ? '昨天' : ui.entryDate.slice(5);
    document.getElementById('entryNoteInput').value = ui.entryNote;
    updateExprDisplay();
  }

  function updateExprDisplay() {
    document.getElementById('exprDisplay').textContent = ui.entryExpr || '0';
    const res = evaluateExpr(ui.entryExpr);
    const hasOp = /[+-]/.test(ui.entryExpr.slice(1));
    document.getElementById('exprPreview').textContent = hasOp && res.valid ? `= ${formatMoney(res.value)}` : '';
    document.getElementById('keySaveBtn').textContent = ui.editingId ? '保存' : '完成';
  }

  function handleKey(k) {
    haptic();
    let e = ui.entryExpr || '0';
    if (k === 'back') {
      ui.entryExpr = e.length > 1 ? e.slice(0, -1) : '0';
      updateExprDisplay();
      return;
    }
    if (k === '+' || k === '-') {
      ui.entryExpr = /[+-]$/.test(e) ? e.slice(0, -1) + k : e + k;
      updateExprDisplay();
      return;
    }
    if (k === '.') {
      const seg = e.split(/[+-]/).pop();
      if (seg.includes('.')) return;
      ui.entryExpr = e + (seg === '' ? '0.' : '.');
      updateExprDisplay();
      return;
    }
    const parts = e.split(/([+-])/);
    const last = parts[parts.length - 1];
    if (last.includes('.') && last.split('.')[1].length >= 2) return;
    if (e === '0') e = k;
    else if (last === '0') e = e.slice(0, -1) + k;
    else if (e.length < 18) e += k;
    ui.entryExpr = e;
    updateExprDisplay();
  }

  function commitEntry(keepOpen) {
    const res = evaluateExpr(ui.entryExpr);
    if (!res.valid || res.value <= 0) {
      showToast('请输入大于 0 的金额');
      return;
    }
    const note = document.getElementById('entryNoteInput').value.trim();
    const record = {
      id: ui.editingId || ('tx_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)),
      kind: ui.entryKind,
      slot: ui.entryKind === 'spend' ? ui.entrySlot : ui.entryKind,
      amount: res.value,
      date: ui.entryDate || todayStr(0),
      note,
      createdAt: ui.editingId
        ? (state.transactions.find((t) => t.id === ui.editingId)?.createdAt || Date.now())
        : Date.now()
    };

    if (ui.editingId) {
      const idx = state.transactions.findIndex((t) => t.id === ui.editingId);
      if (idx >= 0) state.transactions[idx] = record;
    } else {
      state.transactions.push(record);
    }

    ui.cycleKey = getCycleKeyForDate(record.date, state.settings.cycleStartDay);
    saveState();
    renderAll();

    if (keepOpen && !ui.editingId) {
      ui.entryExpr = '0';
      ui.entryNote = '';
      renderEntrySheet();
      showToast('已记一笔，继续下一笔');
    } else {
      closeEntrySheet();
      showToast(ui.editingId ? '已更新记录' : '已记一笔');
    }
  }

  function deleteTxById(id) {
    const idx = state.transactions.findIndex((t) => t.id === id);
    if (idx < 0) return;
    const [removed] = state.transactions.splice(idx, 1);
    ui.lastDeleted = { item: removed, idx };
    saveState();
    closeEntrySheet();
    renderAll();
    showToast('已删除一条记录', '撤销', () => {
      if (!ui.lastDeleted) return;
      state.transactions.splice(ui.lastDeleted.idx, 0, ui.lastDeleted.item);
      ui.lastDeleted = null;
      saveState();
      renderAll();
      showToast('已恢复记录');
    });
  }

  function loadDemoData() {
    const curCycle = getCycleKeyForDate(todayStr(0), state.settings.cycleStartDay);
    const { startDate } = getCycleDates(curCycle, state.settings.cycleStartDay);
    const pickDate = (offset) => {
      const d = todayStr(-offset);
      return d < startDate ? startDate : d;
    };
    const samples = [
      { kind: 'spend', slot: 'breakfast', amount: 6, date: pickDate(0), note: '豆浆油条' },
      { kind: 'spend', slot: 'lunch', amount: 15, date: pickDate(0), note: '食堂套餐' },
      { kind: 'spend', slot: 'breakfast', amount: 7.5, date: pickDate(1), note: '鸡蛋灌饼' },
      { kind: 'spend', slot: 'lunch', amount: 16, date: pickDate(1), note: '拌饭' },
      { kind: 'spend', slot: 'dinner', amount: 14, date: pickDate(1), note: '面条' },
      { kind: 'spend', slot: 'play', amount: 28, date: pickDate(1), note: '奶茶甜品' },
      { kind: 'spend', slot: 'breakfast', amount: 5, date: pickDate(2), note: '面包牛奶' },
      { kind: 'spend', slot: 'lunch', amount: 17, date: pickDate(2), note: '鸡排饭' },
      { kind: 'spend', slot: 'dinner', amount: 13, date: pickDate(2), note: '饺子' },
      { kind: 'spend', slot: 'other', amount: 12, date: pickDate(2), note: '纸巾日用品' }
    ];
    for (const s of samples) {
      state.transactions.push({
        id: 'tx_demo_' + Math.random().toString(36).slice(2, 8),
        ...s,
        createdAt: Date.now() - Math.floor(Math.random() * 100000)
      });
    }
    ui.cycleKey = curCycle;
    saveState();
    renderAll();
    showToast('已加载示例账单');
  }

  function downloadBlob(content, filename, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function copyToClipboard(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(() => true).catch(() => fallbackCopy(text));
    }
    return Promise.resolve(fallbackCopy(text));
  }

  function fallbackCopy(text) {
    const ta = document.getElementById('backupTextarea');
    if (!ta) return false;
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, text.length);
    try {
      return document.execCommand('copy');
    } catch (_) {
      return false;
    }
  }

  function applyImportedJsonText(rawText) {
    try {
      const data = JSON.parse(String(rawText || '').trim());
      if (!Array.isArray(data.transactions)) throw new Error('invalid');
      state = Object.assign(defaultState(), data);
      ui.cycleKey = getCycleKeyForDate(todayStr(0), state.settings.cycleStartDay);
      saveState();
      closeBackupModal();
      renderAll();
      showToast(`已恢复 ${state.transactions.length} 条记录`);
      return true;
    } catch (_) {
      showToast('备份内容格式无效，请确认粘贴完整 JSON');
      return false;
    }
  }

  function ensureBackupModal() {
    let backdrop = document.getElementById('backupBackdrop');
    if (backdrop) return backdrop;
    backdrop = document.createElement('div');
    backdrop.className = 'sheet-backdrop';
    backdrop.id = 'backupBackdrop';
    backdrop.innerHTML = `
      <div class="sheet" style="max-height:84dvh">
        <div class="sheet-header">
          <button class="icon-btn" id="backupCloseBtn" aria-label="关闭">✕</button>
          <div id="backupTitle" style="font-weight:700;font-size:15px;flex:1;text-align:center">数据备份</div>
          <div style="width:34px"></div>
        </div>
        <div class="sheet-body">
          <div id="backupHint" style="font-size:12.5px;color:var(--text-2);margin-bottom:8px"></div>
          <textarea id="backupTextarea" class="backup-textarea" style="width:100%;min-height:180px;padding:10px;border-radius:10px;border:1px solid var(--border);background:var(--bg);color:var(--text);font-size:12px" spellcheck="false"></textarea>
          <div id="backupActions" style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:10px"></div>
        </div>
      </div>`;
    document.body.appendChild(backdrop);
    backdrop.onclick = (e) => { if (e.target === backdrop) closeBackupModal(); };
    document.getElementById('backupCloseBtn').onclick = closeBackupModal;
    return backdrop;
  }

  function openBackupModal(mode) {
    ensureBackupModal();
    const titleEl = document.getElementById('backupTitle');
    const hintEl = document.getElementById('backupHint');
    const ta = document.getElementById('backupTextarea');
    const actEl = document.getElementById('backupActions');

    if (mode === 'json' || mode === 'csv') {
      const isCsv = mode === 'csv';
      const content = isCsv ? toCsv(state.transactions) : JSON.stringify(state, null, 2);
      const filename = `pocket-ledger-${todayStr(0)}.${isCsv ? 'csv' : 'json'}`;
      const mime = isCsv ? 'text/csv;charset=utf-8' : 'application/json';

      titleEl.textContent = isCsv ? '导出 CSV 表格' : '导出 JSON 备份';
      hintEl.textContent = '在手机 App 内建议点「一键复制」，粘贴到微信文件传输助手或备忘录保存；电脑浏览器可直接下载文件。';
      ta.readOnly = true;
      ta.value = content;
      ta.placeholder = '';
      actEl.innerHTML = `
        <button class="btn btn-primary" id="bkCopyBtn">一键复制内容</button>
        <button class="btn btn-secondary" id="bkShareBtn">${navigator.share ? '分享保存' : '下载文件'}</button>`;

      document.getElementById('bkCopyBtn').onclick = () => {
        copyToClipboard(content).then((ok) => showToast(ok ? '已复制到剪贴板，快去粘贴保存吧' : '请长按文本框全选复制'));
      };
      document.getElementById('bkShareBtn').onclick = () => {
        if (navigator.share) {
          navigator.share({ title: filename, text: content }).catch(() => {
            downloadBlob(content, filename, mime);
          });
        } else {
          downloadBlob(content, filename, mime);
          showToast('已触发文件下载');
        }
      };
    } else {
      titleEl.textContent = '导入恢复备份';
      hintEl.textContent = '把之前复制的 JSON 备份文本粘贴到下方，点「确认恢复」即可；也支持从本地选择 .json 文件。';
      ta.readOnly = false;
      ta.value = '';
      ta.placeholder = '在此粘贴 JSON 备份文本…';
      actEl.innerHTML = `
        <button class="btn btn-primary" id="bkRestoreBtn">确认恢复</button>
        <button class="btn btn-secondary" id="bkFileBtn">选择 .json 文件</button>`;

      document.getElementById('bkRestoreBtn').onclick = () => {
        applyImportedJsonText(ta.value);
      };
      document.getElementById('bkFileBtn').onclick = () => {
        const inp = document.getElementById('importFileInput');
        inp.onchange = (ev) => {
          const file = ev.target.files?.[0];
          if (!file) return;
          const reader = new FileReader();
          reader.onload = () => applyImportedJsonText(reader.result);
          reader.readAsText(file);
        };
        inp.click();
      };
    }
    document.getElementById('backupBackdrop').classList.add('open');
  }

  function closeBackupModal() {
    document.getElementById('backupBackdrop').classList.remove('open');
  }

  function bindEvents() {
    document.getElementById('prevMonthBtn').onclick = () => {
      ui.cycleKey = shiftMonth(ui.cycleKey, -1);
      ui.selectedSliceId = null;
      renderAll();
    };
    document.getElementById('nextMonthBtn').onclick = () => {
      ui.cycleKey = shiftMonth(ui.cycleKey, 1);
      ui.selectedSliceId = null;
      renderAll();
    };

    document.querySelectorAll('.mode[data-tab]').forEach((btn) => {
      btn.onclick = () => {
        haptic();
        ui.tab = btn.dataset.tab;
        renderAll();
      };
    });

    document.getElementById('fabAddBtn').onclick = () => {
      haptic();
      openEntrySheet({ kind: 'spend', slot: 'breakfast', date: todayStr(0) });
    };

    document.getElementById('searchInput').oninput = (e) => {
      ui.searchQuery = e.target.value;
      renderListTab();
    };

    document.querySelectorAll('[data-list-slot]').forEach((chip) => {
      chip.onclick = () => {
        ui.listSlotFilter = chip.dataset.listSlot;
        document.querySelectorAll('[data-list-slot]').forEach((c) => c.classList.toggle('active', c === chip));
        renderListTab();
      };
    });

    // Backup Modal (safe if index.html is older)
    const bkBackdrop = document.getElementById('backupBackdrop');
    if (bkBackdrop) {
      bkBackdrop.onclick = (e) => {
        if (e.target.id === 'backupBackdrop') closeBackupModal();
      };
    }
    const bkClose = document.getElementById('backupCloseBtn');
    if (bkClose) bkClose.onclick = closeBackupModal;

    // Entry Sheet
    document.getElementById('entryBackdrop').onclick = (e) => {
      if (e.target.id === 'entryBackdrop') closeEntrySheet();
    };
    document.getElementById('entryCloseBtn').onclick = closeEntrySheet;
    document.getElementById('entryDeleteBtn').onclick = () => {
      if (ui.editingId) deleteTxById(ui.editingId);
    };
    document.querySelectorAll('#entryKindSeg .seg-btn').forEach((btn) => {
      btn.onclick = () => {
        ui.entryKind = btn.dataset.entryKind;
        renderEntrySheet();
      };
    });
    document.getElementById('entryBody').onclick = (e) => {
      const slotBtn = e.target.closest('[data-pick-slot]');
      if (slotBtn) {
        haptic();
        ui.entrySlot = slotBtn.dataset.pickSlot;
        renderEntrySheet();
        return;
      }
      const editExisting = e.target.closest('[data-edit-existing]');
      if (editExisting) {
        const tx = state.transactions.find((t) => t.id === editExisting.dataset.editExisting);
        if (tx) openEntrySheet({ tx });
      }
    };
    document.getElementById('entryDateInput').onchange = (e) => {
      ui.entryDate = e.target.value || todayStr(0);
      renderEntrySheet();
    };
    document.getElementById('keypad').onclick = (e) => {
      const btn = e.target.closest('[data-key]');
      if (!btn) return;
      const k = btn.dataset.key;
      if (k === 'save') commitEntry(false);
      else if (k === 'save-next') commitEntry(true);
      else handleKey(k);
    };

    // Viewport delegations
    document.getElementById('viewport').onclick = (e) => {
      const cellEl = e.target.closest('[data-cell-date]');
      if (cellEl) {
        haptic();
        openEntrySheet({
          kind: 'spend',
          slot: cellEl.dataset.cellSlot,
          date: cellEl.dataset.cellDate
        });
        return;
      }
      const txEl = e.target.closest('[data-tx-id]');
      if (txEl) {
        const tx = state.transactions.find((t) => t.id === txEl.dataset.txId);
        if (tx) openEntrySheet({ tx });
        return;
      }
      const sliceEl = e.target.closest('[data-slice-id]');
      if (sliceEl) {
        const id = sliceEl.dataset.sliceId;
        ui.selectedSliceId = ui.selectedSliceId === id ? null : id;
        renderChartsTab();
        return;
      }
      const themeBtn = e.target.closest('[data-theme-set]');
      if (themeBtn) {
        state.settings.theme = themeBtn.dataset.themeSet;
        saveState();
        renderAll();
        return;
      }
      const accentBtn = e.target.closest('[data-accent]');
      if (accentBtn) {
        state.settings.accent = accentBtn.dataset.accent;
        saveState();
        renderAll();
        return;
      }
      const actEl = e.target.closest('[data-action]');
      if (!actEl) return;
      const action = actEl.dataset.action;
      if (action === 'open-add') openEntrySheet({ kind: 'spend', date: todayStr(0) });
      else if (action === 'load-demo') loadDemoData();
      else if (action === 'toggle-all-days') {
        state.settings.showAllDays = !state.settings.showAllDays;
        saveState();
        renderTableTab();
      } else if (action === 'save-budgets') {
        const sDay = clampStartDay(document.getElementById('cycleStartInp').value);
        const tot = Number(document.getElementById('totalAllowanceInp').value);
        const sav = Number(document.getElementById('bankSavingsInp').value);
        state.settings.cycleStartDay = sDay;
        state.settings.totalAllowance = Number.isFinite(tot) && tot >= 0 ? roundMoney(tot) : 1500;
        state.settings.bankSavings = Number.isFinite(sav) && sav >= 0 ? roundMoney(sav) : 500;
        ui.cycleKey = getCycleKeyForDate(todayStr(0), sDay);
        saveState();
        renderAll();
        showToast('预算与账期设置已保存');
      } else if (action === 'export-json') {
        openBackupModal('json');
      } else if (action === 'export-csv') {
        openBackupModal('csv');
      } else if (action === 'import-json') {
        openBackupModal('import');
      } else if (action === 'clear-all') {
        if (confirm('确定要清空所有账单记录吗？建议先导出 JSON 备份。')) {
          state.transactions = [];
          saveState();
          renderAll();
          showToast('已清空所有账单');
        }
      }
    };
  }

  function registerSw() {
    if (window.Capacitor) return;
    if ('serviceWorker' in navigator && location.protocol !== 'file:') {
      navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' })
        .then((reg) => reg.update())
        .catch(() => {});
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    bindEvents();
    renderAll();
    registerSw();
  });
})();
