/* =====================================================================
 * 日历记事功能（移植自 orderschedule 应用）
 * 数据存储：localStorage['calendarNotes']
 * 数据格式：{ "YYYY-MM-DD": [{ content, completed, source?, orderNo? }] }
 * 与 orderschedule 同源共享同一个 localStorage 键，两应用数据互通。
 * ===================================================================== */
(function () {
    'use strict';

    /* ==================== 注入样式（作用域限定在 #calendarTab） ==================== */
    var CSS = `
#calendarTab .cal-three-column {
    display: flex;
    gap: 0;
    justify-content: flex-start;
    align-items: stretch;
    border: 1px solid #e5e7eb;
    border-radius: 10px;
    overflow: hidden;
    min-height: 360px;
    background: #fff;
}
#calendarTab .cal-column {
    flex: 0 0 280px;
    background: #f8f9fa;
    padding: 15px;
    border-right: 1px solid #e5e7eb;
}
#calendarTab .cal-input-column {
    flex: 0 0 300px;
    background: #f8f9fa;
    padding: 15px;
    border-right: 1px solid #e5e7eb;
}
#calendarTab .cal-list-column {
    flex: 1;
    min-width: 300px;
    background: #ffffff;
    padding: 15px;
}
#calendarTab .calendar-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 15px;
    font-size: 17px;
    font-weight: bold;
    color: #2563eb;
}
#calendarTab .calendar-nav-btn {
    background: #2563eb;
    color: white;
    border: none;
    padding: 6px 14px;
    border-radius: 5px;
    cursor: pointer;
    font-size: 14px;
}
#calendarTab .calendar-nav-btn:hover { background: #1d4ed8; }
#calendarTab .calendar-grid,
#calendarTab .calendar-days {
    display: grid;
    grid-template-columns: repeat(7, 1fr);
    gap: 4px;
}
#calendarTab .calendar-weekday {
    text-align: center;
    padding: 8px 0;
    font-weight: bold;
    color: #6b7280;
    background: #f0f2f5;
    border-radius: 5px;
    font-size: 13px;
}
#calendarTab .calendar-day {
    text-align: center;
    padding: 9px 0;
    border-radius: 5px;
    cursor: pointer;
    transition: all 0.2s;
    min-height: 38px;
    position: relative;
    font-size: 13px;
}
#calendarTab .calendar-day:hover { background: #dbeafe; }
#calendarTab .calendar-day.selected { background: #2563eb; color: white; }
#calendarTab .calendar-day.today { border: 2px solid #2563eb; }
#calendarTab .calendar-day.has-note::after {
    content: attr(data-count);
    position: absolute;
    bottom: 1px;
    left: 50%;
    transform: translateX(-50%);
    min-width: 16px;
    height: 16px;
    padding: 0 4px;
    box-sizing: border-box;
    background: #dc2626;
    color: #fff;
    border-radius: 8px;
    font-size: 10px;
    line-height: 16px;
}
#calendarTab .calendar-day.other-month { color: #ccc; background: #f9f9f9; }
#calendarTab .cal-input-column h3 {
    color: #2563eb;
    margin-bottom: 12px;
    font-size: 15px;
}
#calendarTab .note-help-text {
    background: #eff6ff;
    border-left: 3px solid #2563eb;
    padding: 10px 12px;
    margin-bottom: 15px;
    font-size: 12px;
    color: #4b5563;
    border-radius: 0 5px 5px 0;
}
#calendarTab .note-help-text ul { margin: 6px 0 0 18px; }
#calendarTab .note-help-text li { margin-bottom: 3px; }
#calendarTab .note-input-area textarea {
    width: 100%;
    padding: 10px;
    border: 1px solid #d1d5db;
    border-radius: 5px;
    resize: vertical;
    min-height: 80px;
    font-size: 14px;
    box-sizing: border-box;
}
#calendarTab .note-input-area textarea:focus {
    outline: none;
    border-color: #2563eb;
    box-shadow: 0 0 0 3px rgba(37,99,235,0.12);
}
#calendarTab .cal-btn {
    margin-top: 10px;
    margin-right: 10px;
    padding: 7px 16px;
    border: none;
    border-radius: 5px;
    cursor: pointer;
    font-size: 13px;
    color: #fff;
}
#calendarTab .cal-btn-save { background: #059669; }
#calendarTab .cal-btn-save:hover { background: #047857; }
#calendarTab .cal-btn-del { background: #dc2626; }
#calendarTab .cal-btn-del:hover { background: #b91c1c; }
#calendarTab .cal-btn:disabled { opacity: .45; cursor: not-allowed; }
#calendarTab .note-selection-hint {
    min-height: 20px;
    margin-top: 10px;
    color: #6b7280;
    font-size: 12px;
    line-height: 1.6;
}
#calendarTab .note-selection-hint.active { color: #b45309; }
#calendarTab .calendar-today-btn {
    margin-left: 8px;
    padding: 5px 10px;
    border: 1px solid #bfdbfe;
    border-radius: 5px;
    background: #eff6ff;
    color: #2563eb;
    cursor: pointer;
    font-size: 12px;
}
#calendarTab .cal-list-column h3 {
    color: #2563eb;
    margin-bottom: 12px;
    font-size: 16px;
}
#calendarTab .search-box-container { margin-bottom: 12px; }
#calendarTab .search-input {
    width: 100%;
    padding: 9px 14px;
    border: 1px solid #d1d5db;
    border-radius: 8px;
    font-size: 14px;
    background: #f9fafb;
    transition: all 0.3s ease;
    box-sizing: border-box;
}
#calendarTab .search-input:focus {
    outline: none;
    border-color: #2563eb;
    background: #ffffff;
    box-shadow: 0 0 0 3px rgba(37,99,235,0.1);
}
#calendarTab .notes-list {
    max-height: 420px;
    overflow-y: auto;
}
#calendarTab .note-item {
    display: flex;
    align-items: flex-start;
    gap: 9px;
    background: #f9fafb;
    padding: 10px 12px;
    border-radius: 5px;
    margin-bottom: 8px;
    border-left: 3px solid #2563eb;
    cursor: pointer;
    transition: all 0.2s;
    font-size: 13px;
}
#calendarTab .note-item-content { flex: 1; min-width: 0; word-break: break-word; white-space: pre-wrap; }
#calendarTab .note-check { flex: 0 0 auto; margin: 2px 0 0; cursor: pointer; }
#calendarTab .note-item:hover { background: #eff6ff; }
#calendarTab .note-item.completed {
    text-decoration: line-through;
    color: #9ca3af;
    border-left-color: #d1d5db;
    background: #f9f9f9;
}
#calendarTab .note-item.selected {
    border-left-color: #dc2626;
    background: #fef3c7;
}
#calendarTab .note-item .note-date-tag {
    font-size: 12px;
    color: #9ca3af;
    margin-right: 8px;
}
#calendarTab .note-empty { color: #9ca3af; font-size: 13px; padding: 12px 0; }
#calendarTab .cal-all-notes {
    margin-top: 16px;
    border: 1px solid #e5e7eb;
    border-radius: 10px;
    background: #fff;
    overflow: hidden;
}
#calendarTab .cal-all-notes-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
    padding: 14px 16px;
    border-bottom: 1px solid #e5e7eb;
    background: #f8fafc;
}
#calendarTab .cal-all-notes-header h3 { margin: 0 0 4px; color: #1f2937; font-size: 16px; }
#calendarTab .cal-all-count { color: #6b7280; font-size: 12px; }
#calendarTab .cal-all-tools { display: flex; gap: 8px; align-items: center; }
#calendarTab .cal-all-tools .search-input { width: 240px; padding: 7px 10px; }
#calendarTab .cal-all-status {
    height: 34px;
    padding: 0 8px;
    border: 1px solid #d1d5db;
    border-radius: 7px;
    background: #fff;
    color: #374151;
}
#calendarTab .cal-all-table-wrap { max-height: 460px; overflow: auto; }
#calendarTab .cal-all-table { width: 100%; border-collapse: collapse; table-layout: fixed; }
#calendarTab .cal-all-table th {
    position: sticky;
    top: 0;
    z-index: 2;
    padding: 10px 12px;
    background: #f8fafc;
    color: #4b5563;
    border-bottom: 1px solid #e5e7eb;
    text-align: left;
    font-size: 12px;
}
#calendarTab .cal-all-table td {
    padding: 10px 12px;
    border-bottom: 1px solid #f0f1f3;
    color: #374151;
    font-size: 13px;
    vertical-align: top;
}
#calendarTab .cal-all-table tbody tr:hover td { background: #f8fbff; }
#calendarTab .cal-all-table tbody tr.selected td { background: #fffbeb; }
#calendarTab .cal-all-table .all-note-content { white-space: pre-wrap; word-break: break-word; }
#calendarTab .cal-all-table .completed-text { color: #9ca3af; text-decoration: line-through; }
#calendarTab .cal-status-badge, #calendarTab .cal-source-badge {
    display: inline-block;
    padding: 2px 7px;
    border-radius: 10px;
    font-size: 11px;
    white-space: nowrap;
}
#calendarTab .cal-status-pending { background: #fff7ed; color: #c2410c; }
#calendarTab .cal-status-done { background: #ecfdf5; color: #047857; }
#calendarTab .cal-source-badge { margin-top: 5px; background: #eff6ff; color: #2563eb; }
#calendarTab .cal-row-actions { display: flex; flex-wrap: wrap; gap: 5px; }
#calendarTab .cal-row-btn {
    padding: 4px 7px;
    border: 1px solid #d1d5db;
    border-radius: 4px;
    background: #fff;
    color: #374151;
    cursor: pointer;
    font-size: 12px;
    white-space: nowrap;
}
#calendarTab .cal-row-btn:hover { border-color: #2563eb; color: #2563eb; }
#calendarTab .cal-row-btn.danger:hover { border-color: #dc2626; color: #dc2626; }
#calendarTab .cal-all-empty { padding: 30px; text-align: center; color: #9ca3af; }
@media (max-width: 1100px) {
    #calendarTab .cal-three-column { flex-wrap: wrap; overflow: visible; }
    #calendarTab .cal-column, #calendarTab .cal-input-column { flex: 1 1 300px; }
    #calendarTab .cal-list-column { flex: 1 1 100%; border-top: 1px solid #e5e7eb; }
    #calendarTab .cal-all-notes-header { align-items: flex-start; flex-direction: column; }
    #calendarTab .cal-all-tools { width: 100%; }
    #calendarTab .cal-all-tools .search-input { flex: 1; width: auto; }
}
`;
    var styleEl = document.createElement('style');
    styleEl.setAttribute('data-calendar-notes', '1');
    styleEl.textContent = CSS;
    document.head.appendChild(styleEl);

    /* ==================== 状态与数据层 ==================== */
    var STORAGE_KEY = 'calendarNotes';
    var currentCalendarDate = new Date();
    var selectedCalendarDate = null;
    var selectedNoteIndex = -1;
    var selectedNoteDate = null; // 与索引共同定位，避免不同日期的同序号记事串选
    var calendarNotesCache = {};

    function getCalendarNotes() {
        try {
            var stored = localStorage.getItem(STORAGE_KEY);
            var parsed = stored ? JSON.parse(stored) : {};
            calendarNotesCache = (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
        } catch (e) {
            calendarNotesCache = {};
            console.error('读取日历记事失败:', e);
        }
        return calendarNotesCache;
    }

    function saveCalendarNotes(notes) {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(notes));
            calendarNotesCache = notes;
            return true;
        } catch (e) {
            console.error('保存日历记事失败:', e);
            calNotify('保存失败，请检查浏览器存储设置', 'error');
            return false;
        }
    }

    function calNotify(message, type) {
        if (window.pageController && typeof window.pageController.showNotification === 'function') {
            window.pageController.showNotification(message, type || 'success');
        } else {
            console.log('[日历记事]', message);
        }
    }

    function pad2(n) { return String(n).padStart(2, '0'); }
    function fmtDate(y, m, d) { return y + '-' + pad2(m) + '-' + pad2(d); }
    function todayString() {
        var d = new Date();
        return fmtDate(d.getFullYear(), d.getMonth() + 1, d.getDate());
    }
    function clearNoteSelection() {
        selectedNoteIndex = -1;
        selectedNoteDate = null;
    }
    function isNoteSelected(dateStr, index) {
        return selectedNoteDate === dateStr && selectedNoteIndex === index;
    }

    /* ==================== 日历渲染 ==================== */
    function renderCalendar() {
        var titleEl = document.getElementById('calendar-title');
        var daysEl = document.getElementById('calendar-days');
        if (!titleEl || !daysEl) return;

        var year = currentCalendarDate.getFullYear();
        var month = currentCalendarDate.getMonth();
        titleEl.textContent = year + '年 ' + (month + 1) + '月';

        var firstDay = new Date(year, month, 1);
        var totalDays = new Date(year, month + 1, 0).getDate();
        var startDay = firstDay.getDay();

        var notes = getCalendarNotes();
        var todayStr = todayString();

        var html = '';

        // 上月补格
        var prevMonthLastDay = new Date(year, month, 0).getDate();
        for (var i = startDay - 1; i >= 0; i--) {
            html += '<div class="calendar-day other-month">' + (prevMonthLastDay - i) + '</div>';
        }

        // 本月日期
        for (var day = 1; day <= totalDays; day++) {
            var dateStr = fmtDate(year, month + 1, day);
            var hasNote = notes[dateStr] && notes[dateStr].length > 0;
            var classes = 'calendar-day';
            if (hasNote) classes += ' has-note';
            if (dateStr === todayStr) classes += ' today';
            if (selectedCalendarDate === dateStr) classes += ' selected';
            var count = hasNote ? notes[dateStr].length : 0;
            html += '<div class="' + classes + '" data-count="' + count + '" title="' + dateStr + (count ? '，' + count + ' 条记事' : '') + '" onclick="CalendarNotes.selectDate(\'' + dateStr + '\')">' + day + '</div>';
        }

        // 下月补格（补满 6 行 42 格）
        var remaining = 42 - (startDay + totalDays);
        for (var d = 1; d <= remaining; d++) {
            html += '<div class="calendar-day other-month">' + d + '</div>';
        }

        daysEl.innerHTML = html;
    }

    function prevMonth() {
        currentCalendarDate.setMonth(currentCalendarDate.getMonth() - 1);
        renderCalendar();
    }

    function nextMonth() {
        currentCalendarDate.setMonth(currentCalendarDate.getMonth() + 1);
        renderCalendar();
    }

    /* ==================== 日期选择与记事列表 ==================== */
    function noteContent(note) {
        return typeof note === 'string' ? note : (note.content || '');
    }
    function noteCompleted(note) {
        return typeof note === 'string' ? false : !!note.completed;
    }

    function updateSelectionHint() {
        var hint = document.getElementById('calendar-selection-hint');
        var delBtn = document.getElementById('calendar-delete-btn');
        var hasSelection = !!selectedNoteDate && selectedNoteIndex >= 0;
        if (hint) {
            hint.textContent = hasSelection
                ? '已选中 ' + selectedNoteDate + ' 的第 ' + (selectedNoteIndex + 1) + ' 条记事，再次单击可取消选择。'
                : '单击记事可选中；勾选左侧复选框可切换完成状态。';
            hint.className = 'note-selection-hint' + (hasSelection ? ' active' : '');
        }
        if (delBtn) delBtn.disabled = !hasSelection;
    }

    function noteItemHtml(note, dateStr, index) {
        var completed = noteCompleted(note);
        var cls = 'note-item' + (completed ? ' completed' : '') + (isNoteSelected(dateStr, index) ? ' selected' : '');
        var content = noteContent(note);
        return '<div class="' + cls + '" onclick="CalendarNotes.handleClick(\'' + dateStr + '\',' + index + ')">' +
            '<input type="checkbox" class="note-check" title="标记完成 / 取消完成"' + (completed ? ' checked' : '') +
                ' onclick="CalendarNotes.toggleCompleted(event,\'' + dateStr + '\',' + index + ')">' +
            '<span class="note-item-content" title="' + escapeHtml(content) + '">' + escapeHtml(content) + '</span></div>';
    }

    function renderDayNotes(dateStr) {
        var listEl = document.getElementById('calendar-notes-list');
        var titleEl = document.getElementById('note-date-title');
        if (!listEl || !titleEl) return;
        if (!dateStr) {
            titleEl.textContent = '选择日期查看/添加记事';
            listEl.innerHTML = '<p class="note-empty">请先在左侧选择日期</p>';
            updateSelectionHint();
            return;
        }

        var notes = getCalendarNotes();
        var dateNotes = Array.isArray(notes[dateStr]) ? notes[dateStr] : [];
        titleEl.textContent = dateStr + ' 的记事（' + dateNotes.length + ' 条）';

        var searchEl = document.getElementById('calendar-note-search');
        var keyword = searchEl ? (searchEl.value || '').toLowerCase().trim() : '';
        var html = '';
        dateNotes.forEach(function (note, index) {
            if (keyword && noteContent(note).toLowerCase().indexOf(keyword) === -1) return;
            html += noteItemHtml(note, dateStr, index);
        });
        listEl.innerHTML = html || '<p class="note-empty">' + (keyword ? '当天暂无匹配的记事' : '当天暂无记事') + '</p>';
        updateSelectionHint();
    }

    function selectDate(dateStr) {
        var changed = selectedCalendarDate !== dateStr;
        selectedCalendarDate = dateStr;
        clearNoteSelection();
        if (changed) {
            var input = document.getElementById('calendar-note-input');
            if (input) input.value = '';
        }
        renderCalendar();
        renderDayNotes(dateStr);
        renderAllNotes();
    }

    function goToday() {
        currentCalendarDate = new Date();
        selectDate(todayString());
    }

    function locateNote(dateStr, index) {
        var parts = String(dateStr).split('-').map(Number);
        if (parts.length === 3 && parts.every(function (n) { return !isNaN(n); })) {
            currentCalendarDate = new Date(parts[0], parts[1] - 1, parts[2]);
        }
        selectedCalendarDate = dateStr;
        selectedNoteDate = dateStr;
        selectedNoteIndex = index;
        renderCalendar();
        renderDayNotes(dateStr);
        renderAllNotes();
        var titleEl = document.getElementById('note-date-title');
        if (titleEl && titleEl.scrollIntoView) titleEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }

    function escapeHtml(str) {
        return String(str)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    /* 单击选中 / 再单击取消；完成状态由复选框独立控制，不再依赖双击。 */
    function handleClick(dateStr, index) {
        selectedCalendarDate = dateStr;
        if (isNoteSelected(dateStr, index)) {
            clearNoteSelection();
        } else {
            selectedNoteDate = dateStr;
            selectedNoteIndex = index;
        }
        renderDayNotes(dateStr);
        renderAllNotes();
    }

    function toggleCompleted(event, dateStr, index) {
        if (event && event.stopPropagation) event.stopPropagation();
        var notes = getCalendarNotes();
        if (!Array.isArray(notes[dateStr])) return;
        var note = notes[dateStr][index];
        if (note == null) return;
        if (typeof note === 'string') {
            notes[dateStr][index] = { content: note, completed: true };
        } else {
            note.completed = !note.completed;
        }
        if (!saveCalendarNotes(notes)) return;
        if (selectedCalendarDate) renderDayNotes(selectedCalendarDate);
        renderCalendar();
        renderAllNotes();
    }

    function saveNote() {
        if (!selectedCalendarDate) {
            calNotify('请先选择日期', 'warning');
            return;
        }
        var input = document.getElementById('calendar-note-input');
        var content = input ? input.value.trim() : '';
        if (!content) {
            calNotify('请输入记事内容', 'warning');
            return;
        }
        var notes = getCalendarNotes();
        if (!Array.isArray(notes[selectedCalendarDate])) notes[selectedCalendarDate] = [];
        notes[selectedCalendarDate].push({ content: content, completed: false });
        if (!saveCalendarNotes(notes)) return;
        input.value = '';
        clearNoteSelection();
        renderDayNotes(selectedCalendarDate);
        renderCalendar();
        renderAllNotes();
        calNotify('记事保存成功', 'success');
    }

    function deleteNote() {
        var dateStr = selectedNoteDate || selectedCalendarDate;
        if (!dateStr) {
            calNotify('请先选择日期', 'warning');
            return;
        }
        if (!selectedNoteDate || selectedNoteIndex < 0) {
            calNotify('请先单击选中要删除的记事', 'warning');
            return;
        }
        var notes = getCalendarNotes();
        var dateNotes = notes[dateStr];
        if (!Array.isArray(dateNotes) || selectedNoteIndex >= dateNotes.length) {
            clearNoteSelection();
            renderDayNotes(selectedCalendarDate);
            calNotify('该记事已不存在，列表已刷新', 'warning');
            return;
        }

        dateNotes.splice(selectedNoteIndex, 1);
        if (dateNotes.length === 0) delete notes[dateStr];
        if (!saveCalendarNotes(notes)) return;
        clearNoteSelection();
        if (!selectedCalendarDate) selectedCalendarDate = dateStr;
        renderDayNotes(selectedCalendarDate);
        renderCalendar();
        renderAllNotes();
        calNotify('记事已删除', 'success');
    }

    function deleteNoteAt(event, dateStr, index) {
        if (event && event.stopPropagation) event.stopPropagation();
        selectedNoteDate = dateStr;
        selectedNoteIndex = index;
        deleteNote();
    }

    function handleInputKeydown(event) {
        if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
            event.preventDefault();
            saveNote();
        }
    }

    function filterNotes() {
        renderDayNotes(selectedCalendarDate);
    }

    function weekdayLabel(dateStr) {
        var parts = String(dateStr).split('-').map(Number);
        if (parts.length !== 3 || parts.some(isNaN)) return '';
        return '周' + '日一二三四五六'[new Date(parts[0], parts[1] - 1, parts[2]).getDay()];
    }

    function collectAllNotes() {
        var notes = getCalendarNotes();
        var all = [];
        Object.keys(notes).forEach(function (dateStr) {
            if (!Array.isArray(notes[dateStr])) return;
            notes[dateStr].forEach(function (note, index) {
                all.push({
                    date: dateStr,
                    index: index,
                    content: noteContent(note),
                    completed: noteCompleted(note),
                    source: note && typeof note === 'object' ? note.source : '',
                    orderNo: note && typeof note === 'object' ? (note.orderNo || '') : ''
                });
            });
        });
        all.sort(function (a, b) {
            return a.date === b.date ? a.index - b.index : b.date.localeCompare(a.date);
        });
        return all;
    }

    function renderAllNotes() {
        var body = document.getElementById('calendar-all-notes-body');
        if (!body) return;
        var searchEl = document.getElementById('calendar-all-search');
        var statusEl = document.getElementById('calendar-all-status');
        var keyword = searchEl ? (searchEl.value || '').toLowerCase().trim() : '';
        var status = statusEl ? statusEl.value : '';
        var all = collectAllNotes();
        var filtered = all.filter(function (n) {
            if (status === 'pending' && n.completed) return false;
            if (status === 'completed' && !n.completed) return false;
            if (keyword) {
                var text = (n.date + ' ' + n.content + ' ' + n.orderNo).toLowerCase();
                if (text.indexOf(keyword) === -1) return false;
            }
            return true;
        });

        var countEl = document.getElementById('calendar-all-count');
        if (countEl) {
            var pending = all.filter(function (n) { return !n.completed; }).length;
            countEl.textContent = '共 ' + all.length + ' 条 · 未完成 ' + pending + ' 条' +
                (filtered.length !== all.length ? ' · 当前显示 ' + filtered.length + ' 条' : '');
        }

        body.innerHTML = filtered.map(function (n) {
            var contentClass = 'all-note-content' + (n.completed ? ' completed-text' : '');
            var sourceText = n.source === 'order' ? '订单交货' : '手动记事';
            return '<tr' + (isNoteSelected(n.date, n.index) ? ' class="selected"' : '') + '>' +
                '<td style="white-space:nowrap">' + escapeHtml(n.date) + '<br><span style="color:#9ca3af;font-size:11px">' + weekdayLabel(n.date) + '</span></td>' +
                '<td><div class="' + contentClass + '" title="' + escapeHtml(n.content) + '">' + escapeHtml(n.content) + '</div></td>' +
                '<td><span class="cal-status-badge ' + (n.completed ? 'cal-status-done' : 'cal-status-pending') + '">' + (n.completed ? '已完成' : '未完成') + '</span></td>' +
                '<td><span class="cal-source-badge">' + sourceText + '</span></td>' +
                '<td><div class="cal-row-actions">' +
                    '<button type="button" class="cal-row-btn" onclick="CalendarNotes.locateNote(\'' + n.date + '\',' + n.index + ')">定位</button>' +
                    '<button type="button" class="cal-row-btn" onclick="CalendarNotes.toggleCompleted(event,\'' + n.date + '\',' + n.index + ')">' + (n.completed ? '恢复' : '完成') + '</button>' +
                    '<button type="button" class="cal-row-btn danger" onclick="CalendarNotes.deleteNoteAt(event,\'' + n.date + '\',' + n.index + ')">删除</button>' +
                '</div></td></tr>';
        }).join('');
        if (!filtered.length) {
            body.innerHTML = '<tr><td colspan="5" class="cal-all-empty">' +
                (all.length ? '没有符合筛选条件的记事' : '暂无记事，可先在上方选择日期并添加') + '</td></tr>';
        }
    }

    function filterAllNotes() {
        renderAllNotes();
    }

    /* ==================== 订单交货日期同步 ====================
     * 以 orderNo 为唯一标识做 upsert：
     *  - 同一订单再次保存（含编辑改期）时，先移除旧日期上的该订单记事
     *  - 交货日期有效则写入新日期
     * 返回 true 表示有写入。
     */
    function upsertOrderDeliveryNote(orderNo, customer, deliveryDate) {
        if (!orderNo) return false;
        var notes = getCalendarNotes();
        if (!notes || typeof notes !== 'object') notes = {};

        // 清除该订单旧的交货记事（可能位于其他日期）
        Object.keys(notes).forEach(function (dateStr) {
            if (!Array.isArray(notes[dateStr])) return;
            notes[dateStr] = notes[dateStr].filter(function (n) {
                return !(n && n.source === 'order' && n.orderNo === orderNo);
            });
            if (notes[dateStr].length === 0) delete notes[dateStr];
        });

        if (!deliveryDate) {
            saveCalendarNotes(notes);
            return false;
        }

        var content = '📦【交货】' + (customer ? customer + ' ' : '') + orderNo;
        if (!notes[deliveryDate] || !Array.isArray(notes[deliveryDate])) {
            notes[deliveryDate] = [];
        }
        notes[deliveryDate].push({
            content: content,
            completed: false,
            source: 'order',
            orderNo: orderNo
        });
        saveCalendarNotes(notes);

        // 若日历当前可见则刷新；订单同步可能改变记事索引，清除旧选择避免误删。
        clearNoteSelection();
        var tab = document.getElementById('calendarTab');
        if (tab && !tab.classList.contains('hidden')) {
            renderCalendar();
            if (selectedCalendarDate) renderDayNotes(selectedCalendarDate);
            renderAllNotes();
        }
        return true;
    }

    function refreshFromExternalChange() {
        calendarNotesCache = {};
        renderCalendar();
        if (selectedCalendarDate) renderDayNotes(selectedCalendarDate);
        renderAllNotes();
    }

    /* ==================== 对外接口 ==================== */
    window.CalendarNotes = {
        render: renderCalendar,
        prevMonth: prevMonth,
        nextMonth: nextMonth,
        goToday: goToday,
        selectDate: selectDate,
        locateNote: locateNote,
        saveNote: saveNote,
        deleteNote: deleteNote,
        deleteNoteAt: deleteNoteAt,
        handleClick: handleClick,
        toggleCompleted: toggleCompleted,
        handleInputKeydown: handleInputKeydown,
        filterNotes: filterNotes,
        filterAllNotes: filterAllNotes,
        renderAllNotes: renderAllNotes,
        upsertOrderDeliveryNote: upsertOrderDeliveryNote
    };

    function initCalendarNotes() {
        selectedCalendarDate = todayString();
        renderCalendar();
        renderDayNotes(selectedCalendarDate);
        renderAllNotes();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initCalendarNotes);
    } else {
        initCalendarNotes();
    }

    // 同源其他标签页或云端同步更新后，日历、当日记事和全部列表保持一致。
    window.addEventListener('storage', function (event) {
        if (event.key === STORAGE_KEY) refreshFromExternalChange();
    });
    window.addEventListener('cloud-data-updated', refreshFromExternalChange);
})();
