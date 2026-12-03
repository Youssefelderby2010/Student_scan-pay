import {Download, FileText} from 'lucide-react';
import React, {useEffect, useState} from 'react';
import {apiRequest} from '../lib/api';
import {exportArabicReportPdf, exportToExcel} from '../lib/exportUtils';
import type {MonthlyFeeRecord, PaymentRecord, StudentRecord} from '../types';
import {
  PAYMENT_METHOD_LABELS,
  SUBSCRIPTION_STATUS_META,
  formatEGP,
  getCurrentMonthStr,
  getTodayStr,
} from '../types';

interface FinancialReportPayload {
  billingMonth: string;
  date: string;
  todayTotal: number;
  dailyCollections: Array<{payment_date: string; tx_count: number; total_amount: number}>;
  monthlyCollections: Array<{billing_month: string; tx_count: number; total_amount: number}>;
  teacherRevenue: Array<{
    id: number;
    teacher_code: string;
    teacher_name: string;
    subject: string;
    tx_count: number;
    collected_amount: number;
    outstanding_amount: number;
  }>;
  groupRevenue: Array<{
    id: number;
    group_name: string;
    teacher_name: string;
    monthly_fee: number;
    student_count: number;
    collected_amount: number;
    billed_amount: number;
    outstanding_amount: number;
  }>;
  outstandingBalances: Array<{
    id: number;
    billing_month: string;
    final_amount: number;
    paid_amount: number;
    remaining_amount: number;
    status: string;
    student_code: string;
    student_name: string;
    phone: string;
    parent_phone: string;
    group_name: string;
    teacher_name: string;
  }>;
  subscriptionSummary: Array<{
    status: string;
    count: number;
    total_billed: number;
    total_paid: number;
    total_remaining: number;
  }>;
}

interface StudentStatementPayload {
  student: StudentRecord;
  subscriptions: MonthlyFeeRecord[];
  payments: PaymentRecord[];
  totals: {total_paid: number; outstanding_balance: number};
}

interface Props {
  centerName: string;
  currencyLabel: string;
}

type ReportTab = 'daily' | 'monthly' | 'teachers' | 'groups' | 'outstanding' | 'statement';

