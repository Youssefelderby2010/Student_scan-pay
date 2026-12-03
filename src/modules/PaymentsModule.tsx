import {FileText, Printer, RotateCcw, Search, X} from 'lucide-react';
import React, {useEffect, useMemo, useState} from 'react';
import {ApiError, apiRequest} from '../lib/api';
import {exportReceiptPdf} from '../lib/exportUtils';
import type {AuthUser, MonthlyFeeRecord, PaymentRecord, StudentRecord} from '../types';
import {
  PAYMENT_METHOD_LABELS,
  formatEGP,
  getCurrentMonthStr,
  getTodayStr,
} from '../types';

interface Props {
  user: AuthUser;
  centerName: string;
  currencyLabel: string;
  receiptFooter: string;
  prefillFee?: MonthlyFeeRecord | null;
  onClearPrefill?: () => void;
}

export const PaymentsModule: React.FC<Props> = ({
  user,
  centerName,
  currencyLabel,
  receiptFooter,
  prefillFee,
  onClearPrefill,
}) => {
  const [students, setStudents] = useState<StudentRecord[]>([]);
  const [payments, setPayments] = useState<PaymentRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [filterMonth, setFilterMonth] = useState('');
  const [banner, setBanner] = useState<{type: 'success' | 'error'; text: string} | null>(null);

  // Payment Registration Form
  const [selectedStudentId, setSelectedStudentId] = useState('');
  const [selectedGroupId, setSelectedGroupId] = useState('');
  const [billingMonth, setBillingMonth] = useState(getCurrentMonthStr());
  const [amount, setAmount] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<'cash' | 'bank_transfer' | 'other'>('cash');
  const [paymentDate, setPaymentDate] = useState(getTodayStr());
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Receipt modal & Reversal modal
  const [receiptPayment, setReceiptPayment] = useState<PaymentRecord | null>(null);
  const [reverseTarget, setReverseTarget] = useState<PaymentRecord | null>(null);
  const [reverseReason, setReverseReason] = useState('');
  const [reversing, setReversing] = useState(false);

  const canRecord = user.role === 'admin' || user.role === 'accountant';

  const loadData = () => {
    setLoading(true);
    const params = new URLSearchParams();
    if (filterMonth) params.set('billing_month', filterMonth);
    if (search.trim()) params.set('search', search.trim());

    Promise.all([
      apiRequest<{students: StudentRecord[]}>('/api/students?status=approved'),
      apiRequest<{payments: PaymentRecord[]}>(`/api/payments?${params.toString()}`),
    ])
      .then(([sRes, pRes]) => {
        setStudents(sRes.students);
        setPayments(pRes.payments);
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadData();
  }, [filterMonth]);

  useEffect(() => {
    if (prefillFee) {
      setSelectedStudentId(String(prefillFee.student_id));
      setSelectedGroupId(String(prefillFee.group_id));
      setBillingMonth(prefillFee.billing_month);
      setAmount(String(prefillFee.remaining_amount));
      onClearPrefill?.();
    }
  }, [prefillFee]);

  const selectedStudent = useMemo(
    () => students.find((s) => String(s.id) === selectedStudentId),
    [students, selectedStudentId]
  );

  const studentGroups = selectedStudent?.groups || [];
  const selectedGroupLink = studentGroups.find((g) => String(g.group_id) === selectedGroupId);

  const handleStudentChange = (sid: string) => {
    setSelectedStudentId(sid);
    const st = students.find((s) => String(s.id) === sid);
    if (st && st.groups && st.groups.length > 0) {
      const firstG = st.groups[0];
      setSelectedGroupId(String(firstG.group_id));
      setAmount(String(firstG.custom_monthly_fee ?? st.custom_monthly_fee ?? firstG.monthly_fee));
    } else {
      setSelectedGroupId('');
      setAmount('');
    }
  };

  const handleGroupChange = (gid: string) => {
    setSelectedGroupId(gid);
    const grp = studentGroups.find((g) => String(g.group_id) === gid);
    if (grp) {
      setAmount(String(grp.custom_monthly_fee ?? selectedStudent?.custom_monthly_fee ?? grp.monthly_fee));
    }
  };

  const handleSubmitPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setBanner(null);
    try {
      const res = await apiRequest<{payment: PaymentRecord; message: string}>('/api/payments', {
        method: 'POST',
        body: {
          student_id: Number(selectedStudentId),
          group_id: Number(selectedGroupId),
          billing_month: billingMonth,
          amount: Number(amount),
          payment_method: paymentMethod,
          payment_date: paymentDate,
          notes,
        },
      });
      setBanner({type: 'success', text: res.message});
      setReceiptPayment(res.payment);
      setNotes('');
      loadData();
    } catch (err) {
      setBanner({type: 'error', text: err instanceof ApiError ? err.message : 'تعذر تسجيل الدفعة.'});
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmReverse = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reverseTarget) return;
    setReversing(true);
    setBanner(null);
    try {
      const res = await apiRequest<{message: string}>(`/api/payments/${reverseTarget.id}/reverse`, {
        method: 'POST',
        body: {reason: reverseReason},
      });
      setBanner({type: 'success', text: res.message});
      setReverseTarget(null);
      setReverseReason('');
      loadData();
    } catch (err) {
      setBanner({type: 'error', text: err instanceof ApiError ? err.message : 'تعذر تنفيذ قيد العكس.'});
    } finally {
      setReversing(false);
    }
  };

  return (
    <div className="space-y-6">
      {banner && (
        <div
          className={`no-print rounded-lg border px-4 py-3 text-xs ${
            banner.type === 'success'
              ? 'border-emerald-500/40 bg-emerald-950/40 text-emerald-200'
              : 'border-rose-500/40 bg-rose-950/40 text-rose-200'
          }`}
        >
          {banner.text}
        </div>
      )}

      {/* Payment Registration Form */}
      {canRecord && (
        <form
          onSubmit={handleSubmitPayment}
          className="no-print rounded-xl border border-slate-800 bg-[#111831] p-6 space-y-5"
        >
          <div className="border-b border-slate-800 pb-3">
            <h2 className="font-display text-base font-bold text-white">تسجيل دفعة مالية جديدة (كامل أو جزئي)</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              تُحفظ المعاملة فوراً داخل معاملة قاعدة بيانات آمنة مع توليد رقم عملية فريد وإيصال PDF قابل للطباعة.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">الطالب *</label>
              <select
                required
                value={selectedStudentId}
                onChange={(e) => handleStudentChange(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2.5 text-sm text-white focus:border-violet-500 focus:outline-none"
              >
                <option value="">— اختر الطالب —</option>
                {students.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.student_code} — {s.full_name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">كود الطالب الدائم</label>
              <input
                type="text"
                readOnly
                value={selectedStudent?.student_code || '—'}
                className="w-full rounded-lg border border-slate-800 bg-[#070B19] px-3 py-2.5 text-sm font-mono-num text-violet-300"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">المجموعة الدراسية *</label>
              <select
                required
                value={selectedGroupId}
                onChange={(e) => handleGroupChange(e.target.value)}
                disabled={!selectedStudent}
                className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2.5 text-sm text-white disabled:opacity-50"
              >
                <option value="">— اختر المجموعة —</option>
                {studentGroups.map((g) => (
                  <option key={g.group_id} value={g.group_id}>
                    {g.group_name} ({formatEGP(g.custom_monthly_fee ?? g.monthly_fee, currencyLabel)})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">المعلم</label>
              <input
                type="text"
                readOnly
                value={selectedGroupLink?.teacher_name || '—'}
                className="w-full rounded-lg border border-slate-800 bg-[#070B19] px-3 py-2.5 text-sm text-slate-300"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">شهر الاشتراك *</label>
              <input
                type="month"
                required
                value={billingMonth}
                onChange={(e) => setBillingMonth(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2.5 text-sm font-mono-num text-white"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                المبلغ المستلم ({currencyLabel}) *
              </label>
              <input
                type="number"
                required
                min="1"
                step="0.5"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2.5 text-sm font-mono-num font-bold text-emerald-300 focus:border-violet-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">طريقة الدفع *</label>
              <select
                value={paymentMethod}
                onChange={(e) => setPaymentMethod(e.target.value as typeof paymentMethod)}
                className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2.5 text-sm text-white"
              >
                <option value="cash">نقدي (كاش)</option>
                <option value="bank_transfer">تحويل بنكي / إنستاباي</option>
                <option value="other">طريقة أخرى</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">تاريخ السداد *</label>
              <input
                type="date"
                required
                value={paymentDate}
                onChange={(e) => setPaymentDate(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2.5 text-sm font-mono-num text-white"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">ملاحظات (اختياري)</label>
              <input
                type="text"
                placeholder="مثال: دفعة أولى"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2.5 text-sm text-white"
              />
            </div>
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={submitting || !selectedStudentId || !selectedGroupId}
              className="rounded-lg bg-violet-600 px-7 py-2.5 text-sm font-bold text-white hover:bg-violet-500 disabled:opacity-50 transition-colors"
            >
              {submitting ? 'جاري حفظ العملية...' : 'تسجيل الدفعة وإصدار الإيصال'}
            </button>
          </div>
        </form>
      )}

      {/* Payments History */}
      <div className="no-print rounded-xl border border-slate-800 bg-[#111831] overflow-hidden">
        <div className="p-4 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <h3 className="font-display text-base font-bold text-white">سجل المدفوعات والمعاملات</h3>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              loadData();
            }}
            className="flex flex-wrap items-center gap-2"
          >
            <input
              type="month"
              value={filterMonth}
              onChange={(e) => setFilterMonth(e.target.value)}
              className="rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-1.5 text-xs font-mono-num text-white"
            />
            {filterMonth && (
              <button
                type="button"
                onClick={() => setFilterMonth('')}
                className="text-xs text-slate-400 hover:text-white px-2"
              >
                الكل
              </button>
            )}
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute right-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="رقم العملية أو الطالب..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="rounded-lg border border-slate-700 bg-[#0B1124] pr-8 pl-3 py-1.5 text-xs text-white"
              />
            </div>
            <button type="submit" className="rounded-lg bg-slate-800 px-3 py-1.5 text-xs text-white">
              بحث
            </button>
          </form>
        </div>

        {loading ? (
          <div className="p-10 text-center text-sm text-slate-400">جاري تحميل المدفوعات...</div>
        ) : payments.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-400">لا توجد معاملات مالية مسجلة.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs">
              <thead className="border-b border-slate-800 bg-[#0D142B] text-slate-400">
                <tr>
                  <th className="py-3 px-3">رقم العملية</th>
                  <th className="py-3 px-3">التاريخ</th>
                  <th className="py-3 px-3">الطالب</th>
                  <th className="py-3 px-3">المجموعة / المعلم</th>
                  <th className="py-3 px-3">الشهر</th>
                  <th className="py-3 px-3">المبلغ</th>
                  <th className="py-3 px-3">الطريقة</th>
                  <th className="py-3 px-3">الحالة</th>
                  <th className="py-3 px-3 text-left">إيصال / عكس</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {payments.map((p) => (
                  <tr key={p.id} className="hover:bg-slate-800/25">
                    <td className="py-3 px-3 font-mono-num font-bold text-violet-300 whitespace-nowrap">
                      {p.transaction_number}
                    </td>
                    <td className="py-3 px-3 font-mono-num text-slate-300 whitespace-nowrap">{p.payment_date}</td>
                    <td className="py-3 px-3">
                      <div className="font-semibold text-white">{p.student_name}</div>
                      <div className="font-mono-num text-[11px] text-slate-400">{p.student_code}</div>
                    </td>
                    <td className="py-3 px-3 text-slate-300">
                      <div>{p.group_name}</div>
                      <div className="text-[11px] text-slate-500">{p.teacher_name}</div>
                    </td>
                    <td className="py-3 px-3 font-mono-num text-slate-300 whitespace-nowrap">{p.billing_month}</td>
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
                        <span className="text-rose-400 font-semibold" title={p.reversal_reason || ''}>
                          معكوسة ({p.reversal_number})
                        </span>
                      ) : (
                        <span className="text-emerald-400 font-semibold">مؤكدة</span>
                      )}
                    </td>
                    <td className="py-3 px-3">
                      <div className="flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => setReceiptPayment(p)}
                          title="عرض وطباعة الإيصال"
                          className="rounded-md border border-slate-700 bg-[#0B1124] p-1.5 text-slate-200 hover:border-violet-500"
                        >
                          <Printer className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => exportReceiptPdf(p, centerName, receiptFooter, currencyLabel)}
                          title="تصدير الإيصال PDF"
                          className="rounded-md border border-slate-700 bg-[#0B1124] p-1.5 text-violet-300 hover:border-violet-500"
                        >
                          <FileText className="w-3.5 h-3.5" />
                        </button>
                        {canRecord && !p.is_reversed && (
                          <button
                            type="button"
                            onClick={() => {
                              setReverseTarget(p);
                              setReverseReason('');
                            }}
                            title="إجراء قيد عكس مالي (دون حذف السجل)"
                            className="rounded-md border border-rose-500/30 bg-rose-950/30 p-1.5 text-rose-300 hover:bg-rose-950/60"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Printable Receipt Modal */}
      {receiptPayment && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 print:static print:bg-white print:p-0">
          <div className="w-full max-w-md rounded-xl border border-slate-700 bg-[#0F172A] shadow-2xl overflow-hidden print:max-w-none print:border print:border-slate-300 print:bg-white print:text-slate-900">
            <div className="bg-[#1B1740] p-5 text-center border-b border-violet-500/30 print:bg-slate-900 print:text-white">
              <h3 className="font-display text-lg font-bold text-white">{centerName}</h3>
              <p className="text-xs text-violet-200 mt-1">إيصال سداد اشتراك شهري</p>
            </div>
            <div className="p-6 space-y-3 text-xs">
              <div className="flex justify-between border-b border-slate-800 pb-2 print:border-slate-200">
                <span className="text-slate-400 print:text-slate-600">رقم العملية</span>
                <span className="font-mono-num font-bold text-violet-300 print:text-slate-900">
                  {receiptPayment.transaction_number}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400 print:text-slate-600">الطالب</span>
                <span className="font-bold text-white print:text-slate-900">{receiptPayment.student_name}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400 print:text-slate-600">الرقم التعريفي</span>
                <span className="font-mono-num text-white print:text-slate-900">{receiptPayment.student_code}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400 print:text-slate-600">المجموعة</span>
                <span className="text-white print:text-slate-900">{receiptPayment.group_name}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400 print:text-slate-600">المعلم</span>
                <span className="text-white print:text-slate-900">{receiptPayment.teacher_name}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400 print:text-slate-600">شهر الاشتراك</span>
                <span className="font-mono-num text-white print:text-slate-900">{receiptPayment.billing_month}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400 print:text-slate-600">تاريخ السداد</span>
                <span className="font-mono-num text-white print:text-slate-900">{receiptPayment.payment_date}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400 print:text-slate-600">طريقة الدفع</span>
                <span className="text-white print:text-slate-900">
                  {PAYMENT_METHOD_LABELS[receiptPayment.payment_method] || receiptPayment.payment_method}
                </span>
              </div>
              <div className="flex justify-between border-t border-slate-800 pt-3 text-sm print:border-slate-200">
                <span className="font-bold text-slate-200 print:text-slate-800">المبلغ المدفوع</span>
                <span className="font-mono-num font-bold text-emerald-400 print:text-slate-900">
                  {formatEGP(receiptPayment.amount, currencyLabel)}
                </span>
              </div>
              {receiptPayment.fee_remaining_amount !== undefined && (
                <div className="flex justify-between">
                  <span className="text-slate-400 print:text-slate-600">الرصيد المتبقي للشهر</span>
                  <span className="font-mono-num font-bold text-rose-400 print:text-slate-900">
                    {formatEGP(receiptPayment.fee_remaining_amount, currencyLabel)}
                  </span>
                </div>
              )}
              <p className="pt-3 border-t border-slate-800 text-center text-[11px] text-slate-400 print:border-slate-200 print:text-slate-600">
                {receiptFooter}
              </p>

              <div className="no-print pt-3 flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => exportReceiptPdf(receiptPayment, centerName, receiptFooter, currencyLabel)}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg border border-violet-500/40 bg-violet-950/30 py-2 text-xs font-semibold text-violet-200 hover:bg-violet-900/50"
                >
                  <FileText className="w-3.5 h-3.5" />
                  <span>تصدير PDF</span>
                </button>
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg bg-violet-600 py-2 text-xs font-bold text-white hover:bg-violet-500"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>طباعة</span>
                </button>
                <button
                  type="button"
                  onClick={() => setReceiptPayment(null)}
                  className="rounded-lg border border-slate-700 px-3 py-2 text-xs text-slate-300"
                >
                  إغلاق
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Reversal Modal */}
      {reverseTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div className="w-full max-w-md rounded-xl border border-rose-500/40 bg-[#0F172A] p-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h3 className="font-display text-base font-bold text-white">
                تنفيذ قيد عكس مالي ({reverseTarget.transaction_number})
              </h3>
              <button type="button" onClick={() => setReverseTarget(null)} className="text-slate-400 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              لا يتم حذف السجلات المالية أبداً. سيتم إنشاء قيد عكس معتمد بقيمة{' '}
              <span className="font-mono-num font-bold text-rose-300">
                {formatEGP(reverseTarget.amount, currencyLabel)}
              </span>{' '}
              وإعادة حساب الرصيد المتبقي للطالب تلقائياً.
            </p>
            <form onSubmit={handleConfirmReverse} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">سبب قيد العكس *</label>
                <textarea
                  required
                  minLength={4}
                  rows={3}
                  placeholder="مثال: إدخال مبلغ خاطئ أو تسجيل مكرر"
                  value={reverseReason}
                  onChange={(e) => setReverseReason(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-[#0B1124] p-3 text-sm text-white"
                />
              </div>
              <div className="flex justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setReverseTarget(null)}
                  className="rounded-lg border border-slate-700 px-4 py-2 text-xs text-slate-300"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={reversing}
                  className="rounded-lg bg-rose-600 px-5 py-2 text-xs font-bold text-white hover:bg-rose-500"
                >
                  {reversing ? 'جاري التنفيذ...' : 'تأكيد العكس المالي'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
