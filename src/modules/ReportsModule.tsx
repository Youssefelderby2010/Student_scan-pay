import {
  AlertCircle,
  Calendar,
  CheckCircle2,
  Clock,
  Download,
  FileText,
  Printer,
  Search,
  TrendingUp,
  Wallet,
} from 'lucide-react';
import React, {useEffect, useMemo, useState} from 'react';
import {PaymentReceiptModal} from '../components/PaymentReceiptModal';
import {apiRequest} from '../lib/api';
import {exportArabicReportPdf, exportToExcel} from '../lib/exportUtils';
import type {GroupRecord, MonthlyFeeRecord, PaymentRecord, StudentRecord, TeacherRecord} from '../types';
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
  monthlyTotal?: number;
  totalOutstanding?: number;
  allTimeOutstanding?: number;
  studentPaymentCounts?: {
    paid: number;
    partial: number;
    unpaid: number;
    exempt: number;
  };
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
    student_count?: number;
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
  receiptFooter?: string;
}

type ReportTab = 'daily' | 'monthly' | 'teachers' | 'groups' | 'outstanding' | 'ledger' | 'statement';

export const ReportsModule: React.FC<Props> = ({
  centerName,
  currencyLabel,
  receiptFooter = 'شكراً لتعاونكم — يحتفظ بهذا الإيصال للمراجعة.',
}) => {
  const [tab, setTab] = useState<ReportTab>('daily');
  const [billingMonth, setBillingMonth] = useState(getCurrentMonthStr());
  const [date, setDate] = useState(getTodayStr());
  const [report, setReport] = useState<FinancialReportPayload | null>(null);
  const [students, setStudents] = useState<StudentRecord[]>([]);
  const [groups, setGroups] = useState<GroupRecord[]>([]);
  const [teachers, setTeachers] = useState<TeacherRecord[]>([]);
  const [selectedStudentId, setSelectedStudentId] = useState('');
  const [statement, setStatement] = useState<StudentStatementPayload | null>(null);
  const [loading, setLoading] = useState(true);

  // Collection Ledger (Payments Log) filters
  const [ledgerPayments, setLedgerPayments] = useState<PaymentRecord[]>([]);
  const [ledgerLoading, setLedgerLoading] = useState(false);
  const [ledgerSearch, setLedgerSearch] = useState('');
  const [ledgerMethod, setLedgerMethod] = useState('');
  const [ledgerStatus, setLedgerStatus] = useState('all');
  const [ledgerGroupId, setLedgerGroupId] = useState('');
  const [ledgerTeacherId, setLedgerTeacherId] = useState('');
  const [ledgerUseMonth, setLedgerUseMonth] = useState(true);
  const [receiptPayment, setReceiptPayment] = useState<PaymentRecord | null>(null);

  useEffect(() => {
    setLoading(true);
    Promise.all([
      apiRequest<FinancialReportPayload>(
        `/api/reports/financial?billing_month=${billingMonth}&date=${date}`
      ),
      apiRequest<{students: StudentRecord[]}>('/api/students?status=all'),
      apiRequest<{groups: GroupRecord[]}>('/api/groups').catch(() => ({groups: []})),
      apiRequest<{teachers: TeacherRecord[]}>('/api/teachers').catch(() => ({teachers: []})),
    ])
      .then(([rRes, sRes, gRes, tRes]) => {
        setReport(rRes);
        setStudents(sRes.students);
        setGroups(gRes.groups);
        setTeachers(tRes.teachers);
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [billingMonth, date]);

  const loadLedger = () => {
    setLedgerLoading(true);
    const params = new URLSearchParams();
    if (ledgerUseMonth && billingMonth) params.set('billing_month', billingMonth);
    if (ledgerMethod) params.set('payment_method', ledgerMethod);
    if (ledgerStatus !== 'all') params.set('status', ledgerStatus);
    if (ledgerGroupId) params.set('group_id', ledgerGroupId);
    if (ledgerTeacherId) params.set('teacher_id', ledgerTeacherId);
    if (ledgerSearch.trim()) params.set('search', ledgerSearch.trim());

    apiRequest<{payments: PaymentRecord[]}>(`/api/payments?${params.toString()}`)
      .then((res) => setLedgerPayments(res.payments))
      .catch(() => setLedgerPayments([]))
      .finally(() => setLedgerLoading(false));
  };

  useEffect(() => {
    if (tab === 'ledger') {
      loadLedger();
    }
  }, [tab, billingMonth, ledgerUseMonth, ledgerMethod, ledgerStatus, ledgerGroupId, ledgerTeacherId]);

  useEffect(() => {
    if (!selectedStudentId) {
      setStatement(null);
      return;
    }
    apiRequest<StudentStatementPayload>(`/api/reports/student-statement/${selectedStudentId}`)
      .then(setStatement)
      .catch(() => setStatement(null));
  }, [selectedStudentId]);

  const kpiSummary = useMemo(() => {
    if (!report) {
      return {
        todayTotal: 0,
        monthlyTotal: 0,
        totalOutstanding: 0,
        allTimeOutstanding: 0,
        paidCount: 0,
        partialCount: 0,
        unpaidCount: 0,
      };
    }
    const monthlyFallback =
      report.monthlyCollections.find((m) => m.billing_month === report.billingMonth)?.total_amount || 0;
    const outFallback = report.subscriptionSummary.reduce((acc, s) => acc + (s.total_remaining || 0), 0);
    return {
      todayTotal: report.todayTotal || 0,
      monthlyTotal: report.monthlyTotal ?? monthlyFallback,
      totalOutstanding: report.totalOutstanding ?? outFallback,
      allTimeOutstanding: report.allTimeOutstanding ?? outFallback,
      paidCount:
        report.studentPaymentCounts?.paid ??
        report.subscriptionSummary.find((s) => s.status === 'paid')?.count ??
        0,
      partialCount:
        report.studentPaymentCounts?.partial ??
        report.subscriptionSummary.find((s) => s.status === 'partial')?.count ??
        0,
      unpaidCount:
        report.studentPaymentCounts?.unpaid ??
        report.subscriptionSummary.find((s) => s.status === 'unpaid')?.count ??
        0,
    };
  }, [report]);

  const ledgerNetTotal = useMemo(
    () => ledgerPayments.reduce((sum, p) => (p.is_reversed ? sum : sum + p.amount), 0),
    [ledgerPayments]
  );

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
      rows = report.dailyCollections.map((d) => [
        d.payment_date,
        String(d.tx_count),
        formatEGP(d.total_amount, currencyLabel),
      ]);
      excelRows = report.dailyCollections.map((d) => ({
        التاريخ: d.payment_date,
        'عدد العمليات': d.tx_count,
        [`الإجمالي (${currencyLabel})`]: d.total_amount,
      }));
      summaryLines = [`تحصيل اليوم (${date}): ${formatEGP(report.todayTotal, currencyLabel)}`];
    } else if (tab === 'monthly') {
      title = 'تقرير التحصيل الشهري وملخص الاشتراكات';
      headers = ['الشهر', 'عدد المعاملات', `إجمالي التحصيل (${currencyLabel})`];
      rows = report.monthlyCollections.map((m) => [
        m.billing_month,
        String(m.tx_count),
        formatEGP(m.total_amount, currencyLabel),
      ]);
      excelRows = report.monthlyCollections.map((m) => ({
        الشهر: m.billing_month,
        'عدد المعاملات': m.tx_count,
        [`الإجمالي (${currencyLabel})`]: m.total_amount,
      }));
    } else if (tab === 'teachers') {
      title = `تقرير تحصيل المدرسين (${billingMonth})`;
      headers = ['الكود', 'المدرس', 'المادة', 'العمليات', 'المحصل', 'المتبقي'];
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
        المدرس: t.teacher_name,
        المادة: t.subject,
        'عدد العمليات': t.tx_count,
        المحصل: t.collected_amount,
        المتبقي: t.outstanding_amount,
      }));
    } else if (tab === 'groups') {
      title = `تقرير تحصيل المجموعات (${billingMonth})`;
      headers = ['المجموعة', 'المدرس', 'الطلاب', 'المستحق', 'المحصل', 'المتبقي'];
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
        المدرس: g.teacher_name,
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
    } else if (tab === 'ledger') {
      title = `سجل عمليات التحصيل${ledgerUseMonth ? ` (${billingMonth})` : ''}`;
      headers = ['رقم الإيصال', 'التاريخ', 'الطالب', 'المجموعة', 'الشهر', 'المبلغ', 'الطريقة', 'الحالة'];
      rows = ledgerPayments.map((p) => [
        p.transaction_number,
        p.payment_date,
        `${p.student_name} (${p.student_code})`,
        p.group_name,
        p.billing_month,
        formatEGP(p.amount, currencyLabel),
        PAYMENT_METHOD_LABELS[p.payment_method] || p.payment_method,
        p.is_reversed ? `معكوسة (${p.reversal_number || ''})` : 'مؤكدة',
      ]);
      excelRows = ledgerPayments.map((p) => ({
        'رقم الإيصال': p.transaction_number,
        التاريخ: p.payment_date,
        'كود الطالب': p.student_code,
        الطالب: p.student_name,
        المجموعة: p.group_name,
        المدرس: p.teacher_name,
        الشهر: p.billing_month,
        [`المبلغ (${currencyLabel})`]: p.amount,
        'طريقة الدفع': PAYMENT_METHOD_LABELS[p.payment_method] || p.payment_method,
        الحالة: p.is_reversed ? `معكوسة (${p.reversal_number || ''})` : 'مؤكدة',
        المحصّل: p.recorded_by_name || '',
      }));
      summaryLines = [
        `عدد العمليات: ${ledgerPayments.length}`,
        `صافي التحصيل (بعد استبعاد المعكوسة): ${formatEGP(ledgerNetTotal, currencyLabel)}`,
      ];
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
      {/* Executive Financial KPIs Strip (Always Calculated From DB Excluding Reversals) */}
      <div className="no-print grid grid-cols-2 lg:grid-cols-6 gap-3">
        <div className="rounded-2xl border border-slate-800 bg-[#0F172E] p-4">
          <div className="flex items-center justify-between text-slate-400">
            <span className="text-[11px] font-semibold">التحصيل اليومي</span>
            <Calendar className="w-4 h-4 text-sky-400 shrink-0" />
          </div>
          <p className="mt-2 font-mono-num text-base sm:text-lg font-bold text-white">
            {formatEGP(kpiSummary.todayTotal, currencyLabel)}
          </p>
          <p className="text-[10px] font-mono-num text-slate-500 mt-0.5">{date}</p>
        </div>

        <div className="rounded-2xl border border-emerald-500/25 bg-[#0F172E] p-4">
          <div className="flex items-center justify-between text-emerald-300/90">
            <span className="text-[11px] font-semibold">التحصيل الشهري</span>
            <TrendingUp className="w-4 h-4 text-emerald-400 shrink-0" />
          </div>
          <p className="mt-2 font-mono-num text-base sm:text-lg font-bold text-emerald-400">
            {formatEGP(kpiSummary.monthlyTotal, currencyLabel)}
          </p>
          <p className="text-[10px] font-mono-num text-slate-500 mt-0.5">شهر {billingMonth}</p>
        </div>

        <div className="rounded-2xl border border-rose-500/25 bg-[#0F172E] p-4">
          <div className="flex items-center justify-between text-rose-300/90">
            <span className="text-[11px] font-semibold">إجمالي المتبقي</span>
            <Wallet className="w-4 h-4 text-rose-400 shrink-0" />
          </div>
          <p className="mt-2 font-mono-num text-base sm:text-lg font-bold text-rose-400">
            {formatEGP(kpiSummary.totalOutstanding, currencyLabel)}
          </p>
          <p className="text-[10px] font-mono-num text-slate-500 mt-0.5">
            الكل: {formatEGP(kpiSummary.allTimeOutstanding, currencyLabel)}
          </p>
        </div>

        <div className="rounded-2xl border border-slate-800 bg-[#0F172E] p-4">
          <div className="flex items-center justify-between text-emerald-300/90">
            <span className="text-[11px] font-semibold">سددوا بالكامل</span>
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          </div>
          <p className="mt-2 font-mono-num text-lg sm:text-xl font-bold text-white">
            {kpiSummary.paidCount}
          </p>
          <p className="text-[10px] text-slate-500 mt-0.5">طالب ({billingMonth})</p>
        </div>

        <div className="rounded-2xl border border-slate-800 bg-[#0F172E] p-4">
          <div className="flex items-center justify-between text-amber-300/90">
            <span className="text-[11px] font-semibold">دفعوا جزئياً</span>
            <Clock className="w-4 h-4 text-amber-400 shrink-0" />
          </div>
          <p className="mt-2 font-mono-num text-lg sm:text-xl font-bold text-amber-300">
            {kpiSummary.partialCount}
          </p>
          <p className="text-[10px] text-slate-500 mt-0.5">طالب ({billingMonth})</p>
        </div>

        <div className="rounded-2xl border border-slate-800 bg-[#0F172E] p-4">
          <div className="flex items-center justify-between text-rose-300/90">
            <span className="text-[11px] font-semibold">لم يدفعوا</span>
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
          </div>
          <p className="mt-2 font-mono-num text-lg sm:text-xl font-bold text-rose-400">
            {kpiSummary.unpaidCount}
          </p>
          <p className="text-[10px] text-slate-500 mt-0.5">طالب ({billingMonth})</p>
        </div>
      </div>

      {/* Controls & Tabs */}
      <div className="no-print rounded-2xl border border-slate-800 bg-[#0F172E] p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 rounded-xl bg-[#0B1124] p-1 border border-slate-800">
          {[
            {id: 'daily', label: 'التحصيل اليومي'},
            {id: 'monthly', label: 'التحصيل الشهري'},
            {id: 'groups', label: 'تحصيل المجموعات'},
            {id: 'teachers', label: 'تحصيل المدرسين'},
            {id: 'ledger', label: 'سجل عمليات التحصيل'},
            {id: 'outstanding', label: 'الأرصدة المتبقية'},
            {id: 'statement', label: 'كشف حساب طالب'},
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id as ReportTab)}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                tab === t.id
                  ? 'bg-gradient-to-l from-violet-600 to-indigo-600 text-white'
                  : 'text-slate-400 hover:text-white'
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
            className="rounded-xl border border-slate-700 bg-[#0B1124] px-3 py-2 text-xs font-mono-num text-white"
          />
          <button
            type="button"
            onClick={() => handleExportCurrent('excel')}
            className="min-h-[36px] inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-[#0B1124] px-3 py-1.5 text-xs font-semibold text-emerald-300 hover:border-emerald-500/50"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Excel</span>
          </button>
          <button
            type="button"
            onClick={() => handleExportCurrent('pdf')}
            className="min-h-[36px] inline-flex items-center gap-1.5 rounded-xl bg-violet-600 px-3.5 py-1.5 text-xs font-bold text-white hover:bg-violet-500"
          >
            <FileText className="w-3.5 h-3.5" />
            <span>تصدير PDF</span>
          </button>
        </div>
      </div>

      {loading || !report ? (
        <div className="no-print rounded-2xl border border-slate-800 bg-[#0F172E] p-10 text-center text-sm text-slate-400">
          جاري إعداد التقارير المالية...
        </div>
      ) : (
        <div className="no-print rounded-2xl border border-slate-800 bg-[#0F172E] overflow-hidden">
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
              <div className="overflow-x-auto">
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
                        <tr key={d.payment_date} className="hover:bg-slate-800/20">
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
            </div>
          )}

          {tab === 'monthly' && (
            <div className="overflow-x-auto">
              <table className="w-full text-right text-xs">
                <thead className="border-b border-slate-800 bg-[#0B1124] text-slate-400">
                  <tr>
                    <th className="py-3 px-4">شهر الفوترة</th>
                    <th className="py-3 px-4">عدد المعاملات المؤكدة</th>
                    <th className="py-3 px-4">إجمالي التحصيل الشهري</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {report.monthlyCollections.length === 0 ? (
                    <tr>
                      <td colSpan={3} className="py-8 text-center text-slate-500">
                        لا توجد تحصيلات مسجلة بعد.
                      </td>
                    </tr>
                  ) : (
                    report.monthlyCollections.map((m) => (
                      <tr key={m.billing_month} className="hover:bg-slate-800/20">
                        <td className="py-3 px-4 font-mono-num font-bold text-white">{m.billing_month}</td>
                        <td className="py-3 px-4 font-mono-num text-slate-300">{m.tx_count}</td>
                        <td className="py-3 px-4 font-mono-num font-bold text-emerald-400">
                          {formatEGP(m.total_amount, currencyLabel)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}

          {tab === 'teachers' && (
            <div className="overflow-x-auto">
              <table className="w-full text-right text-xs">
                <thead className="border-b border-slate-800 bg-[#0B1124] text-slate-400">
                  <tr>
                    <th className="py-3 px-4">الكود</th>
                    <th className="py-3 px-4">المدرس</th>
                    <th className="py-3 px-4">المادة</th>
                    <th className="py-3 px-4">العمليات</th>
                    <th className="py-3 px-4">المحصل ({billingMonth})</th>
                    <th className="py-3 px-4">المتبقي ({billingMonth})</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {report.teacherRevenue.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-slate-500">
                        لا يوجد مدرسون مسجلون حالياً.
                      </td>
                    </tr>
                  ) : (
                    report.teacherRevenue.map((t) => (
                      <tr key={t.id} className="hover:bg-slate-800/20">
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
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}

          {tab === 'groups' && (
            <div className="overflow-x-auto">
              <table className="w-full text-right text-xs">
                <thead className="border-b border-slate-800 bg-[#0B1124] text-slate-400">
                  <tr>
                    <th className="py-3 px-4">المجموعة</th>
                    <th className="py-3 px-4">المدرس</th>
                    <th className="py-3 px-4">الطلاب</th>
                    <th className="py-3 px-4">المستحق</th>
                    <th className="py-3 px-4">المحصل</th>
                    <th className="py-3 px-4">المتبقي</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {report.groupRevenue.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-slate-500">
                        لا توجد مجموعات مسجلة حالياً.
                      </td>
                    </tr>
                  ) : (
                    report.groupRevenue.map((g) => (
                      <tr key={g.id} className="hover:bg-slate-800/20">
                        <td className="py-3 px-4 font-semibold text-white">{g.group_name}</td>
                        <td className="py-3 px-4 text-slate-400">{g.teacher_name}</td>
                        <td className="py-3 px-4 font-mono-num text-slate-300">{g.student_count}</td>
                        <td className="py-3 px-4 font-mono-num text-white">
                          {formatEGP(g.billed_amount, currencyLabel)}
                        </td>
                        <td className="py-3 px-4 font-mono-num font-bold text-emerald-400">
                          {formatEGP(g.collected_amount, currencyLabel)}
                        </td>
                        <td className="py-3 px-4 font-mono-num font-bold text-rose-400">
                          {formatEGP(g.outstanding_amount, currencyLabel)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}

          {tab === 'ledger' && (
            <div className="p-4 sm:p-5 space-y-4">
              {/* Filter Controls */}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  loadLedger();
                }}
                className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5"
              >
                <div className="relative lg:col-span-2">
                  <Search className="w-4 h-4 text-slate-500 absolute right-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    placeholder="بحث برقم الإيصال أو اسم الطالب أو الكود..."
                    value={ledgerSearch}
                    onChange={(e) => setLedgerSearch(e.target.value)}
                    className="w-full rounded-xl border border-slate-700 bg-[#0B1124] pr-9 pl-3 py-2 text-xs text-white focus:border-violet-500 focus:outline-none"
                  />
                </div>
                <select
                  value={ledgerMethod}
                  onChange={(e) => setLedgerMethod(e.target.value)}
                  className="rounded-xl border border-slate-700 bg-[#0B1124] px-3 py-2 text-xs text-white"
                >
                  <option value="">كل طرق الدفع</option>
                  <option value="cash">نقدي</option>
                  <option value="bank_transfer">تحويل بنكي</option>
                  <option value="other">أخرى</option>
                </select>
                <select
                  value={ledgerGroupId}
                  onChange={(e) => setLedgerGroupId(e.target.value)}
                  className="rounded-xl border border-slate-700 bg-[#0B1124] px-3 py-2 text-xs text-white"
                >
                  <option value="">كل المجموعات</option>
                  {groups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </select>
                <select
                  value={ledgerTeacherId}
                  onChange={(e) => setLedgerTeacherId(e.target.value)}
                  className="rounded-xl border border-slate-700 bg-[#0B1124] px-3 py-2 text-xs text-white"
                >
                  <option value="">كل المدرسين</option>
                  {teachers.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.full_name}
                    </option>
                  ))}
                </select>
                <div className="flex gap-2">
                  <select
                    value={ledgerStatus}
                    onChange={(e) => setLedgerStatus(e.target.value)}
                    className="flex-1 rounded-xl border border-slate-700 bg-[#0B1124] px-2.5 py-2 text-xs text-white"
                  >
                    <option value="all">كل الحالات</option>
                    <option value="confirmed">مؤكدة فقط</option>
                    <option value="reversed">معكوسة فقط</option>
                  </select>
                  <button
                    type="submit"
                    className="rounded-xl bg-violet-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-violet-500"
                  >
                    تصفية
                  </button>
                </div>
              </form>

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs border-b border-slate-800 pb-3">
                <label className="inline-flex items-center gap-2 text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={ledgerUseMonth}
                    onChange={(e) => setLedgerUseMonth(e.target.checked)}
                    className="h-4 w-4 accent-violet-500"
                  />
                  <span>تقييد السجل بشهر {billingMonth} فقط</span>
                </label>
                <div className="flex items-center gap-4">
                  <span className="text-slate-400">
                    العمليات: <strong className="font-mono-num text-white">{ledgerPayments.length}</strong>
                  </span>
                  <span className="text-slate-400">
                    صافي المحصل:{' '}
                    <strong className="font-mono-num text-emerald-400">
                      {formatEGP(ledgerNetTotal, currencyLabel)}
                    </strong>
                  </span>
                </div>
              </div>

              {ledgerLoading ? (
                <div className="py-10 text-center text-xs text-slate-400">جاري تحميل سجل التحصيل...</div>
              ) : ledgerPayments.length === 0 ? (
                <div className="py-10 text-center text-xs text-slate-500">
                  لا توجد عمليات تحصيل مطابقة لمعايير البحث والتصفية.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-right text-xs">
                    <thead className="border-b border-slate-800 bg-[#0B1124] text-slate-400">
                      <tr>
                        <th className="py-3 px-3">رقم الإيصال</th>
                        <th className="py-3 px-3">التاريخ</th>
                        <th className="py-3 px-3">الطالب</th>
                        <th className="py-3 px-3">المجموعة / المدرس</th>
                        <th className="py-3 px-3">الشهر</th>
                        <th className="py-3 px-3">المبلغ</th>
                        <th className="py-3 px-3">الطريقة</th>
                        <th className="py-3 px-3">الحالة</th>
                        <th className="py-3 px-3 text-left">الإيصال</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {ledgerPayments.map((p) => (
                        <tr key={p.id} className="hover:bg-slate-800/20">
                          <td className="py-3 px-3 font-mono-num font-bold text-violet-300 whitespace-nowrap">
                            {p.transaction_number}
                          </td>
                          <td className="py-3 px-3 font-mono-num text-slate-300 whitespace-nowrap">
                            {p.payment_date}
                          </td>
                          <td className="py-3 px-3">
                            <div className="font-semibold text-white">{p.student_name}</div>
                            <div className="font-mono-num text-[11px] text-slate-400">{p.student_code}</div>
                          </td>
                          <td className="py-3 px-3">
                            <div className="text-slate-200">{p.group_name}</div>
                            <div className="text-[11px] text-slate-500">{p.teacher_name}</div>
                          </td>
                          <td className="py-3 px-3 font-mono-num text-slate-300 whitespace-nowrap">
                            {p.billing_month}
                          </td>
                          <td
                            className={`py-3 px-3 font-mono-num font-bold whitespace-nowrap ${
                              p.is_reversed ? 'line-through text-rose-400' : 'text-emerald-400'
                            }`}
                          >
                            {formatEGP(p.amount, currencyLabel)}
                          </td>
                          <td className="py-3 px-3 text-slate-400 whitespace-nowrap">
                            {PAYMENT_METHOD_LABELS[p.payment_method] || p.payment_method}
                          </td>
                          <td className="py-3 px-3 whitespace-nowrap">
                            {p.is_reversed ? (
                              <span className="text-rose-400 font-semibold">
                                معكوسة ({p.reversal_number})
                              </span>
                            ) : (
                              <span className="text-emerald-400 font-semibold">مؤكدة</span>
                            )}
                          </td>
                          <td className="py-3 px-3 text-left">
                            <button
                              type="button"
                              onClick={() => setReceiptPayment(p)}
                              title="عرض الإيصال"
                              className="inline-flex items-center justify-center rounded-lg border border-slate-700 bg-[#0B1124] p-1.5 text-slate-200 hover:border-violet-500"
                            >
                              <Printer className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {tab === 'outstanding' && (
            <div className="overflow-x-auto">
              <table className="w-full text-right text-xs">
                <thead className="border-b border-slate-800 bg-[#0B1124] text-slate-400">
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
                      <tr key={o.id} className="hover:bg-slate-800/20">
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
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  اختر الطالب لعرض كشف حسابه
                </label>
                <select
                  value={selectedStudentId}
                  onChange={(e) => setSelectedStudentId(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-[#0B1124] px-3 py-2.5 text-sm text-white"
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
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 rounded-xl border border-slate-800 bg-[#0B1124] p-4">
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
      )}

      {receiptPayment && (
        <PaymentReceiptModal
          payment={receiptPayment}
          centerName={centerName}
          currencyLabel={currencyLabel}
          receiptFooter={receiptFooter}
          onClose={() => setReceiptPayment(null)}
        />
      )}
    </div>
  );
};
