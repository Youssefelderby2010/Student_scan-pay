import {
  AlertTriangle,
  Building2,
  CalendarPlus,
  CheckCircle2,
  CreditCard,
  Eye,
  KeyRound,
  PauseCircle,
  PlayCircle,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  ShieldCheck,
  UserPlus,
  Users,
  Wallet,
  X,
  XCircle,
} from 'lucide-react';
import React, {useEffect, useMemo, useState} from 'react';
import {ApiError, apiRequest} from '../lib/api';
import type {
  PlatformOverviewResponse,
  SubscriptionPaymentRecord,
  TenantInfo,
  TenantListItem,
  TenantSubscriptionSummary,
  UserRole,
} from '../types';
import {
  RENEWAL_PAYMENT_METHOD_LABELS,
  ROLE_LABELS,
  TENANT_SUB_STATUS_META,
  formatEGP,
  formatTimeArabic,
  getTodayStr,
} from '../types';

interface TenantDetailUser {
  id: number;
  username: string;
  full_name: string;
  phone: string;
  role: UserRole;
  status: string;
  created_at: string;
  is_super_admin: number;
}

interface TenantDetailResponse {
  tenant: TenantInfo;
  subscription: TenantSubscriptionSummary;
  users: TenantDetailUser[];
  counts: {students: number; teachers: number; groups: number; payments: number};
  payments: SubscriptionPaymentRecord[];
}

type SuperTab = 'overview' | 'tenants' | 'create' | 'subscriptions';

