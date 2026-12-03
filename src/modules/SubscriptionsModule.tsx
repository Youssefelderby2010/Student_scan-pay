import {CalendarPlus, CreditCard, Edit3, Search, X} from 'lucide-react';
import React, {useEffect, useState} from 'react';
import {ApiError, apiRequest} from '../lib/api';
import type {AuthUser, GroupRecord, MonthlyFeeRecord} from '../types';
import {SUBSCRIPTION_STATUS_META, formatEGP, getCurrentMonthStr} from '../types';

interface Props {
  user: AuthUser;
  currencyLabel: string;
  onQuickPay: (fee: MonthlyFeeRecord) => void;
}

export const SubscriptionsModule: React.FC<Props> = ({user, currencyLabel, onQuickPay}) => {
  const [billingMonth, setBillingMonth] = useState(getCurrentMonthStr());
  const [groupId, setGroupId] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [subscriptions, setSubscriptions] = useState<MonthlyFeeRecord[]>([]);
  const [groups, setGroups] = useState<GroupRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [banner, setBanner] = useState<{type: 'success' | 'error'; text: string} | null>(null);

  // Edit fee / discount / exemption modal
  const [editingFee, setEditingFee] = useState<MonthlyFeeRecord | null>(null);
  const [baseAmount, setBaseAmount] = useState('');
  const [discountAmount, setDiscountAmount] = useState('');
  const [isExempt, setIsExempt] = useState(false);
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);

  const canManage = user.role === 'admin' || user.role === 'accountant';

  const loadData = () => {
    setLoading(true);
    const params = new URLSearchParams();
    if (billingMonth) params.set('billing_month', billingMonth);
    if (groupId) params.set('group_id', groupId);
    if (statusFilter !== 'all') params.set('status', statusFilter);
    if (search.trim()) params.set('search', search.trim());

    Promise.all([
      apiRequest<{subscriptions: MonthlyFeeRecord[]}>(`/api/subscriptions?${params.toString()}`),
      apiRequest<{groups: GroupRecord[]}>('/api/groups'),
    ])
      .then(([sRes, gRes]) => {
        setSubscriptions(sRes.subscriptions);
        setGroups(gRes.groups);
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadData();
  }, [billingMonth, groupId, statusFilter]);

  const handleGenerateMonth = async () => {
    setGenerating(true);
    setBanner(null);
    try {
      const res = await apiRequest<{message: string}>('/api/subscriptions/generate', {
        method: 'POST',
        body: {
          billing_month: billingMonth || getCurrentMonthStr(),
          group_id: groupId ? Number(groupId) : null,
        },
      });
      setBanner({type: 'success', text: res.message});
      loadData();
    } catch (err) {
      setBanner({type: 'error', text: err instanceof ApiError ? err.message : 'تعذر توليد الاشتراكات.'});
    } finally {
      setGenerating(false);
    }
  };

  const openEditFee = (fee: MonthlyFeeRecord) => {
    setEditingFee(fee);
    setBaseAmount(String(fee.base_amount));
    setDiscountAmount(String(fee.discount_amount));
    setIsExempt(fee.is_exempt === 1);
    setNotes(fee.notes || '');
  };

  const handleSaveFee = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingFee) return;
    setSaving(true);
    setBanner(null);
    try {
      const res = await apiRequest<{message: string}>(`/api/subscriptions/${editingFee.id}`, {
        method: 'PUT',
        body: {
          base_amount: Number(baseAmount),
          discount_amount: Number(discountAmount),
          is_exempt: isExempt,
          notes,
        },
      });
      setBanner({type: 'success', text: res.message});
      setEditingFee(null);
      loadData();
    } catch (err) {
      setBanner({type: 'error', text: err instanceof ApiError ? err.message : 'تعذر تعديل الاشتراك.'});
    } finally {
      setSaving(false);
    }
  };

  const totals = subscriptions.reduce(
    (acc, s) => {
      acc.billed += s.final_amount;
      acc.paid += s.paid_amount;
      acc.remaining += s.remaining_amount;
      return acc;
    },
    {billed: 0, paid: 0, remaining: 0}
  );

  return (
    <div className="space-y-5">
      {/* Toolbar */}
      <div className="rounded-xl border border-slate-800 bg-[#111831] p-4 flex flex-wrap items-center justify-between gap-3">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            loadData();
          }}
          className="flex flex-wrap items-center gap-2.5 flex-1"
        >
          <input
            type="month"
            value={billingMonth}
            onChange={(e) => setBillingMonth(e.target.value)}
            className="rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-xs font-mono-num text-white"
          />
          <button
            type="button"
            onClick={() => setBillingMonth('')}
            className="rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-xs text-slate-300 hover:text-white"
          >
            كل الأشهر التاريخية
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
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-xs text-white"
          >
            <option value="all">كل الحالات</option>
            <option value="unpaid">غير مدفوع</option>
            <option value="partial">مدفوع جزئياً</option>
            <option value="paid">مدفوع بالكامل</option>
            <option value="exempt">معفى</option>
          </select>
          <div className="relative min-w-[170px] flex-1">
            <Search className="w-4 h-4 text-slate-500 absolute right-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="بحث بالطالب أو الكود..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-[#0B1124] pr-9 pl-3 py-2 text-xs text-white"
            />
          </div>
          <button type="submit" className="rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-xs text-white">
            بحث
          </button>
        </form>

        {canManage && (
          <button
            type="button"
            disabled={generating}
            onClick={handleGenerateMonth}
            className="inline-flex items-center gap-2 rounded-lg bg-violet-600 px-4 py-2 text-xs font-bold text-white hover:bg-violet-500 disabled:opacity-50"
          >
            <CalendarPlus className="w-4 h-4" />
            <span>
              {generating
                ? 'جاري التوليد...'
                : `توليد اشتراكات ${billingMonth || getCurrentMonthStr()}`}
            </span>
          </button>
        )}
      </div>

      {/* Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="rounded-xl border border-slate-800 bg-[#111831] p-4">
          <p className="text-xs text-slate-400">إجمالي المستحق ({subscriptions.length} سجل)</p>
          <p className="mt-1 font-mono-num text-xl font-bold text-white">
            {formatEGP(totals.billed, currencyLabel)}
          </p>
        </div>
        <div className="rounded-xl border border-slate-800 bg-[#111831] p-4">
          <p className="text-xs text-slate-400">إجمالي المحصل</p>
          <p className="mt-1 font-mono-num text-xl font-bold text-emerald-400">
            {formatEGP(totals.paid, currencyLabel)}
          </p>
        </div>
        <div className="rounded-xl border border-slate-800 bg-[#111831] p-4">
          <p className="text-xs text-slate-400">إجمالي المتبقي</p>
          <p className="mt-1 font-mono-num text-xl font-bold text-rose-400">
            {formatEGP(totals.remaining, currencyLabel)}
          </p>
        </div>
      </div>

      {banner && (
        <div
          className={`rounded-lg border px-4 py-3 text-xs ${
            banner.type === 'success'
              ? 'border-emerald-500/40 bg-emerald-950/40 text-emerald-200'
              : 'border-rose-500/40 bg-rose-950/40 text-rose-200'
          }`}
        >
          {banner.text}
        </div>
      )}

      {/* Table */}
      <div className="rounded-xl border border-slate-800 bg-[#111831] overflow-hidden">
        {loading ? (
          <div className="p-10 text-center text-sm text-slate-400">جاري تحميل الاشتراكات...</div>
        ) : subscriptions.length === 0 ? (
          <div className="p-12 text-center">
            <p className="text-sm font-semibold text-white">لا توجد اشتراكات لهذا الشهر</p>
            <p className="text-xs text-slate-400 mt-1">
              اضغط على «توليد اشتراكات» لإنشاء التزامات الشهر لجميع الطلاب المسكنين دون حذف أي أشهر سابقة.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs">
              <thead className="border-b border-slate-800 bg-[#0D142B] text-slate-400">
                <tr>
                  <th className="py-3 px-3">الشهر</th>
                  <th className="py-3 px-3">الطالب</th>
                  <th className="py-3 px-3">المجموعة</th>
                  <th className="py-3 px-3">الأساسي</th>
                  <th className="py-3 px-3">الخصم</th>
                  <th className="py-3 px-3">الصافي</th>
                  <th className="py-3 px-3">المدفوع</th>
                  <th className="py-3 px-3">المتبقي</th>
                  <th className="py-3 px-3">الحالة</th>
                  {canManage && <th className="py-3 px-3 text-left">إجراءات</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {subscriptions.map((sub) => {
                  const meta = SUBSCRIPTION_STATUS_META[sub.status] || SUBSCRIPTION_STATUS_META.unpaid;
                  return (
                    <tr key={sub.id} className="hover:bg-slate-800/25">
                      <td className="py-3 px-3 font-mono-num text-white whitespace-nowrap">{sub.billing_month}</td>
                      <td className="py-3 px-3">
                        <div className="font-semibold text-white">{sub.student_name}</div>
                        <div className="font-mono-num text-[11px] text-violet-300">{sub.student_code}</div>
                      </td>
                      <td className="py-3 px-3 text-slate-300">
                        <div>{sub.group_name}</div>
                        <div className="text-[11px] text-slate-500">{sub.teacher_name}</div>
                      </td>
                      <td className="py-3 px-3 font-mono-num text-slate-300 whitespace-nowrap">
                        {formatEGP(sub.base_amount, currencyLabel)}
                      </td>
                      <td className="py-3 px-3 font-mono-num text-amber-300 whitespace-nowrap">
                        {sub.discount_amount > 0 ? formatEGP(sub.discount_amount, currencyLabel) : '—'}
                      </td>
                      <td className="py-3 px-3 font-mono-num font-bold text-white whitespace-nowrap">
                        {formatEGP(sub.final_amount, currencyLabel)}
                      </td>
                      <td className="py-3 px-3 font-mono-num text-emerald-400 whitespace-nowrap">
                        {formatEGP(sub.paid_amount, currencyLabel)}
                      </td>
                      <td className="py-3 px-3 font-mono-num font-bold text-rose-400 whitespace-nowrap">
                        {formatEGP(sub.remaining_amount, currencyLabel)}
                      </td>
                      <td className={`py-3 px-3 font-semibold whitespace-nowrap ${meta.textClass}`}>
                        {meta.label}
                      </td>
                      {canManage && (
                        <td className="py-3 px-3">
                          <div className="flex items-center justify-end gap-1.5">
                            {sub.remaining_amount > 0 && sub.is_exempt === 0 && (
                              <button
                                type="button"
                                onClick={() => onQuickPay(sub)}
                                className="inline-flex items-center gap-1 rounded-md bg-emerald-600/90 px-2.5 py-1.5 text-[11px] font-bold text-white hover:bg-emerald-500"
                              >
                                <CreditCard className="w-3.5 h-3.5" />
                                <span>سداد</span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => openEditFee(sub)}
                              title="تعديل المبلغ / الخصم / الإعفاء"
                              className="rounded-md border border-slate-700 bg-[#0B1124] p-1.5 text-slate-300 hover:text-white"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Edit Subscription Modal */}
      {editingFee && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-700 bg-[#0F172A] p-6 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3 mb-4">
              <div>
                <h3 className="font-display text-base font-bold text-white">تعديل الاشتراك / الخصم / الإعفاء</h3>
                <p className="text-xs text-slate-400">
                  {editingFee.student_name} · {editingFee.group_name} ({editingFee.billing_month})
                </p>
              </div>
              <button type="button" onClick={() => setEditingFee(null)} className="text-slate-400 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSaveFee} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">
                  قيمة الاشتراك الأساسية ({currencyLabel})
                </label>
                <input
                  type="number"
                  min="0"
                  step="1"
                  required
                  value={baseAmount}
                  onChange={(e) => setBaseAmount(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-sm font-mono-num text-white"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">
                  قيمة الخصم ({currencyLabel})
                </label>
                <input
                  type="number"
                  min="0"
                  step="1"
                  required
                  value={discountAmount}
                  onChange={(e) => setDiscountAmount(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-sm font-mono-num text-white"
                />
              </div>
              <label className="flex items-center gap-2.5 text-xs font-semibold text-sky-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isExempt}
                  onChange={(e) => setIsExempt(e.target.checked)}
                  className="h-4 w-4 accent-sky-500"
                />
                <span>إعفاء الطالب من رسوم هذا الشهر بالكامل (معفى)</span>
              </label>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">ملاحظات</label>
                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-sm text-white"
                />
              </div>
              <div className="flex justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingFee(null)}
                  className="rounded-lg border border-slate-700 px-4 py-2 text-xs font-semibold text-slate-300"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-lg bg-violet-600 px-5 py-2 text-xs font-bold text-white hover:bg-violet-500"
                >
                  {saving ? 'جاري الحفظ...' : 'حفظ التعديلات'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