export const ReportsModule: React.FC<Props> = ({centerName, currencyLabel}) => {
  const [tab, setTab] = useState<ReportTab>('daily');
  const [billingMonth, setBillingMonth] = useState(getCurrentMonthStr());
  const [date, setDate] = useState(getTodayStr());
  const [report, setReport] = useState<FinancialReportPayload | null>(null);
  const [students, setStudents] = useState<StudentRecord[]>([]);
  const [selectedStudentId, setSelectedStudentId] = useState('');
  const [statement, setStatement] = useState<StudentStatementPayload | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setLoading(true);
    Promise.all([
      apiRequest<FinancialReportPayload>(
        `/api/reports/financial?billing_month=${billingMonth}&date=${date}`
      ),
      apiRequest<{students: StudentRecord[]}>('/api/students?status=all'),
    ])
      .then(([rRes, sRes]) => {
        setReport(rRes);
        setStudents(sRes.students);
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [billingMonth, date]);

  useEffect(() => {
    if (!selectedStudentId) {
      setStatement(null);
      return;
    }
    apiRequest<StudentStatementPayload>(`/api/reports/student-statement/${selectedStudentId}`)
      .then(setStatement)
      .catch(() => setStatement(null));
  }, [selectedStudentId]);

  const handleExportCurrent = async (format: 'excel' | 'pdf') => {
    if (!report) return;

    let title = '';
    let headers: string[] = [];
    let rows: string[][] = [];
    let excelRows: Array<Record<string, unknown>> = [];
    let summaryLines: string[] = [];

    if (tab === 'daily') {
      title = `تقرير التحصيل اليومي (${billingMonth})`;
      headers = ['التاريخ', 'عدد العمليات', `الإجمالي (${currencyLabel})`];
      rows = report.dailyCollections.map((d) => [d.payment_date, String(d.tx_count), formatEGP(d.total_amount, currencyLabel)]);
      excelRows = report.dailyCollections.map((d) => ({
        التاريخ: d.payment_date,
        'عدد العمليات': d.tx_count,
        [`الإجمالي (${currencyLabel})`]: d.total_amount,
      }));
      summaryLines = [`تحصيل اليوم (${date}): ${formatEGP(report.todayTotal, currencyLabel)}`];
    } else if (tab === 'monthly') {
      title = 'تقرير التحصيل الشهري وملخص الاشتراكات';
      headers = ['الشهر', 'عدد المعاملات', `إجمالي التحصيل (${currencyLabel})`];
      rows = report.monthlyCollections.map((m) => [m.billing_month, String(m.tx_count), formatEGP(m.total_amount, currencyLabel)]);
      excelRows = report.monthlyCollections.map((m) => ({
        الشهر: m.billing_month,
        'عدد المعاملات': m.tx_count,
        [`الإجمالي (${currencyLabel})`]: m.total_amount,
      }));
    } else if (tab === 'teachers') {
      title = `تقرير إيرادات المعلمين (${billingMonth})`;
      headers = ['الكود', 'المعلم', 'المادة', 'العمليات', 'المحصل', 'المتبقي'];
      rows = report.teacherRevenue.map((t) => [
        t.teacher_code,
        t.teacher_name,
        t.subject || '—',
        String(t.tx_count),
        formatEGP(t.collected_amount, currencyLabel),
        formatEGP(t.outstanding_amount, currencyLabel),
      ]);
      excelRows = report.teacherRevenue.map((t) => ({
        الكود: t.teacher_code,
        المعلم: t.teacher_name,
        المادة: t.subject,
        'عدد العمليات': t.tx_count,
        المحصل: t.collected_amount,
        المتبقي: t.outstanding_amount,
      }));
    } else if (tab === 'groups') {
      title = `تقرير إيرادات المجموعات (${billingMonth})`;
      headers = ['المجموعة', 'المعلم', 'الطلاب', 'المستحق', 'المحصل', 'المتبقي'];
      rows = report.groupRevenue.map((g) => [
        g.group_name,
        g.teacher_name,
        String(g.student_count),
        formatEGP(g.billed_amount, currencyLabel),
        formatEGP(g.collected_amount, currencyLabel),
        formatEGP(g.outstanding_amount, currencyLabel),
      ]);
      excelRows = report.groupRevenue.map((g) => ({
        المجموعة: g.group_name,
        المعلم: g.teacher_name,
        الطلاب: g.student_count,
        المستحق: g.billed_amount,
        المحصل: g.collected_amount,
        المتبقي: g.outstanding_amount,
      }));
    } else if (tab === 'outstanding') {
      title = 'تقرير الأرصدة المتبقية والمتأخرات';
      headers = ['الكود', 'الطالب', 'المجموعة', 'الشهر', 'المستحق', 'المدفوع', 'المتبقي'];
      rows = report.outstandingBalances.map((o) => [
        o.student_code,
        o.student_name,
        o.group_name,
        o.billing_month,
        formatEGP(o.final_amount, currencyLabel),
        formatEGP(o.paid_amount, currencyLabel),
        formatEGP(o.remaining_amount, currencyLabel),
      ]);
      excelRows = report.outstandingBalances.map((o) => ({
        الكود: o.student_code,
        الطالب: o.student_name,
        'هاتف ولي الأمر': o.parent_phone,
        المجموعة: o.group_name,
        الشهر: o.billing_month,
        المستحق: o.final_amount,
        المدفوع: o.paid_amount,
        المتبقي: o.remaining_amount,
      }));
    } else if (tab === 'statement' && statement) {
      title = `كشف حساب طالب: ${statement.student.full_name} (${statement.student.student_code})`;
      headers = ['الشهر', 'المجموعة', 'المستحق', 'المدفوع', 'المتبقي', 'الحالة'];
      rows = statement.subscriptions.map((s) => [
        s.billing_month,
        s.group_name || '',
        formatEGP(s.final_amount, currencyLabel),
        formatEGP(s.paid_amount, currencyLabel),
        formatEGP(s.remaining_amount, currencyLabel),
        SUBSCRIPTION_STATUS_META[s.status]?.label || s.status,
      ]);
      excelRows = statement.subscriptions.map((s) => ({
        الشهر: s.billing_month,
        المجموعة: s.group_name,
        المستحق: s.final_amount,
        المدفوع: s.paid_amount,
        المتبقي: s.remaining_amount,
        الحالة: SUBSCRIPTION_STATUS_META[s.status]?.label || s.status,
      }));
      summaryLines = [
        `إجمالي المدفوع: ${formatEGP(statement.totals.total_paid, currencyLabel)}`,
        `إجمالي المتبقي: ${formatEGP(statement.totals.outstanding_balance, currencyLabel)}`,
      ];
    }

    if (format === 'excel') {
      exportToExcel(excelRows, title.slice(0, 28), `report_${tab}_${billingMonth}.xlsx`);
    } else {
      await exportArabicReportPdf({
        title,
        subtitle: `تاريخ التقرير: ${getTodayStr()} · العملة: الجنيه المصري (${currencyLabel})`,
        centerName,
        headers,
        rows,
        summaryLines,
        fileName: `report_${tab}_${billingMonth}.pdf`,
      });
    }
  };

  return (
    <div className="space-y-5">
      {/* Controls & Tabs */}
      <div className="rounded-xl border border-slate-800 bg-[#111831] p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 rounded-lg bg-[#0B1124] p-1 border border-slate-800">
          {[
            {id: 'daily', label: 'التحصيل اليومي'},
            {id: 'monthly', label: 'التحصيل الشهري'},
            {id: 'teachers', label: 'إيرادات المعلمين'},
            {id: 'groups', label: 'إيرادات المجموعات'},
            {id: 'outstanding', label: 'الأرصدة المتبقية'},
            {id: 'statement', label: 'كشف حساب طالب'},
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id as ReportTab)}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                tab === t.id ? 'bg-violet-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="month"
            value={billingMonth}
            onChange={(e) => setBillingMonth(e.target.value)}
            className="rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-1.5 text-xs font-mono-num text-white"
          />
          <button
            type="button"
            onClick={() => handleExportCurrent('excel')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-1.5 text-xs font-semibold text-emerald-300 hover:border-emerald-500/50"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Excel</span>
          </button>
          <button
            type="button"
            onClick={() => handleExportCurrent('pdf')}
            className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-3.5 py-1.5 text-xs font-bold text-white hover:bg-violet-500"
          >
            <FileText className="w-3.5 h-3.5" />
            <span>تصدير PDF</span>
          </button>
        </div>
      </div>

      {loading || !report ? (
        <div className="rounded-xl border border-slate-800 bg-[#111831] p-10 text-center text-sm text-slate-400">
          جاري إعداد التقارير المالية...
        </div>
      ) : (
        <>
          {/* Subscription Summary Strip */}
          {report.subscriptionSummary.length > 0 && tab !== 'statement' && (
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              {report.subscriptionSummary.map((s) => {
                const meta = SUBSCRIPTION_STATUS_META[s.status] || SUBSCRIPTION_STATUS_META.unpaid;
                return (
                  <div key={s.status} className="rounded-xl border border-slate-800 bg-[#111831] p-4">
                    <p className={`text-xs font-bold ${meta.textClass}`}>
                      {meta.label} ({s.count})
                    </p>
                    <p className="mt-1 font-mono-num text-lg font-bold text-white">
                      {formatEGP(s.total_paid, currencyLabel)}
                    </p>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      المتبقي: <span className="font-mono-num">{formatEGP(s.total_remaining, currencyLabel)}</span>
                    </p>
                  </div>
                );
              })}
            </div>
          )}

          {/* Tab Contents */}
          <div className="rounded-xl border border-slate-800 bg-[#111831] overflow-hidden">
            {tab === 'daily' && (
              <div className="p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
                  <div className="flex items-center gap-3">
                    <span className="text-xs text-slate-400">تحصيل يوم محدد:</span>
                    <input
                      type="date"
                      value={date}
                      onChange={(e) => setDate(e.target.value)}
                      className="rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-1.5 text-xs font-mono-num text-white"
                    />
                  </div>
                  <div className="font-mono-num text-base font-bold text-emerald-400">
                    إجمالي اليوم: {formatEGP(report.todayTotal, currencyLabel)}
                  </div>
                </div>
                <table className="w-full text-right text-xs">
                  <thead className="border-b border-slate-800 text-slate-400">
                    <tr>
                      <th className="py-2.5 px-3">التاريخ</th>
                      <th className="py-2.5 px-3">عدد المعاملات</th>
                      <th className="py-2.5 px-3">إجمالي التحصيل</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {report.dailyCollections.length === 0 ? (
                      <tr>
                        <td colSpan={3} className="py-8 text-center text-slate-500">
                          لا توجد تحصيلات خلال شهر {billingMonth}.
                        </td>
                      </tr>
                    ) : (
                      report.dailyCollections.map((d) => (
                        <tr key={d.payment_date}>
                          <td className="py-3 px-3 font-mono-num text-white">{d.payment_date}</td>
                          <td className="py-3 px-3 font-mono-num text-slate-300">{d.tx_count}</td>
                          <td className="py-3 px-3 font-mono-num font-bold text-emerald-400">
                            {formatEGP(d.total_amount, currencyLabel)}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            )}

            {tab === 'monthly' && (
              <div className="overflow-x-auto">
                <table className="w-full text-right text-xs">
                  <thead className="border-b border-slate-800 bg-[#0D142B] text-slate-400">
                    <tr>
                      <th className="py-3 px-4">شهر الفوترة</th>
                      <th className="py-3 px-4">عدد المعاملات المؤكدة</th>
                      <th className="py-3 px-4">إجمالي التحصيل الشهري</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {report.monthlyCollections.map((m) => (
                      <tr key={m.billing_month}>
                        <td className="py-3 px-4 font-mono-num font-bold text-white">{m.billing_month}</td>
                        <td className="py-3 px-4 font-mono-num text-slate-300">{m.tx_count}</td>
                        <td className="py-3 px-4 font-mono-num font-bold text-emerald-400">
                          {formatEGP(m.total_amount, currencyLabel)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {tab === 'teachers' && (
              <div className="overflow-x-auto">
                <table className="w-full text-right text-xs">
                  <thead className="border-b border-slate-800 bg-[#0D142B] text-slate-400">
                    <tr>
                      <th className="py-3 px-4">الكود</th>
                      <th className="py-3 px-4">المعلم</th>
                      <th className="py-3 px-4">المادة</th>
                      <th className="py-3 px-4">العمليات</th>
                      <th className="py-3 px-4">المحصل ({billingMonth})</th>
                      <th className="py-3 px-4">المتبقي ({billingMonth})</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {report.teacherRevenue.map((t) => (
                      <tr key={t.id}>
                        <td className="py-3 px-4 font-mono-num text-violet-300">{t.teacher_code}</td>
                        <td className="py-3 px-4 font-semibold text-white">{t.teacher_name}</td>
                        <td className="py-3 px-4 text-slate-400">{t.subject || '—'}</td>
                        <td className="py-3 px-4 font-mono-num text-slate-300">{t.tx_count}</td>
                        <td className="py-3 px-4 font-mono-num font-bold text-emerald-400">
                          {formatEGP(t.collected_amount, currencyLabel)}
                        </td>
                        <td className="py-3 px-4 font-mono-num font-bold text-rose-400">
                          {formatEGP(t.outstanding_amount, currencyLabel)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {tab === 'groups' && (
              <div className="overflow-x-auto">
                <table className="w-full text-right text-xs">
                  <thead className="border-b border-slate-800 bg-[#0D142B] text-slate-400">
                    <tr>
                      <th className="py-3 px-4">المجموعة</th>
                      <th className="py-3 px-4">المعلم</th>
                      <th className="py-3 px-4">الطلاب</th>
                      <th className="py-3 px-4">المستحق</th>
                      <th className="py-3 px-4">المحصل</th>
                      <th className="py-3 px-4">المتبقي</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {report.groupRevenue.map((g) => (
                      <tr key={g.id}>
                        <td className="py-3 px-4 font-semibold text-white">{g.group_name}</td>
                        <td className="py-3 px-4 text-slate-400">{g.teacher_name}</td>
                        <td className="py-3 px-4 font-mono-num text-slate-300">{g.student_count}</td>
                        <td className="py-3 px-4 font-mono-num text-white">{formatEGP(g.billed_amount, currencyLabel)}</td>
                        <td className="py-3 px-4 font-mono-num font-bold text-emerald-400">
                          {formatEGP(g.collected_amount, currencyLabel)}
                        </td>
                        <td className="py-3 px-4 font-mono-num font-bold text-rose-400">
                          {formatEGP(g.outstanding_amount, currencyLabel)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {tab === 'outstanding' && (
              <div className="overflow-x-auto">
                <table className="w-full text-right text-xs">
                  <thead className="border-b border-slate-800 bg-[#0D142B] text-slate-400">
                    <tr>
                      <th className="py-3 px-4">الكود</th>
                      <th className="py-3 px-4">الطالب</th>
                      <th className="py-3 px-4">ولي الأمر</th>
                      <th className="py-3 px-4">المجموعة</th>
                      <th className="py-3 px-4">الشهر</th>
                      <th className="py-3 px-4">المدفوع</th>
                      <th className="py-3 px-4">المتبقي</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {report.outstandingBalances.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="py-10 text-center text-emerald-400">
                          لا توجد أرصدة متبقية حالياً!
                        </td>
                      </tr>
                    ) : (
                      report.outstandingBalances.map((o) => (
                        <tr key={o.id}>
                          <td className="py-3 px-4 font-mono-num text-violet-300">{o.student_code}</td>
                          <td className="py-3 px-4 font-semibold text-white">{o.student_name}</td>
                          <td className="py-3 px-4 font-mono-num text-slate-400">{o.parent_phone}</td>
                          <td className="py-3 px-4 text-slate-300">{o.group_name}</td>
                          <td className="py-3 px-4 font-mono-num text-slate-300">{o.billing_month}</td>
                          <td className="py-3 px-4 font-mono-num text-emerald-400">
                            {formatEGP(o.paid_amount, currencyLabel)}
                          </td>
                          <td className="py-3 px-4 font-mono-num font-bold text-rose-400">
                            {formatEGP(o.remaining_amount, currencyLabel)}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            )}

            {tab === 'statement' && (
              <div className="p-5 space-y-5">
                <div className="max-w-md">
                  <label className="block text-xs font-semibold text-slate-300 mb-1.5">اختر الطالب لعرض كشف حسابه</label>
                  <select
                    value={selectedStudentId}
                    onChange={(e) => setSelectedStudentId(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2.5 text-sm text-white"
                  >
                    <option value="">— اختر الطالب —</option>
                    {students.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.student_code} — {s.full_name}
                      </option>
                    ))}
                  </select>
                </div>

                {statement && (
                  <div className="space-y-5">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 rounded-lg border border-slate-800 bg-[#0B1124] p-4">
                      <div>
                        <p className="text-xs text-slate-400">الطالب</p>
                        <p className="font-bold text-white mt-0.5">
                          {statement.student.full_name} ({statement.student.student_code})
                        </p>
                      </div>
                      <div>
                        <p className="text-xs text-slate-400">إجمالي المدفوعات</p>
                        <p className="font-mono-num font-bold text-emerald-400 mt-0.5">
                          {formatEGP(statement.totals.total_paid, currencyLabel)}
                        </p>
                      </div>
                      <div>
                        <p className="text-xs text-slate-400">الرصيد المتبقي</p>
                        <p className="font-mono-num font-bold text-rose-400 mt-0.5">
                          {formatEGP(statement.totals.outstanding_balance, currencyLabel)}
                        </p>
                      </div>
                    </div>

                    <div className="overflow-x-auto">
                      <table className="w-full text-right text-xs">
                        <thead className="border-b border-slate-800 text-slate-400">
                          <tr>
                            <th className="py-2.5 px-3">رقم العملية</th>
                            <th className="py-2.5 px-3">التاريخ</th>
                            <th className="py-2.5 px-3">المجموعة</th>
                            <th className="py-2.5 px-3">الشهر</th>
                            <th className="py-2.5 px-3">المبلغ</th>
                            <th className="py-2.5 px-3">الطريقة</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/70">
                          {statement.payments.map((p) => (
                            <tr key={p.id}>
                              <td className="py-2.5 px-3 font-mono-num text-violet-300">{p.transaction_number}</td>
                              <td className="py-2.5 px-3 font-mono-num text-slate-300">{p.payment_date}</td>
                              <td className="py-2.5 px-3 text-white">{p.group_name}</td>
                              <td className="py-2.5 px-3 font-mono-num text-slate-300">{p.billing_month}</td>
                              <td
                                className={`py-2.5 px-3 font-mono-num font-bold ${
                                  p.is_reversed ? 'line-through text-rose-400' : 'text-emerald-400'
                                }`}
                              >
                                {formatEGP(p.amount, currencyLabel)}
                              </td>
                              <td className="py-2.5 px-3 text-slate-400">
                                {PAYMENT_METHOD_LABELS[p.payment_method] || p.payment_method}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
};
