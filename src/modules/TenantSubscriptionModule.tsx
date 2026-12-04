import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  Clock,
  CreditCard,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import React, {useEffect, useState} from 'react';
import {ApiError, apiRequest} from '../lib/api';
import type {
  SubscriptionPaymentRecord,
  TenantInfo,
  TenantSubscriptionSummary,
} from '../types';
import {
  RENEWAL_PAYMENT_METHOD_LABELS,
  TENANT_SUB_STATUS_META,
  formatEGP,
  formatTimeArabic,
  getTodayStr,
} from '../types';

interface Props {
  onSubscriptionRefreshed?: (sub: TenantSubscriptionSummary) => void;
}

export const TenantSubscriptionModule: React.FC<Props> = ({onSubscriptionRefreshed}) => {
  const [loading, setLoading] = useState(true);
  const [tenant, setTenant] = useState<TenantInfo | null>(null);
  const [subscription, setSubscription] = useState<TenantSubscriptionSummary | null>(null);
  const [payments, setPayments] = useState<SubscriptionPaymentRecord[]>([]);

  const [periodMonths, setPeriodMonths] = useState<number>(1);
  const [amount, setAmount] = useState<string>('');
  const [paymentMethod, setPaymentMethod] = useState<string>('vodafone_cash');
  const [paymentDate, setPaymentDate] = useState<string>(getTodayStr());
  const [referenceNote, setReferenceNote] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);
  const [banner, setBanner] = useState<{type: 'success' | 'error'; text: string} | null>(null);

  const loadSubscription = () => {
    setLoading(true);
    apiRequest<{
      tenant: TenantInfo;
      subscription: TenantSubscriptionSummary;
      payments: SubscriptionPaymentRecord[];
    }>('/api/tenant/subscription')
      .then((res) => {
        setTenant(res.tenant);
        setSubscription(res.subscription);
        setPayments(res.payments || []);
        setAmount(String(res.subscription.monthly_price * periodMonths));
        if (onSubscriptionRefreshed) {
          onSubscriptionRefreshed(res.subscription);
        }
      })
      .catch((err) => {
        setBanner({
          type: 'error',
          text: err instanceof ApiError ? err.message : 'تعذر تحميل بيانات اشتراك المؤسسة.',
        });
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadSubscription();
  }, []);

  const handleMonthsChange = (months: number) => {
    const safeMonths = Math.max(1, Math.min(24, months));
    setPeriodMonths(safeMonths);
    if (subscription) {
      setAmount(String(subscription.monthly_price * safeMonths));
    }
  };

  const handleSubmitRenewal = async (e: React.FormEvent) => {
    e.preventDefault();
    setBanner(null);
    setSubmitting(true);
    try {
      const res = await apiRequest<{message: string}>('/api/tenant/subscription/renew-request', {
        method: 'POST',
        body: {
          period_months: periodMonths,
          amount: Number(amount),
          payment_method: paymentMethod,
          payment_date: paymentDate,
          reference_note: referenceNote,
        },
      });
      setBanner({type: 'success', text: res.message});
      setReferenceNote('');
      loadSubscription();
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'تعذر إرسال طلب تجديد الاشتراك.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  if (loading && !subscription) {
    return (
      <div className="rounded-2xl border border-slate-800 bg-[#0F172E] p-10 text-center text-sm text-slate-400">
        جاري تحميل بيانات اشتراك المؤسسة...
      </div>
    );
  }

  const sub = subscription;
  const statusMeta = sub
    ? TENANT_SUB_STATUS_META[sub.effective_status]
    : TENANT_SUB_STATUS_META.expired;
  const endDateDisplay =
    sub?.status === 'trial' && sub.trial_ends_at ? sub.trial_ends_at : sub?.current_period_end;
  const currencyLabel = sub?.currency === 'EGP' ? 'ج.م' : sub?.currency || 'ج.م';
  const pendingRequest = payments.find((p) => p.status === 'pending_review') || null;
  const isUnlimitedActive = Boolean(sub && sub.effective_status === 'active' && !endDateDisplay);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-xl sm:text-2xl font-bold text-white">
            اشتراك المؤسسة والتجديد
          </h2>
          <p className="text-xs sm:text-sm text-slate-400 mt-1">
            متابعة حالة اشتراك {tenant?.name || 'المؤسسة'} وإرسال طلبات التجديد اليدوي.
          </p>
        </div>
        <button
          type="button"
          onClick={loadSubscription}
          className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-[#0F172E] px-4 py-2 text-xs font-semibold text-slate-200 hover:border-violet-500/50 hover:text-white transition-colors"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>تحديث الحالة</span>
        </button>
      </div>

      {/* Lockout or Warning Callout */}
      {sub?.is_blocked && (
        <div className="rounded-2xl border border-rose-500/45 bg-rose-950/35 p-5 flex items-start gap-3.5">
          <ShieldAlert className="w-6 h-6 text-rose-400 shrink-0 mt-0.5" />
          <div className="space-y-1 text-xs sm:text-sm">
            <h3 className="font-bold text-rose-200">
              {sub.effective_status === 'suspended'
                ? 'تم إيقاف حساب المؤسسة مؤقتاً من قبل إدارة المنصة'
                : 'انتهى اشتراك المؤسسة — العمليات التشغيلية متوقفة مؤقتاً'}
            </h3>
            <p className="text-rose-200/85 leading-relaxed">
              جميع بيانات الطلاب والحضور والمدفوعات محفوظة بأمان تام ولم يتم حذف أي سجل. يمكنك إرسال طلب تجديد الاشتراك أدناه لإعادة تفعيل المؤسسة فور تأكيد الدفع.
            </p>
          </div>
        </div>
      )}

      {!sub?.is_blocked && sub?.is_expiring_soon && (
        <div className="rounded-2xl border border-amber-500/45 bg-amber-950/30 p-5 flex items-start gap-3.5">
          <AlertTriangle className="w-6 h-6 text-amber-400 shrink-0 mt-0.5" />
          <div className="space-y-1 text-xs sm:text-sm">
            <h3 className="font-bold text-amber-200">
              تنبيه: اقترب موعد انتهاء اشتراك المؤسسة ({sub.days_remaining} يوم متبقٍ)
            </h3>
            <p className="text-amber-200/85 leading-relaxed">
              يرجى إرسال طلب تجديد الاشتراك قبل انتهاء المدة لضمان استمرار العمل دون انقطاع.
            </p>
          </div>
        </div>
      )}

      {banner && (
        <div
          className={`rounded-xl border px-4 py-3 text-xs sm:text-sm ${
            banner.type === 'success'
              ? 'border-emerald-500/40 bg-emerald-950/35 text-emerald-200'
              : 'border-rose-500/40 bg-rose-950/35 text-rose-200'
          }`}
        >
          {banner.text}
        </div>
      )}

      {/* Status Summary Cards */}
      {sub && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className={`rounded-2xl border ${statusMeta.borderClass} ${statusMeta.bgClass} p-5`}>
            <div className="flex items-center justify-between">
              <span className="text-xs text-slate-300">حالة الاشتراك</span>
              {sub.is_blocked ? (
                <ShieldAlert className={`w-4 h-4 ${statusMeta.textClass}`} />
              ) : (
                <ShieldCheck className={`w-4 h-4 ${statusMeta.textClass}`} />
              )}
            </div>
            <p className={`mt-2.5 font-display text-xl font-bold ${statusMeta.textClass}`}>
              {statusMeta.label}
            </p>
            <p className="mt-1 text-[11px] text-slate-400 font-mono-num">
              {tenant?.slug ? `المعرّف: ${tenant.slug}` : ''}
            </p>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-[#0F172E] p-5">
            <div className="flex items-center justify-between">
              <span className="text-xs text-slate-400">الأيام المتبقية</span>
              <Clock className="w-4 h-4 text-sky-400" />
            </div>
            <p className="mt-2.5 font-mono-num text-2xl font-bold text-white">
              {isUnlimitedActive ? 'مفعّل' : sub.days_remaining > 0 ? `${sub.days_remaining} يوم` : '0 يوم'}
            </p>
            <p className="mt-1 text-[11px] text-slate-400">
              {isUnlimitedActive
                ? 'حساب نشط دون تاريخ انتهاء محدد'
                : sub.effective_status === 'trial'
                  ? 'ضمن الفترة التجريبية المجانية'
                  : 'مدة الاشتراك الحالية'}
            </p>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-[#0F172E] p-5">
            <div className="flex items-center justify-between">
              <span className="text-xs text-slate-400">تاريخ الانتهاء</span>
              <CalendarClock className="w-4 h-4 text-violet-400" />
            </div>
            <p className="mt-2.5 font-mono-num text-sm font-bold text-white">
              {endDateDisplay ? formatTimeArabic(endDateDisplay) : isUnlimitedActive ? 'غير محدد (نشط)' : '—'}
            </p>
            <p className="mt-1 text-[11px] text-slate-400">
              بداية الفترة: {sub.current_period_start ? formatTimeArabic(sub.current_period_start) : '—'}
            </p>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-[#0F172E] p-5">
            <div className="flex items-center justify-between">
              <span className="text-xs text-slate-400">سعر الاشتراك الشهري</span>
              <CreditCard className="w-4 h-4 text-emerald-400" />
            </div>
            <p className="mt-2.5 font-mono-num text-2xl font-bold text-emerald-300">
              {formatEGP(sub.monthly_price, currencyLabel)}
            </p>
            <p className="mt-1 text-[11px] text-slate-400">قابل للتجديد الشهري أو لعدة أشهر</p>
          </div>
        </div>
      )}

      {/* Renewal Form + Instructions */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <form
          onSubmit={handleSubmitRenewal}
          className="lg:col-span-6 rounded-2xl border border-slate-800 bg-[#0F172E] p-6 space-y-4"
        >
          <div className="border-b border-slate-800 pb-3">
            <h3 className="font-display text-base font-bold text-white">
              إرسال طلب تجديد / تأكيد دفع يدوي
            </h3>
            <p className="text-xs text-slate-400 mt-1">
              بعد تحويل قيمة الاشتراك، سجّل بيانات التحويل ليقوم صاحب المنصة بالمراجعة وتمديد الاشتراك فوراً.
            </p>
          </div>

          {pendingRequest && (
            <div className="rounded-xl border border-amber-500/40 bg-amber-950/30 p-3.5 text-xs text-amber-100 leading-relaxed flex items-start gap-2.5">
              <Clock className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <div>
                <span className="font-bold text-amber-200 block mb-0.5">
                  يوجد طلب تجديد قيد المراجعة حالياً (#{pendingRequest.id})
                </span>
                تم إرسال طلب بمبلغ{' '}
                <span className="font-mono-num font-bold">
                  {formatEGP(pendingRequest.amount, pendingRequest.currency === 'EGP' ? 'ج.م' : pendingRequest.currency)}
                </span>{' '}
                لمدة {pendingRequest.period_months} شهر بتاريخ {pendingRequest.payment_date}. لا يمكن إرسال طلب جديد قبل انتهاء مراجعة هذا الطلب.
              </div>
            </div>
          )}

          {sub?.renewal_instructions && (
            <div className="rounded-xl border border-violet-500/30 bg-violet-950/25 p-3.5 text-xs text-violet-100 leading-relaxed">
              <span className="font-bold text-violet-300 block mb-1">تعليمات الدفع والتحويل:</span>
              {sub.renewal_instructions}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                مدة التجديد (بالأشهر) *
              </label>
              <select
                value={periodMonths}
                onChange={(e) => handleMonthsChange(Number(e.target.value))}
                className="w-full rounded-xl border border-slate-700 bg-[#080E20] px-3 py-2.5 text-sm text-white focus:border-violet-500 focus:outline-none"
              >
                <option value={1}>شهر واحد (1)</option>
                <option value={3}>3 أشهر</option>
                <option value={6}>6 أشهر</option>
                <option value={12}>سنة كاملة (12 شهراً)</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                المبلغ المدفوع ({currencyLabel}) *
              </label>
              <input
                type="number"
                required
                min="1"
                step="0.01"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                className="w-full rounded-xl border border-slate-700 bg-[#080E20] px-3 py-2.5 text-sm font-mono-num text-white focus:border-violet-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                طريقة الدفع *
              </label>
              <select
                value={paymentMethod}
                onChange={(e) => setPaymentMethod(e.target.value)}
                className="w-full rounded-xl border border-slate-700 bg-[#080E20] px-3 py-2.5 text-sm text-white focus:border-violet-500 focus:outline-none"
              >
                {Object.entries(RENEWAL_PAYMENT_METHOD_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                تاريخ الدفع *
              </label>
              <input
                type="date"
                required
                value={paymentDate}
                onChange={(e) => setPaymentDate(e.target.value)}
                className="w-full rounded-xl border border-slate-700 bg-[#080E20] px-3 py-2.5 text-sm font-mono-num text-white focus:border-violet-500 focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-300 mb-1.5">
              رقم العملية / ملاحظة مرجعية (اختياري)
            </label>
            <textarea
              rows={2}
              placeholder="مثال: رقم التحويل أو رقم المحفظة المحوّل منها..."
              value={referenceNote}
              onChange={(e) => setReferenceNote(e.target.value)}
              className="w-full rounded-xl border border-slate-700 bg-[#080E20] px-3 py-2.5 text-sm text-white focus:border-violet-500 focus:outline-none"
            />
          </div>

          <button
            type="submit"
            disabled={submitting || Boolean(pendingRequest)}
            className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-l from-violet-600 to-indigo-600 px-5 py-2.5 text-sm font-bold text-white hover:from-violet-500 hover:to-indigo-500 disabled:opacity-50 disabled:cursor-not-allowed transition-all"
          >
            <Send className="w-4 h-4" />
            <span>
              {submitting
                ? 'جاري الإرسال...'
                : pendingRequest
                  ? 'يوجد طلب قيد المراجعة حالياً'
                  : 'إرسال طلب التجديد للمراجعة'}
            </span>
          </button>
        </form>

        {/* Payment History */}
        <div className="lg:col-span-6 rounded-2xl border border-slate-800 bg-[#0F172E] overflow-hidden flex flex-col">
          <div className="p-5 border-b border-slate-800">
            <h3 className="font-display text-base font-bold text-white">سجل مدفوعات وطلبات التجديد</h3>
            <p className="text-xs text-slate-400 mt-1">آخر 50 عملية دفع وطلب تجديد للمؤسسة</p>
          </div>
          <div className="overflow-x-auto flex-1">
            {payments.length === 0 ? (
              <div className="p-10 text-center text-xs text-slate-400">
                لا توجد طلبات تجديد أو مدفوعات مسجلة حتى الآن.
              </div>
            ) : (
              <table className="w-full text-right text-xs">
                <thead className="border-b border-slate-800 bg-[#0A1023] text-slate-400">
                  <tr>
                    <th className="py-3 px-3">التاريخ</th>
                    <th className="py-3 px-3">المبلغ / المدة</th>
                    <th className="py-3 px-3">الطريقة</th>
                    <th className="py-3 px-3">الحالة</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {payments.map((p) => (
                    <tr key={p.id} className="hover:bg-slate-800/25">
                      <td className="py-3 px-3 font-mono-num text-slate-300 whitespace-nowrap">
                        {p.payment_date}
                      </td>
                      <td className="py-3 px-3">
                        <div className="font-mono-num font-bold text-white">
                          {formatEGP(p.amount, p.currency === 'EGP' ? 'ج.م' : p.currency)}
                        </div>
                        <div className="text-[11px] text-slate-400">{p.period_months} شهر</div>
                      </td>
                      <td className="py-3 px-3 text-slate-300">
                        <div>{RENEWAL_PAYMENT_METHOD_LABELS[p.payment_method] || p.payment_method}</div>
                        {p.reference_note && (
                          <div className="text-[11px] text-slate-500 truncate max-w-[160px]">
                            {p.reference_note}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        {p.status === 'approved' && (
                          <span className="inline-flex items-center gap-1 font-semibold text-emerald-400">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>معتمد</span>
                          </span>
                        )}
                        {p.status === 'pending_review' && (
                          <span className="inline-flex items-center gap-1 font-semibold text-amber-300">
                            <Clock className="w-3.5 h-3.5" />
                            <span>قيد المراجعة</span>
                          </span>
                        )}
                        {p.status === 'rejected' && (
                          <div>
                            <span className="inline-flex items-center gap-1 font-semibold text-rose-400">
                              <XCircle className="w-3.5 h-3.5" />
                              <span>مرفوض</span>
                            </span>
                            {p.rejection_reason && (
                              <p className="text-[10px] text-rose-300/80 mt-0.5 max-w-[150px] whitespace-normal">
                                {p.rejection_reason}
                              </p>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