export const SuperAdminModule: React.FC = () => {
  const [tab, setTab] = useState<SuperTab>('overview');
  const [loading, setLoading] = useState(true);
  const [banner, setBanner] = useState<{type: 'success' | 'error'; text: string} | null>(null);

  const [overview, setOverview] = useState<PlatformOverviewResponse | null>(null);
  const [tenants, setTenants] = useState<TenantListItem[]>([]);
  const [allPayments, setAllPayments] = useState<SubscriptionPaymentRecord[]>([]);

  // Search & filter
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'trial' | 'expired' | 'suspended'>('all');

  // Platform Pricing form
  const [defaultPrice, setDefaultPrice] = useState('300');
  const [trialDays, setTrialDays] = useState('7');
  const [warningDays, setWarningDays] = useState('3');
  const [renewalInstructions, setRenewalInstructions] = useState('');
  const [savingPricing, setSavingPricing] = useState(false);

  // Create Tenant form
  const [newName, setNewName] = useState('');
  const [newSlug, setNewSlug] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newAddress, setNewAddress] = useState('');
  const [newPlanMode, setNewPlanMode] = useState<'trial' | 'active'>('trial');
  const [newPeriodMonths, setNewPeriodMonths] = useState('1');
  const [newMonthlyPrice, setNewMonthlyPrice] = useState('');
  const [newAdminName, setNewAdminName] = useState('');
  const [newAdminUsername, setNewAdminUsername] = useState('');
  const [newAdminPhone, setNewAdminPhone] = useState('');
  const [newAdminPassword, setNewAdminPassword] = useState('');
  const [creatingTenant, setCreatingTenant] = useState(false);

  // Direct Payment Form
  const [payTenantId, setPayTenantId] = useState('');
  const [payMonths, setPayMonths] = useState('1');
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState('vodafone_cash');
  const [payDate, setPayDate] = useState(getTodayStr());
  const [payNote, setPayNote] = useState('');
  const [recordingPay, setRecordingPay] = useState(false);

  // Selected Tenant Detail Drawer/Modal
  const [selectedTenantId, setSelectedTenantId] = useState<string | null>(null);
  const [tenantDetail, setTenantDetail] = useState<TenantDetailResponse | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  // Edit tenant fields inside detail
  const [editName, setEditName] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [editAddress, setEditAddress] = useState('');
  const [editPrice, setEditPrice] = useState('');
  const [savingTenant, setSavingTenant] = useState(false);

  // Extend subscription inside detail
  const [extendMonths, setExtendMonths] = useState('1');
  const [trialDurationDays, setTrialDurationDays] = useState('7');
  const [extendStatus, setExtendStatus] = useState<'active' | 'trial' | 'expired' | 'suspended'>('active');
  const [extendPlanName, setExtendPlanName] = useState('monthly');
  const [extendNotes, setExtendNotes] = useState('');
  const [extendingSub, setExtendingSub] = useState(false);

  // Inline payment rejection reason
  const [rejectingPaymentId, setRejectingPaymentId] = useState<number | null>(null);
  const [rejectReasonInput, setRejectReasonInput] = useState('');

  // Add additional tenant admin inside detail
  const [extraAdminName, setExtraAdminName] = useState('');
  const [extraAdminUser, setExtraAdminUser] = useState('');
  const [extraAdminPhone, setExtraAdminPhone] = useState('');
  const [extraAdminPass, setExtraAdminPass] = useState('');
  const [addingAdmin, setAddingAdmin] = useState(false);

  // Reset user password inline state
  const [resetTarget, setResetTarget] = useState<TenantDetailUser | null>(null);
  const [resetPassVal, setResetPassVal] = useState('');
  const [resettingPass, setResettingPass] = useState(false);

  const loadAll = async () => {
    setLoading(true);
    try {
      const [ov, tRes, sRes] = await Promise.all([
        apiRequest<PlatformOverviewResponse>('/api/super-admin/overview'),
        apiRequest<{tenants: TenantListItem[]}>('/api/super-admin/tenants'),
        apiRequest<{payments: SubscriptionPaymentRecord[]}>('/api/super-admin/subscriptions'),
      ]);
      setOverview(ov);
      setTenants(tRes.tenants || []);
      setAllPayments(sRes.payments || []);
      setDefaultPrice(String(ov.pricing.default_monthly_price));
      setTrialDays(String(ov.pricing.trial_days));
      setWarningDays(String(ov.pricing.expiry_warning_days));
      setRenewalInstructions(ov.pricing.renewal_instructions || '');
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'تعذر تحميل بيانات لوحة Super Admin.',
      });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const loadTenantDetail = async (id: string) => {
    setSelectedTenantId(id);
    setLoadingDetail(true);
    setResetTarget(null);
    setResetPassVal('');
    try {
      const res = await apiRequest<TenantDetailResponse>(`/api/super-admin/tenants/${encodeURIComponent(id)}`);
      setTenantDetail(res);
      setEditName(res.tenant.name);
      setEditPhone(res.tenant.phone || '');
      setEditEmail(res.tenant.email || '');
      setEditAddress(res.tenant.address || '');
      setEditPrice(String(res.subscription.monthly_price));
      setExtendPlanName(
        res.subscription.plan_name && res.subscription.plan_name !== 'trial_7d'
          ? res.subscription.plan_name
          : 'monthly'
      );
      setExtendStatus('active');
      setTrialDurationDays('7');
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'تعذر تحميل تفاصيل المؤسسة.',
      });
      setSelectedTenantId(null);
    } finally {
      setLoadingDetail(false);
    }
  };

  const filteredTenants = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return tenants.filter((t) => {
      if (statusFilter !== 'all' && t.subscription.effective_status !== statusFilter) return false;
      if (!q) return true;
      return (
        t.name.toLowerCase().includes(q) ||
        t.slug.toLowerCase().includes(q) ||
        (t.admin_username || '').toLowerCase().includes(q) ||
        (t.phone || '').includes(q)
      );
    });
  }, [tenants, searchTerm, statusFilter]);

  const handleSavePricing = async (e: React.FormEvent) => {
    e.preventDefault();
    setBanner(null);
    setSavingPricing(true);
    try {
      const res = await apiRequest<{message: string}>('/api/super-admin/pricing', {
        method: 'PUT',
        body: {
          default_monthly_price: Number(defaultPrice),
          trial_days: Number(trialDays),
          expiry_warning_days: Number(warningDays),
          renewal_instructions: renewalInstructions,
        },
      });
      setBanner({type: 'success', text: res.message});
      loadAll();
    } catch (err) {
      setBanner({type: 'error', text: err instanceof ApiError ? err.message : 'تعذر تحديث التسعير.'});
    } finally {
      setSavingPricing(false);
    }
  };

  const handleCreateTenant = async (e: React.FormEvent) => {
    e.preventDefault();
    setBanner(null);
    setCreatingTenant(true);
    try {
      const res = await apiRequest<{message: string; tenant: {id: string}}>('/api/super-admin/tenants', {
        method: 'POST',
        body: {
          name: newName,
          slug: newSlug,
          phone: newPhone,
          email: newEmail,
          address: newAddress,
          plan_mode: newPlanMode,
          period_months: Number(newPeriodMonths) || 1,
          monthly_price: newMonthlyPrice ? Number(newMonthlyPrice) : undefined,
          admin_full_name: newAdminName,
          admin_username: newAdminUsername,
          admin_phone: newAdminPhone || newPhone,
          admin_password: newAdminPassword,
        },
      });
      setBanner({type: 'success', text: res.message});
      setNewName('');
      setNewSlug('');
      setNewPhone('');
      setNewEmail('');
      setNewAddress('');
      setNewMonthlyPrice('');
      setNewAdminName('');
      setNewAdminUsername('');
      setNewAdminPhone('');
      setNewAdminPassword('');
      await loadAll();
      setTab('tenants');
      if (res.tenant?.id) {
        loadTenantDetail(res.tenant.id);
      }
    } catch (err) {
      setBanner({type: 'error', text: err instanceof ApiError ? err.message : 'تعذر إنشاء المؤسسة.'});
    } finally {
      setCreatingTenant(false);
    }
  };

  const handleToggleTenantStatus = async (t: TenantListItem) => {
    setBanner(null);
    const nextStatus = t.status === 'active' ? 'suspended' : 'active';
    try {
      const res = await apiRequest<{message: string}>(`/api/super-admin/tenants/${encodeURIComponent(t.id)}`, {
        method: 'PUT',
        body: {status: nextStatus},
      });
      setBanner({type: 'success', text: res.message});
      await loadAll();
      if (selectedTenantId === t.id) loadTenantDetail(t.id);
    } catch (err) {
      setBanner({type: 'error', text: err instanceof ApiError ? err.message : 'تعذر تحديث حالة المؤسسة.'});
    }
  };

  const handleSaveTenantEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tenantDetail) return;
    setSavingTenant(true);
    setBanner(null);
    try {
      const res = await apiRequest<{message: string}>(`/api/super-admin/tenants/${encodeURIComponent(tenantDetail.tenant.id)}`, {
        method: 'PUT',
        body: {
          name: editName,
          phone: editPhone,
          email: editEmail,
          address: editAddress,
          monthly_price: editPrice ? Number(editPrice) : undefined,
        },
      });
      setBanner({type: 'success', text: res.message});
      await loadAll();
      await loadTenantDetail(tenantDetail.tenant.id);
    } catch (err) {
      setBanner({type: 'error', text: err instanceof ApiError ? err.message : 'تعذر تعديل بيانات المؤسسة.'});
    } finally {
      setSavingTenant(false);
    }
  };

  const handleExtendSubscription = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tenantDetail) return;
    setExtendingSub(true);
    setBanner(null);
    try {
      const basePayload: Record<string, unknown> = {
        status: extendStatus,
        monthly_price: editPrice ? Number(editPrice) : undefined,
        notes: extendNotes || undefined,
      };

      if (extendStatus === 'trial') {
        // Strictly decoupled from monthly renewal — NEVER send extend_months for trial
        basePayload.plan_name = 'trial_7d';
        basePayload.trial_days = Math.max(1, Math.min(14, Math.floor(Number(trialDurationDays) || 7)));
      } else if (extendStatus === 'active') {
        basePayload.extend_months = Math.max(1, Math.min(36, Math.floor(Number(extendMonths) || 1)));
        basePayload.plan_name = extendPlanName === 'trial_7d' ? 'monthly' : extendPlanName;
      } else {
        basePayload.plan_name = extendPlanName;
      }

      const res = await apiRequest<{message: string}>(
        `/api/super-admin/tenants/${encodeURIComponent(tenantDetail.tenant.id)}/subscription/extend`,
        {
          method: 'POST',
          body: basePayload,
        }
      );
      setBanner({type: 'success', text: res.message});
      setExtendNotes('');
      await loadAll();
      await loadTenantDetail(tenantDetail.tenant.id);
    } catch (err) {
      setBanner({type: 'error', text: err instanceof ApiError ? err.message : 'تعذر تمديد الاشتراك.'});
    } finally {
      setExtendingSub(false);
    }
  };

  const handleAddTenantAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tenantDetail) return;
    setAddingAdmin(true);
    setBanner(null);
    try {
      const res = await apiRequest<{message: string}>(
        `/api/super-admin/tenants/${encodeURIComponent(tenantDetail.tenant.id)}/admins`,
        {
          method: 'POST',
          body: {
            full_name: extraAdminName,
            username: extraAdminUser,
            phone: extraAdminPhone,
            password: extraAdminPass,
          },
        }
      );
      setBanner({type: 'success', text: res.message});
      setExtraAdminName('');
      setExtraAdminUser('');
      setExtraAdminPhone('');
      setExtraAdminPass('');
      await loadTenantDetail(tenantDetail.tenant.id);
    } catch (err) {
      setBanner({type: 'error', text: err instanceof ApiError ? err.message : 'تعذر إضافة مدير للمؤسسة.'});
    } finally {
      setAddingAdmin(false);
    }
  };

  const handleResetTenantUserPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tenantDetail || !resetTarget) return;
    setResettingPass(true);
    setBanner(null);
    try {
      const res = await apiRequest<{message: string}>(
        `/api/super-admin/tenants/${encodeURIComponent(tenantDetail.tenant.id)}/users/${resetTarget.id}/reset-password`,
        {
          method: 'POST',
          body: {new_password: resetPassVal},
        }
      );
      setBanner({type: 'success', text: res.message});
      setResetTarget(null);
      setResetPassVal('');
    } catch (err) {
      setBanner({type: 'error', text: err instanceof ApiError ? err.message : 'تعذر إعادة تعيين كلمة المرور.'});
    } finally {
      setResettingPass(false);
    }
  };

  const handleToggleTenantUserStatus = async (u: TenantDetailUser) => {
    if (!tenantDetail) return;
    setBanner(null);
    try {
      const nextStatus = u.status === 'active' ? 'inactive' : 'active';
      const res = await apiRequest<{message: string}>(
        `/api/super-admin/tenants/${encodeURIComponent(tenantDetail.tenant.id)}/users/${u.id}/status`,
        {
          method: 'PUT',
          body: {status: nextStatus},
        }
      );
      setBanner({type: 'success', text: res.message});
      await loadTenantDetail(tenantDetail.tenant.id);
    } catch (err) {
      setBanner({type: 'error', text: err instanceof ApiError ? err.message : 'تعذر تحديث حالة الحساب.'});
    }
  };

  const handleReviewPayment = async (
    paymentId: number,
    action: 'approve' | 'reject',
    customReason?: string
  ) => {
    setBanner(null);
    try {
      const reason =
        action === 'reject'
          ? (customReason && customReason.trim()) || 'لم يتم التحقق من التحويل، يرجى التواصل مع إدارة المنصة.'
          : '';
      const res = await apiRequest<{message: string}>(`/api/super-admin/payments/${paymentId}/review`, {
        method: 'POST',
        body: {
          action,
          rejection_reason: reason,
        },
      });
      setBanner({type: 'success', text: res.message});
      setRejectingPaymentId(null);
      setRejectReasonInput('');
      await loadAll();
      if (selectedTenantId) loadTenantDetail(selectedTenantId);
    } catch (err) {
      setBanner({type: 'error', text: err instanceof ApiError ? err.message : 'تعذر مراجعة طلب الدفع.'});
    }
  };

  const handleRecordDirectPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    setBanner(null);
    setRecordingPay(true);
    try {
      const res = await apiRequest<{message: string}>('/api/super-admin/payments', {
        method: 'POST',
        body: {
          tenant_id: payTenantId,
          period_months: Number(payMonths) || 1,
          amount: Number(payAmount),
          payment_method: payMethod,
          payment_date: payDate,
          reference_note: payNote,
        },
      });
      setBanner({type: 'success', text: res.message});
      setPayNote('');
      await loadAll();
      if (selectedTenantId && payTenantId === selectedTenantId) {
        loadTenantDetail(selectedTenantId);
      }
    } catch (err) {
      setBanner({type: 'error', text: err instanceof ApiError ? err.message : 'تعذر تسجيل الدفعة.'});
    } finally {
      setRecordingPay(false);
    }
  };

  const currencyLabel = overview?.pricing.currency === 'EGP' ? 'ج.م' : overview?.pricing.currency || 'ج.م';

  return (
    <div className="space-y-6">
      {/* Top Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="inline-flex items-center gap-2 text-xs font-semibold text-sky-300 mb-1">
            <ShieldCheck className="w-4 h-4" />
            <span>لوحة صاحب المنصة — Super Admin SaaS</span>
          </div>
          <h2 className="font-display text-xl sm:text-2xl font-bold text-white">
            إدارة المؤسسات والاشتراكات والتسعير
          </h2>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setTab('create')}
            className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-l from-violet-600 to-indigo-600 px-4 py-2 text-xs font-bold text-white hover:from-violet-500 hover:to-indigo-500 transition-all"
          >
            <Plus className="w-4 h-4" />
            <span>إنشاء مؤسسة جديدة</span>
          </button>
          <button
            type="button"
            onClick={loadAll}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-[#0F172E] px-3.5 py-2 text-xs font-semibold text-slate-200 hover:border-violet-500/50 hover:text-white"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>تحديث</span>
          </button>
        </div>
      </div>

      {/* Sub-Tabs */}
      <div className="inline-flex flex-wrap items-center gap-1 rounded-xl border border-slate-800 bg-[#0D142A] p-1">
        {[
          {id: 'overview', label: 'نظرة عامة والتسعير', icon: Settings2},
          {id: 'tenants', label: `المؤسسات (${tenants.length})`, icon: Building2},
          {id: 'create', label: 'إنشاء مؤسسة', icon: Plus},
          {
            id: 'subscriptions',
            label: `الاشتراكات والمدفوعات${
              overview?.kpis.pendingPaymentsCount ? ` (${overview.kpis.pendingPaymentsCount} معلق)` : ''
            }`,
            icon: CreditCard,
          },
        ].map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id as SuperTab)}
              className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors ${
                active
                  ? 'bg-gradient-to-l from-violet-600 to-indigo-600 text-white'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>

      {banner && (
        <div
          className={`rounded-xl border px-4 py-3 text-xs sm:text-sm flex items-center justify-between gap-3 ${
            banner.type === 'success'
              ? 'border-emerald-500/40 bg-emerald-950/35 text-emerald-200'
              : 'border-rose-500/40 bg-rose-950/35 text-rose-200'
          }`}
        >
          <span>{banner.text}</span>
          <button type="button" onClick={() => setBanner(null)} className="text-slate-400 hover:text-white">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* TAB 1: OVERVIEW & PRICING */}
      {tab === 'overview' && overview && (
        <div className="space-y-6">
          {/* Platform KPIs */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="rounded-2xl border border-slate-800 bg-[#0F172E] p-5">
              <div className="flex items-center justify-between">
                <span className="text-xs text-slate-400">إجمالي المؤسسات</span>
                <Building2 className="w-4 h-4 text-violet-400" />
              </div>
              <p className="mt-2 font-mono-num text-2xl font-bold text-white">
                {overview.kpis.totalTenants}
              </p>
              <p className="mt-1 text-[11px] text-slate-400">
                نشط: {overview.kpis.activeTenants} · تجريبي: {overview.kpis.trialTenants} · منتهي/موقوف:{' '}
                {overview.kpis.expiredTenants + overview.kpis.suspendedTenants}
              </p>
            </div>

            <div className="rounded-2xl border border-slate-800 bg-[#0F172E] p-5">
              <div className="flex items-center justify-between">
                <span className="text-xs text-slate-400">إجمالي المستخدمين</span>
                <Users className="w-4 h-4 text-sky-400" />
              </div>
              <p className="mt-2 font-mono-num text-2xl font-bold text-white">
                {overview.kpis.totalUsers}
              </p>
              <p className="mt-1 text-[11px] text-slate-400">
                إجمالي الطلاب بالمنصة: {overview.kpis.totalStudents}
              </p>
            </div>

            <div className="rounded-2xl border border-slate-800 bg-[#0F172E] p-5">
              <div className="flex items-center justify-between">
                <span className="text-xs text-slate-400">إيرادات الاشتراكات المعتمدة</span>
                <Wallet className="w-4 h-4 text-emerald-400" />
              </div>
              <p className="mt-2 font-mono-num text-2xl font-bold text-emerald-300">
                {formatEGP(overview.kpis.totalRevenue, currencyLabel)}
              </p>
              <p className="mt-1 text-[11px] text-slate-400">إجمالي المدفوعات المعتمدة للمنصة</p>
            </div>

            <div className="rounded-2xl border border-slate-800 bg-[#0F172E] p-5">
              <div className="flex items-center justify-between">
                <span className="text-xs text-slate-400">طلبات تجديد قيد المراجعة</span>
                <AlertTriangle className="w-4 h-4 text-amber-400" />
              </div>
              <p className="mt-2 font-mono-num text-2xl font-bold text-amber-300">
                {overview.kpis.pendingPaymentsCount}
              </p>
              <p className="mt-1 text-[11px] text-slate-400">
                مؤسسات تنتهي قريباً أو منتهية: {overview.expiringSoonTenants.length}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Platform Pricing Settings */}
            <form
              onSubmit={handleSavePricing}
              className="lg:col-span-6 rounded-2xl border border-slate-800 bg-[#0F172E] p-6 space-y-4"
            >
              <div className="border-b border-slate-800 pb-3">
                <h3 className="font-display text-base font-bold text-white">
                  التحكم في أسعار الاشتراكات والفترة التجريبية
                </h3>
                <p className="text-xs text-slate-400 mt-1">
                  تُطبّق هذه القيم افتراضياً على المؤسسات الجديدة، مع إمكانية تخصيص سعر مستقل لكل مؤسسة.
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    السعر الشهري ({currencyLabel})
                  </label>
                  <input
                    type="number"
                    required
                    min="1"
                    value={defaultPrice}
                    onChange={(e) => setDefaultPrice(e.target.value)}
                    className="w-full rounded-xl border border-slate-700 bg-[#080E20] px-3 py-2 text-sm font-mono-num text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    أيام الفترة التجريبية
                  </label>
                  <input
                    type="number"
                    required
                    min="1"
                    max="90"
                    value={trialDays}
                    onChange={(e) => setTrialDays(e.target.value)}
                    className="w-full rounded-xl border border-slate-700 bg-[#080E20] px-3 py-2 text-sm font-mono-num text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    أيام التنبيه قبل الانتهاء
                  </label>
                  <input
                    type="number"
                    required
                    min="1"
                    max="30"
                    value={warningDays}
                    onChange={(e) => setWarningDays(e.target.value)}
                    className="w-full rounded-xl border border-slate-700 bg-[#080E20] px-3 py-2 text-sm font-mono-num text-white"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">
                  تعليمات الدفع والتحويل الظاهرة لمديري المؤسسات
                </label>
                <textarea
                  rows={3}
                  value={renewalInstructions}
                  onChange={(e) => setRenewalInstructions(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-[#080E20] px-3 py-2 text-sm text-white"
                />
              </div>
              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={savingPricing}
                  className="rounded-xl bg-violet-600 px-5 py-2.5 text-xs font-bold text-white hover:bg-violet-500 disabled:opacity-50"
                >
                  {savingPricing ? 'جاري الحفظ...' : 'حفظ إعدادات التسعير'}
                </button>
              </div>
            </form>

            {/* Alerts: Expiring / Blocked & Pending Renewals */}
            <div className="lg:col-span-6 space-y-4">
              <div className="rounded-2xl border border-slate-800 bg-[#0F172E] p-5">
                <div className="flex items-center justify-between border-b border-slate-800 pb-3 mb-3">
                  <h3 className="font-display text-sm font-bold text-white">
                    مؤسسات تحتاج متابعة اشتراك ({overview.expiringSoonTenants.length})
                  </h3>
                </div>
                {overview.expiringSoonTenants.length === 0 ? (
                  <p className="text-xs text-slate-400 py-4 text-center">
                    جميع المؤسسات ضمن فترة اشتراك آمنة حالياً.
                  </p>
                ) : (
                  <div className="space-y-2.5 max-h-52 overflow-y-auto">
                    {overview.expiringSoonTenants.map((t) => {
                      const meta = TENANT_SUB_STATUS_META[t.effective_status];
                      return (
                        <div
                          key={t.id}
                          className="flex items-center justify-between gap-2 rounded-xl border border-slate-800 bg-[#090F22] p-3 text-xs"
                        >
                          <div className="min-w-0">
                            <p className="font-bold text-white truncate">{t.name}</p>
                            <p className={`text-[11px] mt-0.5 ${meta.textClass}`}>
                              {meta.label} · متبقي {t.days_remaining} يوم
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => loadTenantDetail(t.id)}
                            className="rounded-lg border border-violet-500/40 bg-violet-950/30 px-3 py-1.5 text-[11px] font-semibold text-violet-200 hover:bg-violet-900/50 shrink-0"
                          >
                            إدارة الاشتراك
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="rounded-2xl border border-slate-800 bg-[#0F172E] p-5">
                <div className="flex items-center justify-between border-b border-slate-800 pb-3 mb-3">
                  <h3 className="font-display text-sm font-bold text-white">
                    أحدث طلبات التجديد المعلقة ({overview.pendingPayments.length})
                  </h3>
                  {overview.pendingPayments.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setTab('subscriptions')}
                      className="text-[11px] font-semibold text-sky-400 hover:text-sky-300"
                    >
                      عرض الكل
                    </button>
                  )}
                </div>
                {overview.pendingPayments.length === 0 ? (
                  <p className="text-xs text-slate-400 py-3 text-center">لا توجد طلبات تجديد معلقة.</p>
                ) : (
                  <div className="space-y-2.5">
                    {overview.pendingPayments.slice(0, 4).map((p) => (
                      <div
                        key={p.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/25 bg-amber-950/15 p-3 text-xs"
                      >
                        <div className="min-w-0">
                          <p className="font-bold text-white">{p.tenant_name}</p>
                          <p className="text-[11px] text-slate-300 font-mono-num">
                            {formatEGP(p.amount, currencyLabel)} · {p.period_months} شهر ·{' '}
                            {RENEWAL_PAYMENT_METHOD_LABELS[p.payment_method] || p.payment_method}
                          </p>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleReviewPayment(p.id, 'approve')}
                            className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-[11px] font-bold text-white hover:bg-emerald-500"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>اعتماد</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleReviewPayment(p.id, 'reject')}
                            className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-950/35 px-2.5 py-1.5 text-[11px] font-bold text-rose-200 hover:bg-rose-900/50"
                          >
                            <XCircle className="w-3.5 h-3.5" />
                            <span>رفض</span>
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: TENANTS LIST */}
      {tab === 'tenants' && (
        <div className="rounded-2xl border border-slate-800 bg-[#0F172E] overflow-hidden">
          <div className="p-4 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3">
            <div className="relative flex-1 min-w-[220px] max-w-md">
              <Search className="w-4 h-4 text-slate-500 absolute right-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="بحث باسم المؤسسة أو المعرّف أو اسم مديرها..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="w-full rounded-xl border border-slate-700 bg-[#080E20] pr-9 pl-3 py-2 text-xs text-white focus:border-violet-500 focus:outline-none"
              />
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  {id: 'all', label: 'الكل'},
                  {id: 'active', label: 'نشط'},
                  {id: 'trial', label: 'تجريبي'},
                  {id: 'expired', label: 'منتهي'},
                  {id: 'suspended', label: 'موقوف'},
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setStatusFilter(f.id)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                    statusFilter === f.id
                      ? 'bg-violet-600 text-white'
                      : 'border border-slate-800 bg-[#080E20] text-slate-400 hover:text-white'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs">
              <thead className="border-b border-slate-800 bg-[#0A1023] text-slate-400">
                <tr>
                  <th className="py-3 px-3">المؤسسة</th>
                  <th className="py-3 px-3">الأدمن الرئيسي</th>
                  <th className="py-3 px-3">الإحصائيات</th>
                  <th className="py-3 px-3">حالة الاشتراك</th>
                  <th className="py-3 px-3">الانتهاء / المتبقي</th>
                  <th className="py-3 px-3">إجراءات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {filteredTenants.map((t) => {
                  const meta = TENANT_SUB_STATUS_META[t.subscription.effective_status];
                  const endStr =
                    t.subscription.status === 'trial' && t.subscription.trial_ends_at
                      ? t.subscription.trial_ends_at
                      : t.subscription.current_period_end;
                  return (
                    <tr key={t.id} className="hover:bg-slate-800/25">
                      <td className="py-3 px-3">
                        <div className="font-bold text-white">{t.name}</div>
                        <div className="font-mono-num text-[11px] text-sky-300/80">
                          #{t.id} · {t.slug}
                        </div>
                      </td>
                      <td className="py-3 px-3">
                        <div className="text-slate-200">{t.admin_name || '—'}</div>
                        <div className="font-mono-num text-[11px] text-violet-300">
                          {t.admin_username || '—'}
                        </div>
                      </td>
                      <td className="py-3 px-3 font-mono-num text-slate-300 whitespace-nowrap">
                        {t.student_count} طالب · {t.user_count} مستخدم
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <span
                          className={`inline-block rounded-lg border px-2.5 py-1 text-[11px] font-semibold ${meta.borderClass} ${meta.bgClass} ${meta.textClass}`}
                        >
                          {meta.label}
                        </span>
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <div className="font-mono-num text-slate-200">
                          {t.subscription.days_remaining} يوم متبقٍ
                        </div>
                        <div className="font-mono-num text-[10px] text-slate-500">
                          {formatTimeArabic(endStr)}
                        </div>
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => loadTenantDetail(t.id)}
                            className="inline-flex items-center gap-1 rounded-lg border border-violet-500/40 bg-violet-950/30 px-2.5 py-1.5 text-[11px] font-semibold text-violet-200 hover:bg-violet-900/50"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>إدارة</span>
                          </button>
                          {t.id !== '1' && t.id !== 'main_tenant' && (
                            <button
                              type="button"
                              onClick={() => handleToggleTenantStatus(t)}
                              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold ${
                                t.status === 'active'
                                  ? 'border-amber-500/40 bg-amber-950/30 text-amber-200 hover:bg-amber-900/40'
                                  : 'border-emerald-500/40 bg-emerald-950/30 text-emerald-200 hover:bg-emerald-900/40'
                              }`}
                            >
                              {t.status === 'active' ? (
                                <>
                                  <PauseCircle className="w-3.5 h-3.5" />
                                  <span>إيقاف</span>
                                </>
                              ) : (
                                <>
                                  <PlayCircle className="w-3.5 h-3.5" />
                                  <span>تفعيل</span>
                                </>
                              )}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {filteredTenants.length === 0 && (
                  <tr>
                    <td colSpan={6} className="py-10 text-center text-slate-400">
                      لا توجد مؤسسات مطابقة للبحث.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: CREATE NEW TENANT */}
      {tab === 'create' && (
        <form
          onSubmit={handleCreateTenant}
          className="rounded-2xl border border-slate-800 bg-[#0F172E] p-6 space-y-6 max-w-4xl"
        >
          <div className="border-b border-slate-800 pb-3">
            <h3 className="font-display text-lg font-bold text-white">
              إنشاء مؤسسة تعليمية جديدة وحساب المدير الخاص بها
            </h3>
            <p className="text-xs text-slate-400 mt-1">
              ستحصل المؤسسة على بيئة بيانات معزولة تماماً، ورابط تسجيل ذاتي مستقل للطلاب، وفترة تجريبية 7 أيام أو اشتراك مفعل مباشرة.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {/* Institution Info */}
            <div className="space-y-3.5">
              <h4 className="text-xs font-bold text-sky-300 border-b border-slate-800 pb-2">
                1. بيانات المؤسسة والاشتراك
              </h4>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">اسم المؤسسة *</label>
                <input
                  type="text"
                  required
                  placeholder="مثال: أكاديمية النخبة التعليمية"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-[#080E20] px-3 py-2 text-sm text-white"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">
                  معرّف الرابط (Slug - إنجليزي) *
                </label>
                <input
                  type="text"
                  required
                  dir="ltr"
                  placeholder="elite-academy"
                  value={newSlug}
                  onChange={(e) => setNewSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '-'))}
                  className="w-full rounded-xl border border-slate-700 bg-[#080E20] px-3 py-2 text-sm font-mono-num text-white text-left"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">الهاتف</label>
                  <input
                    type="tel"
                    dir="ltr"
                    placeholder="010..."
                    value={newPhone}
                    onChange={(e) => setNewPhone(e.target.value)}
                    className="w-full rounded-xl border border-slate-700 bg-[#080E20] px-3 py-2 text-sm font-mono-num text-white text-left"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">البريد الإلكتروني</label>
                  <input
                    type="email"
                    dir="ltr"
                    value={newEmail}
                    onChange={(e) => setNewEmail(e.target.value)}
                    className="w-full rounded-xl border border-slate-700 bg-[#080E20] px-3 py-2 text-sm text-white text-left"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">العنوان</label>
                <input
                  type="text"
                  value={newAddress}
                  onChange={(e) => setNewAddress(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-[#080E20] px-3 py-2 text-sm text-white"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">نوع البدء *</label>
                  <select
                    value={newPlanMode}
                    onChange={(e) => setNewPlanMode(e.target.value as 'trial' | 'active')}
                    className="w-full rounded-xl border border-slate-700 bg-[#080E20] px-3 py-2 text-sm text-white"
                  >
                    <option value="trial">فترة تجريبية مجانية ({trialDays} أيام)</option>
                    <option value="active">اشتراك مفعل مباشرة</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    السعر الشهري ({currencyLabel})
                  </label>
                  <input
                    type="number"
                    min="1"
                    placeholder={defaultPrice}
                    value={newMonthlyPrice}
                    onChange={(e) => setNewMonthlyPrice(e.target.value)}
                    className="w-full rounded-xl border border-slate-700 bg-[#080E20] px-3 py-2 text-sm font-mono-num text-white"
                  />
                </div>
              </div>
              {newPlanMode === 'active' && (
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">مدة التفعيل (أشهر)</label>
                  <input
                    type="number"
                    min="1"
                    max="36"
                    value={newPeriodMonths}
                    onChange={(e) => setNewPeriodMonths(e.target.value)}
                    className="w-full rounded-xl border border-slate-700 bg-[#080E20] px-3 py-2 text-sm font-mono-num text-white"
                  />
                </div>
              )}
            </div>

            {/* Tenant Admin Account */}
            <div className="space-y-3.5">
              <h4 className="text-xs font-bold text-violet-300 border-b border-slate-800 pb-2">
                2. حساب أدمن المؤسسة (Tenant Admin)
              </h4>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">اسم مدير المؤسسة *</label>
                <input
                  type="text"
                  required
                  placeholder="مثال: أ. محمد أحمد"
                  value={newAdminName}
                  onChange={(e) => setNewAdminName(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-[#080E20] px-3 py-2 text-sm text-white"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">
                  اسم مستخدم الدخول (إنجليزي) *
                </label>
                <input
                  type="text"
                  required
                  dir="ltr"
                  placeholder="elite_admin"
                  value={newAdminUsername}
                  onChange={(e) => setNewAdminUsername(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-[#080E20] px-3 py-2 text-sm font-mono-num text-white text-left"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">رقم موبايل المدير</label>
                <input
                  type="tel"
                  dir="ltr"
                  placeholder="010..."
                  value={newAdminPhone}
                  onChange={(e) => setNewAdminPhone(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-[#080E20] px-3 py-2 text-sm font-mono-num text-white text-left"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">
                  كلمة مرور المدير (6 أحرف على الأقل) *
                </label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={newAdminPassword}
                  onChange={(e) => setNewAdminPassword(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-[#080E20] px-3 py-2 text-sm text-white"
                />
              </div>
              <div className="rounded-xl border border-sky-500/25 bg-sky-950/20 p-3.5 text-[11px] text-slate-300 leading-relaxed">
                يستطيع هذا الأدمن إدارة طلاب ومعلمي ومجموعات ومدفوعات مؤسسته فقط، ولا يمكنه الوصول إلى أي مؤسسة أخرى أو لوحة Super Admin.
              </div>
            </div>
          </div>

          <div className="flex justify-end gap-3 pt-2 border-t border-slate-800">
            <button
              type="button"
              onClick={() => setTab('tenants')}
              className="rounded-xl border border-slate-700 px-5 py-2.5 text-xs font-semibold text-slate-300 hover:text-white"
            >
              إلغاء
            </button>
            <button
              type="submit"
              disabled={creatingTenant}
              className="rounded-xl bg-gradient-to-l from-violet-600 to-indigo-600 px-6 py-2.5 text-xs font-bold text-white hover:from-violet-500 hover:to-indigo-500 disabled:opacity-50"
            >
              {creatingTenant ? 'جاري الإنشاء...' : 'إنشاء المؤسسة وحساب المدير'}
            </button>
          </div>
        </form>
      )}

      {/* TAB 4: SUBSCRIPTIONS & PAYMENTS */}
      {tab === 'subscriptions' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Record Direct Manual Payment */}
          <form
            onSubmit={handleRecordDirectPayment}
            className="lg:col-span-4 rounded-2xl border border-slate-800 bg-[#0F172E] p-5 space-y-3.5 h-fit"
          >
            <div className="flex items-center gap-2 border-b border-slate-800 pb-3">
              <CalendarPlus className="w-4 h-4 text-emerald-400" />
              <h3 className="font-display text-sm font-bold text-white">تسجيل دفعة يدوية وتفعيل فوري</h3>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1">المؤسسة *</label>
              <select
                required
                value={payTenantId}
                onChange={(e) => {
                  const id = e.target.value;
                  setPayTenantId(id);
                  const found = tenants.find((x) => String(x.id) === id);
                  if (found) {
                    setPayAmount(String(found.subscription.monthly_price * (Number(payMonths) || 1)));
                  }
                }}
                className="w-full rounded-xl border border-slate-700 bg-[#080E20] px-3 py-2 text-xs text-white"
              >
                <option value="">— اختر المؤسسة —</option>
                {tenants.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} ({TENANT_SUB_STATUS_META[t.subscription.effective_status].label})
                  </option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">عدد الأشهر *</label>
                <input
                  type="number"
                  required
                  min="1"
                  max="36"
                  value={payMonths}
                  onChange={(e) => {
                    setPayMonths(e.target.value);
                    const found = tenants.find((x) => String(x.id) === payTenantId);
                    if (found) {
                      setPayAmount(String(found.subscription.monthly_price * (Number(e.target.value) || 1)));
                    }
                  }}
                  className="w-full rounded-xl border border-slate-700 bg-[#080E20] px-3 py-2 text-xs font-mono-num text-white"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">
                  المبلغ ({currencyLabel}) *
                </label>
                <input
                  type="number"
                  required
                  min="1"
                  value={payAmount}
                  onChange={(e) => setPayAmount(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-[#080E20] px-3 py-2 text-xs font-mono-num text-white"
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">طريقة الدفع</label>
                <select
                  value={payMethod}
                  onChange={(e) => setPayMethod(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-[#080E20] px-3 py-2 text-xs text-white"
                >
                  {Object.entries(RENEWAL_PAYMENT_METHOD_LABELS).map(([k, label]) => (
                    <option key={k} value={k}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">تاريخ الدفع</label>
                <input
                  type="date"
                  required
                  value={payDate}
                  onChange={(e) => setPayDate(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-[#080E20] px-3 py-2 text-xs font-mono-num text-white"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1">ملاحظة / مرجع</label>
              <input
                type="text"
                value={payNote}
                onChange={(e) => setPayNote(e.target.value)}
                placeholder="رقم العملية أو ملاحظة..."
                className="w-full rounded-xl border border-slate-700 bg-[#080E20] px-3 py-2 text-xs text-white"
              />
            </div>
            <button
              type="submit"
              disabled={recordingPay}
              className="w-full rounded-xl bg-emerald-600 py-2.5 text-xs font-bold text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              {recordingPay ? 'جاري التسجيل...' : 'تسجيل الدفعة وتفعيل الاشتراك'}
            </button>
          </form>

          {/* All Subscription Payments & Renewal Requests */}
          <div className="lg:col-span-8 rounded-2xl border border-slate-800 bg-[#0F172E] overflow-hidden">
            <div className="p-4 border-b border-slate-800">
              <h3 className="font-display text-sm font-bold text-white">
                سجل مدفوعات وطلبات تجديد جميع المؤسسات ({allPayments.length})
              </h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-right text-xs">
                <thead className="border-b border-slate-800 bg-[#0A1023] text-slate-400">
                  <tr>
                    <th className="py-3 px-3">المؤسسة</th>
                    <th className="py-3 px-3">المبلغ / المدة</th>
                    <th className="py-3 px-3">الطريقة / التاريخ</th>
                    <th className="py-3 px-3">الحالة</th>
                    <th className="py-3 px-3">إجراء</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {allPayments.map((p) => (
                    <tr key={p.id} className="hover:bg-slate-800/25">
                      <td className="py-3 px-3">
                        <div className="font-bold text-white">{p.tenant_name}</div>
                        {p.reference_note && (
                          <div className="text-[11px] text-slate-400 truncate max-w-[180px]">
                            {p.reference_note}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3 font-mono-num whitespace-nowrap">
                        <div className="font-bold text-white">
                          {formatEGP(p.amount, p.currency === 'EGP' ? 'ج.م' : p.currency)}
                        </div>
                        <div className="text-[11px] text-slate-400">{p.period_months} شهر</div>
                      </td>
                      <td className="py-3 px-3">
                        <div className="text-slate-300">
                          {RENEWAL_PAYMENT_METHOD_LABELS[p.payment_method] || p.payment_method}
                        </div>
                        <div className="font-mono-num text-[11px] text-slate-500">{p.payment_date}</div>
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        {p.status === 'pending_review' && (
                          <span className="font-semibold text-amber-300">قيد المراجعة</span>
                        )}
                        {p.status === 'approved' && (
                          <span className="font-semibold text-emerald-400">معتمد</span>
                        )}
                        {p.status === 'rejected' && (
                          <div>
                            <span className="font-semibold text-rose-400">مرفوض</span>
                            {p.rejection_reason && (
                              <div className="text-[10px] text-rose-300/80 max-w-[160px] whitespace-normal mt-0.5">
                                {p.rejection_reason}
                              </div>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        {p.status === 'pending_review' ? (
                          rejectingPaymentId === p.id ? (
                            <div className="flex flex-col gap-1.5 min-w-[200px]">
                              <input
                                type="text"
                                placeholder="سبب الرفض (اختياري)..."
                                value={rejectReasonInput}
                                onChange={(e) => setRejectReasonInput(e.target.value)}
                                className="rounded-lg border border-rose-500/40 bg-[#080E20] px-2.5 py-1 text-[11px] text-white"
                              />
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => handleReviewPayment(p.id, 'reject', rejectReasonInput)}
                                  className="rounded-lg bg-rose-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-rose-500"
                                >
                                  تأكيد الرفض
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setRejectingPaymentId(null);
                                    setRejectReasonInput('');
                                  }}
                                  className="rounded-lg border border-slate-700 px-2 py-1 text-[11px] text-slate-300"
                                >
                                  إلغاء
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => handleReviewPayment(p.id, 'approve')}
                                className="rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-emerald-500"
                              >
                                اعتماد وتمديد
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setRejectingPaymentId(p.id);
                                  setRejectReasonInput('');
                                }}
                                className="rounded-lg border border-rose-500/40 bg-rose-950/35 px-2.5 py-1 text-[11px] font-bold text-rose-200 hover:bg-rose-900/50"
                              >
                                رفض
                              </button>
                            </div>
                          )
                        ) : (
                          <span className="text-[11px] text-slate-500">
                            {p.reviewed_by_name ? `بواسطة ${p.reviewed_by_name}` : '—'}
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                  {allPayments.length === 0 && (
                    <tr>
                      <td colSpan={5} className="py-10 text-center text-slate-400">
                        لا توجد مدفوعات اشتراكات مسجلة بعد.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TENANT DETAIL MODAL */}
      {selectedTenantId !== null && (
        <div className="fixed inset-0 z-50 overflow-y-auto bg-black/75 p-3 sm:p-6 flex items-start justify-center">
          <div className="w-full max-w-4xl rounded-2xl border border-slate-700 bg-[#0C1328] shadow-2xl my-4 overflow-hidden">
            <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4 bg-[#090F20]">
              <div className="min-w-0">
                <h3 className="font-display text-base sm:text-lg font-bold text-white truncate">
                  {tenantDetail ? tenantDetail.tenant.name : 'جاري التحميل...'}
                </h3>
                {tenantDetail && (
                  <p className="text-xs text-slate-400 font-mono-num">
                    Tenant #{tenantDetail.tenant.id} · slug: {tenantDetail.tenant.slug}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => {
                  setSelectedTenantId(null);
                  setTenantDetail(null);
                }}
                className="rounded-lg p-1.5 text-slate-400 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {loadingDetail || !tenantDetail ? (
              <div className="p-10 text-center text-sm text-slate-400">جاري تحميل تفاصيل المؤسسة...</div>
            ) : (
              <div className="p-5 space-y-6">
                {/* Quick Metrics + Registration Link */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div className="rounded-xl border border-slate-800 bg-[#080E20] p-3.5">
                    <div className="text-[11px] text-slate-400">الطلاب</div>
                    <div className="font-mono-num text-lg font-bold text-white mt-1">
                      {tenantDetail.counts.students}
                    </div>
                  </div>
                  <div className="rounded-xl border border-slate-800 bg-[#080E20] p-3.5">
                    <div className="text-[11px] text-slate-400">المعلمون</div>
                    <div className="font-mono-num text-lg font-bold text-white mt-1">
                      {tenantDetail.counts.teachers}
                    </div>
                  </div>
                  <div className="rounded-xl border border-slate-800 bg-[#080E20] p-3.5">
                    <div className="text-[11px] text-slate-400">المجموعات</div>
                    <div className="font-mono-num text-lg font-bold text-white mt-1">
                      {tenantDetail.counts.groups}
                    </div>
                  </div>
                  <div className="rounded-xl border border-slate-800 bg-[#080E20] p-3.5">
                    <div className="text-[11px] text-slate-400">الأيام المتبقية</div>
                    <div className="font-mono-num text-lg font-bold text-sky-300 mt-1">
                      {tenantDetail.subscription.days_remaining} يوم
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                  {/* Edit Institution Info */}
                  <form
                    onSubmit={handleSaveTenantEdit}
                    className="rounded-xl border border-slate-800 bg-[#090F22] p-4 space-y-3"
                  >
                    <h4 className="text-xs font-bold text-white border-b border-slate-800 pb-2">
                      تعديل بيانات المؤسسة والسعر
                    </h4>
                    <div>
                      <label className="block text-[11px] text-slate-400 mb-1">اسم المؤسسة</label>
                      <input
                        type="text"
                        required
                        value={editName}
                        onChange={(e) => setEditName(e.target.value)}
                        className="w-full rounded-lg border border-slate-700 bg-[#060A17] px-3 py-2 text-xs text-white"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label className="block text-[11px] text-slate-400 mb-1">الهاتف</label>
                        <input
                          type="tel"
                          dir="ltr"
                          value={editPhone}
                          onChange={(e) => setEditPhone(e.target.value)}
                          className="w-full rounded-lg border border-slate-700 bg-[#060A17] px-3 py-2 text-xs font-mono-num text-white text-left"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-slate-400 mb-1">
                          السعر الشهري ({currencyLabel})
                        </label>
                        <input
                          type="number"
                          min="1"
                          value={editPrice}
                          onChange={(e) => setEditPrice(e.target.value)}
                          className="w-full rounded-lg border border-slate-700 bg-[#060A17] px-3 py-2 text-xs font-mono-num text-white"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-400 mb-1">العنوان</label>
                      <input
                        type="text"
                        value={editAddress}
                        onChange={(e) => setEditAddress(e.target.value)}
                        className="w-full rounded-lg border border-slate-700 bg-[#060A17] px-3 py-2 text-xs text-white"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={savingTenant}
                      className="w-full rounded-lg bg-violet-600 py-2 text-xs font-bold text-white hover:bg-violet-500 disabled:opacity-50"
                    >
                      {savingTenant ? 'جاري الحفظ...' : 'حفظ التعديلات'}
                    </button>
                  </form>

                  {/* Manual Subscription Extension / Status */}
                  <form
                    onSubmit={handleExtendSubscription}
                    className="rounded-xl border border-slate-800 bg-[#090F22] p-4 space-y-3"
                  >
                    <h4 className="text-xs font-bold text-white border-b border-slate-800 pb-2">
                      تمديد أو تعديل حالة الاشتراك يدوياً
                    </h4>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <div>
                        <label className="block text-[11px] text-slate-400 mb-1">الحالة الجديدة</label>
                        <select
                          value={extendStatus}
                          onChange={(e) => {
                            const next = e.target.value as typeof extendStatus;
                            setExtendStatus(next);
                            if (next === 'trial') {
                              setExtendPlanName('trial_7d');
                              setTrialDurationDays('7');
                            } else if (next === 'active' && extendPlanName === 'trial_7d') {
                              setExtendPlanName('monthly');
                            }
                          }}
                          className="w-full rounded-lg border border-slate-700 bg-[#060A17] px-2.5 py-2 text-xs text-white"
                        >
                          <option value="active">نشط (Active)</option>
                          <option value="trial">تجريبي (Trial)</option>
                          <option value="expired">منتهي (Expired)</option>
                          <option value="suspended">موقوف (Suspended)</option>
                        </select>
                      </div>

                      {extendStatus === 'active' && (
                        <>
                          <div>
                            <label className="block text-[11px] text-slate-400 mb-1">تمديد (أشهر)</label>
                            <input
                              type="number"
                              min="1"
                              max="36"
                              value={extendMonths}
                              onChange={(e) => setExtendMonths(e.target.value)}
                              className="w-full rounded-lg border border-slate-700 bg-[#060A17] px-2.5 py-2 text-xs font-mono-num text-white"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] text-slate-400 mb-1">الخطة</label>
                            <select
                              value={extendPlanName === 'trial_7d' ? 'monthly' : extendPlanName}
                              onChange={(e) => setExtendPlanName(e.target.value)}
                              className="w-full rounded-lg border border-slate-700 bg-[#060A17] px-2.5 py-2 text-xs text-white"
                            >
                              <option value="monthly">شهري (monthly)</option>
                              <option value="quarterly">ربع سنوي (quarterly)</option>
                              <option value="annual">سنوي (annual)</option>
                              <option value="enterprise">مؤسسات (enterprise)</option>
                              <option value="standard">أساسي (standard)</option>
                            </select>
                          </div>
                        </>
                      )}

                      {extendStatus === 'trial' && (
                        <>
                          <div>
                            <label className="block text-[11px] text-slate-400 mb-1">مدة التجربة (أيام)</label>
                            <input
                              type="number"
                              min="1"
                              max="14"
                              value={trialDurationDays}
                              onChange={(e) => setTrialDurationDays(e.target.value)}
                              className="w-full rounded-lg border border-slate-700 bg-[#060A17] px-2.5 py-2 text-xs font-mono-num text-white"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] text-slate-400 mb-1">الخطة</label>
                            <input
                              type="text"
                              readOnly
                              value="تجريبي (trial_7d)"
                              className="w-full rounded-lg border border-slate-800 bg-[#060A17]/70 px-2.5 py-2 text-xs text-slate-300 cursor-not-allowed"
                            />
                          </div>
                        </>
                      )}

                      {(extendStatus === 'expired' || extendStatus === 'suspended') && (
                        <div className="sm:col-span-2 flex items-end">
                          <p className="text-[11px] text-slate-400 leading-relaxed pb-1.5">
                            {extendStatus === 'expired'
                              ? 'سيتم إنهاء الاشتراك فوراً وإيقاف العمليات التشغيلية دون إضافة أي مدة جديدة.'
                              : 'سيتم إيقاف المؤسسة مؤقتاً مع الاحتفاظ بتاريخ انتهاء اشتراكها الحالي دون إضافة أشهر.'}
                          </p>
                        </div>
                      )}
                    </div>

                    {extendStatus === 'trial' && (
                      <div className="rounded-lg border border-sky-500/30 bg-sky-950/25 px-3 py-2 text-[11px] text-sky-200 leading-relaxed">
                        مدة الفترة التجريبية الافتراضية <strong>7 أيام</strong> بالضبط من تاريخ التطبيق ولا يُطبق عليها التمديد الشهري. لتفعيل اشتراك مدفوع بالشهر اختر حالة «نشط (Active)».
                      </div>
                    )}

                    <div>
                      <label className="block text-[11px] text-slate-400 mb-1">ملاحظة إدارية</label>
                      <input
                        type="text"
                        placeholder={
                          extendStatus === 'trial'
                            ? 'مثال: ضبط الفترة التجريبية إلى 7 أيام...'
                            : 'مثال: تجديد شهر إضافي...'
                        }
                        value={extendNotes}
                        onChange={(e) => setExtendNotes(e.target.value)}
                        className="w-full rounded-lg border border-slate-700 bg-[#060A17] px-3 py-2 text-xs text-white"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={extendingSub}
                      className="w-full rounded-lg bg-emerald-600 py-2 text-xs font-bold text-white hover:bg-emerald-500 disabled:opacity-50"
                    >
                      {extendingSub
                        ? 'جاري التحديث...'
                        : extendStatus === 'trial'
                        ? 'تطبيق الفترة التجريبية'
                        : 'تطبيق وتحديث الاشتراك'}
                    </button>
                  </form>
                </div>

                {/* Tenant Users & Create Additional Admin */}
                <div className="rounded-xl border border-slate-800 bg-[#090F22] p-4 space-y-4">
                  <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                    <h4 className="text-xs font-bold text-white">
                      حسابات الإدارة والموظفين في هذه المؤسسة ({tenantDetail.users.length})
                    </h4>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full text-right text-xs">
                      <thead className="border-b border-slate-800 text-slate-400">
                        <tr>
                          <th className="py-2 px-2">الاسم</th>
                          <th className="py-2 px-2">اسم المستخدم</th>
                          <th className="py-2 px-2">الدور</th>
                          <th className="py-2 px-2">الحالة</th>
                          <th className="py-2 px-2">إجراءات</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/70">
                        {tenantDetail.users.map((u) => (
                          <tr key={u.id}>
                            <td className="py-2.5 px-2 font-semibold text-white">{u.full_name}</td>
                            <td className="py-2.5 px-2 font-mono-num text-violet-300">{u.username}</td>
                            <td className="py-2.5 px-2 text-slate-300">
                              {ROLE_LABELS[u.role]}
                              {u.is_super_admin === 1 && (
                                <span className="mr-1.5 text-[10px] font-bold text-sky-300">(Super Admin)</span>
                              )}
                            </td>
                            <td className="py-2.5 px-2">
                              <span
                                className={
                                  u.status === 'active'
                                    ? 'text-emerald-400 font-semibold'
                                    : 'text-rose-400 font-semibold'
                                }
                              >
                                {u.status === 'active' ? 'مفعل' : 'معطل'}
                              </span>
                            </td>
                            <td className="py-2.5 px-2 whitespace-nowrap">
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setResetTarget(u);
                                    setResetPassVal('');
                                  }}
                                  className="inline-flex items-center gap-1 rounded-md border border-violet-500/40 bg-violet-950/30 px-2 py-1 text-[11px] font-semibold text-violet-200 hover:bg-violet-900/50"
                                >
                                  <KeyRound className="w-3 h-3" />
                                  <span>تغيير كلمة المرور</span>
                                </button>
                                {u.is_super_admin !== 1 && (
                                  <button
                                    type="button"
                                    onClick={() => handleToggleTenantUserStatus(u)}
                                    className="text-[11px] text-slate-300 hover:text-white underline"
                                  >
                                    {u.status === 'active' ? 'تعطيل' : 'تفعيل'}
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {/* Inline Password Reset Form */}
                  {resetTarget && (
                    <form
                      onSubmit={handleResetTenantUserPassword}
                      className="rounded-xl border border-violet-500/35 bg-violet-950/20 p-3.5 flex flex-wrap items-end gap-3"
                    >
                      <div className="flex-1 min-w-[200px]">
                        <label className="block text-[11px] font-semibold text-violet-200 mb-1">
                          كلمة مرور جديدة لحساب: {resetTarget.full_name} ({resetTarget.username})
                        </label>
                        <input
                          type="password"
                          required
                          minLength={6}
                          placeholder="6 أحرف على الأقل"
                          value={resetPassVal}
                          onChange={(e) => setResetPassVal(e.target.value)}
                          className="w-full rounded-lg border border-slate-700 bg-[#060A17] px-3 py-2 text-xs text-white"
                        />
                      </div>
                      <button
                        type="submit"
                        disabled={resettingPass}
                        className="rounded-lg bg-violet-600 px-4 py-2 text-xs font-bold text-white hover:bg-violet-500"
                      >
                        {resettingPass ? 'جاري التحديث...' : 'حفظ كلمة المرور'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setResetTarget(null)}
                        className="rounded-lg border border-slate-700 px-3 py-2 text-xs text-slate-300"
                      >
                        إلغاء
                      </button>
                    </form>
                  )}

                  {/* Add Additional Admin for This Tenant */}
                  <form
                    onSubmit={handleAddTenantAdmin}
                    className="border-t border-slate-800 pt-3.5 grid grid-cols-1 sm:grid-cols-5 gap-2.5 items-end"
                  >
                    <div>
                      <label className="block text-[11px] text-slate-400 mb-1">إضافة مدير جديد — الاسم</label>
                      <input
                        type="text"
                        required
                        placeholder="الاسم الكامل"
                        value={extraAdminName}
                        onChange={(e) => setExtraAdminName(e.target.value)}
                        className="w-full rounded-lg border border-slate-700 bg-[#060A17] px-2.5 py-2 text-xs text-white"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-400 mb-1">اسم المستخدم</label>
                      <input
                        type="text"
                        required
                        dir="ltr"
                        placeholder="username"
                        value={extraAdminUser}
                        onChange={(e) => setExtraAdminUser(e.target.value)}
                        className="w-full rounded-lg border border-slate-700 bg-[#060A17] px-2.5 py-2 text-xs font-mono-num text-white text-left"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-400 mb-1">الهاتف</label>
                      <input
                        type="tel"
                        dir="ltr"
                        placeholder="010..."
                        value={extraAdminPhone}
                        onChange={(e) => setExtraAdminPhone(e.target.value)}
                        className="w-full rounded-lg border border-slate-700 bg-[#060A17] px-2.5 py-2 text-xs font-mono-num text-white text-left"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-400 mb-1">كلمة المرور</label>
                      <input
                        type="password"
                        required
                        minLength={6}
                        placeholder="6+ أحرف"
                        value={extraAdminPass}
                        onChange={(e) => setExtraAdminPass(e.target.value)}
                        className="w-full rounded-lg border border-slate-700 bg-[#060A17] px-2.5 py-2 text-xs text-white"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={addingAdmin}
                      className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-sky-600 py-2 px-3 text-xs font-bold text-white hover:bg-sky-500 disabled:opacity-50"
                    >
                      <UserPlus className="w-3.5 h-3.5" />
                      <span>{addingAdmin ? '...' : 'إضافة أدمن'}</span>
                    </button>
                  </form>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
