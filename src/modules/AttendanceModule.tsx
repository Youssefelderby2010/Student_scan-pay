import {Download, Printer, Search} from 'lucide-react';
import React, {useEffect, useState} from 'react';
import {apiRequest} from '../lib/api';
import {exportToExcel} from '../lib/exportUtils';
import type {AttendanceRecord, GroupRecord} from '../types';
import {formatTimeArabic, getTodayStr} from '../types';

export const AttendanceModule: React.FC = () => {
  const [records, setRecords] = useState<AttendanceRecord[]>([]);
  const [groups, setGroups] = useState<GroupRecord[]>([]);
  const [date, setDate] = useState(getTodayStr());
  const [groupId, setGroupId] = useState('');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);

  const loadData = () => {
    setLoading(true);
    const params = new URLSearchParams();
    if (date) params.set('date', date);
    if (groupId) params.set('group_id', groupId);
    if (search.trim()) params.set('search', search.trim());

    Promise.all([
      apiRequest<{records: AttendanceRecord[]}>(`/api/attendance?${params.toString()}`),
      apiRequest<{groups: GroupRecord[]}>('/api/groups'),
    ])
      .then(([aRes, gRes]) => {
        setRecords(aRes.records);
        setGroups(gRes.groups);
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadData();
  }, [date, groupId]);

  const handleExport = () => {
    exportToExcel(
      records.map((r) => ({
        التاريخ: r.session_date,
        'كود الطالب': r.student_code,
        'اسم الطالب': r.student_name,
        المجموعة: r.group_name,
        المعلم: r.teacher_name,
        الطريقة: r.method === 'qr' ? 'مسح QR' : 'يدوي',
        'وقت التسجيل': formatTimeArabic(r.scanned_at),
        المسجل: r.recorded_by_name || '',
      })),
      'سجل الحضور',
      `attendance_${date || 'all'}.xlsx`
    );
  };

  return (
    <div className="space-y-5">
      <div className="no-print rounded-xl border border-slate-800 bg-[#111831] p-4 flex flex-wrap items-center justify-between gap-3">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            loadData();
          }}
          className="flex flex-wrap items-center gap-2.5 flex-1"
        >
          <input
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className="rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-xs font-mono-num text-white"
          />
          <button
            type="button"
            onClick={() => setDate('')}
            className="rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-xs text-slate-300 hover:text-white"
          >
            كل التواريخ
          </button>
          <select
            value={groupId}
            onChange={(e) => setGroupId(e.target.value)}
            className="rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-xs text-white"
          >
            <option value="">كل المجموعات</option>
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>
          <div className="relative min-w-[180px] flex-1">
            <Search className="w-4 h-4 text-slate-500 absolute right-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="بحث بالاسم أو الكود..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-[#0B1124] pr-9 pl-3 py-2 text-xs text-white"
            />
          </div>
          <button
            type="submit"
            className="rounded-lg bg-violet-600 px-3.5 py-2 text-xs font-bold text-white"
          >
            بحث
          </button>
        </form>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleExport}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-xs font-semibold text-slate-200 hover:border-emerald-500/50"
          >
            <Download className="w-3.5 h-3.5 text-emerald-400" />
            <span>تصدير Excel</span>
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-xs font-semibold text-slate-200"
          >
            <Printer className="w-3.5 h-3.5" />
            <span>طباعة</span>
          </button>
        </div>
      </div>

      <div className="rounded-xl border border-slate-800 bg-[#111831] overflow-hidden">
        {loading ? (
          <div className="p-10 text-center text-sm text-slate-400">جاري تحميل سجل الحضور...</div>
        ) : records.length === 0 ? (
          <div className="p-12 text-center text-sm text-slate-400">لا توجد سجلات حضور مطابقة للفلاتر المحددة.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs">
              <thead className="border-b border-slate-800 bg-[#0D142B] text-slate-400">
                <tr>
                  <th className="py-3 px-4">التاريخ</th>
                  <th className="py-3 px-4">كود الطالب</th>
                  <th className="py-3 px-4">اسم الطالب</th>
                  <th className="py-3 px-4">المجموعة</th>
                  <th className="py-3 px-4">المعلم</th>
                  <th className="py-3 px-4">طريقة التسجيل</th>
                  <th className="py-3 px-4">الوقت</th>
                  <th className="py-3 px-4">المسؤول</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {records.map((r) => (
                  <tr key={r.id} className="hover:bg-slate-800/25">
                    <td className="py-3 px-4 font-mono-num text-white whitespace-nowrap">{r.session_date}</td>
                    <td className="py-3 px-4 font-mono-num font-bold text-violet-300 whitespace-nowrap">
                      {r.student_code}
                    </td>
                    <td className="py-3 px-4 font-semibold text-white">{r.student_name}</td>
                    <td className="py-3 px-4 text-slate-300">{r.group_name}</td>
                    <td className="py-3 px-4 text-slate-400">{r.teacher_name}</td>
                    <td className="py-3 px-4">
                      <span className={r.method === 'qr' ? 'text-emerald-400 font-semibold' : 'text-amber-300'}>
                        {r.method === 'qr' ? 'مسح QR' : 'بحث يدوي'}
                      </span>
                    </td>
                    <td className="py-3 px-4 font-mono-num text-slate-400 whitespace-nowrap">
                      {formatTimeArabic(r.scanned_at)}
                    </td>
                    <td className="py-3 px-4 text-slate-400">{r.recorded_by_name || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
