import {Html5Qrcode} from 'html5-qrcode';
import {
  AlertTriangle,
  Banknote,
  BookOpen,
  Building2,
  Camera,
  CameraOff,
  CheckCircle2,
  CreditCard,
  Loader2,
  Printer,
  QrCode,
  RefreshCw,
  RotateCcw,
  Search,
  User,
  Wallet,
  X,
} from 'lucide-react';
import React, {useEffect, useMemo, useRef, useState} from 'react';
import {PaymentReceiptModal} from '../components/PaymentReceiptModal';
import {ApiError, apiRequest} from '../lib/api';
import type {
  AuthUser,
  MonthlyFeeRecord,
  PaymentRecord,
  StudentGroupLink,
  StudentRecord,
} from '../types';
import {
  PAYMENT_METHOD_LABELS,
  STUDENT_STATUS_META,
  SUBSCRIPTION_STATUS_META,
  formatEGP,
  getCurrentMonthStr,
  getTodayStr,
} from '../types';

interface LookupPayload {
  student: StudentRecord;
  groups: StudentGroupLink[];
  subscriptions: MonthlyFeeRecord[];
  payments: PaymentRecord[];
  totals: {
    total_billed: number;
    total_paid: number;
    outstanding_balance: number;
  };
  currentMonth: string;
}

interface Props {
  user: AuthUser;
  centerName: string;
  currencyLabel: string;
  receiptFooter: string;
}

function isSafePhotoUrl(url: string | undefined): boolean {
  if (!url) return false;
  return url.startsWith('data:image/') || url.startsWith('https://');
}

function generateIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `pay_${crypto.randomUUID().replace(/-/g, '')}`;
  }
  return `pay_${Date.now()}_${Math.random().toString(36).slice(2, 14)}`;
}

const STATUS_STYLE_MAP: Record<string, string> = {
  paid: 'border-emerald-500/35 bg-emerald-950/40 text-emerald-300',
  partial: 'border-amber-500/35 bg-amber-950/40 text-amber-300',
  unpaid: 'border-rose-500/35 bg-rose-950/40 text-rose-300',
  exempt: 'border-sky-500/35 bg-sky-950/40 text-sky-300',
};

export const SubscriptionCollectionModule: React.FC<Props> = ({
  user,
  centerName,
  currencyLabel,
  receiptFooter,
}) => {
  // Camera QR Scanner state
  const [cameras, setCameras] = useState<Array<{id: string; label: string}>>([]);
  const [selectedCameraId, setSelectedCameraId] = useState('');
  const [cameraRunning, setCameraRunning] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const scannerRef = useRef<Html5Qrcode | null>(null);
  const lastScannedRef = useRef<{token: string; ts: number}>({token: '', ts: 0});

  // Lookup & Search state
  const [codeInput, setCodeInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<StudentRecord[]>([]);
  const [searchingList, setSearchingList] = useState(false);
  const [loadingLookup, setLoadingLookup] = useState(false);
  const [lookupData, setLookupData] = useState<LookupPayload | null>(null);
  const [billFilter, setBillFilter] = useState<'all' | 'due'>('all');
  const [banner, setBanner] = useState<{type: 'success' | 'error'; text: string} | null>(null);

  // Payment Modal state
  const [selectedBill, setSelectedBill] = useState<MonthlyFeeRecord | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState<'cash' | 'bank_transfer' | 'other'>('cash');
  const [payDate, setPayDate] = useState(getTodayStr());
  const [payNotes, setPayNotes] = useState('');
  const [idempotencyKey, setIdempotencyKey] = useState('');
  const [submittingPayment, setSubmittingPayment] = useState(false);
  const [payModalError, setPayModalError] = useState('');
  const submitLockRef = useRef(false);

  // Optional custom-month billing modal for collecting future/past months
  const [customMonthModalOpen, setCustomMonthModalOpen] = useState(false);
  const [customGroupId, setCustomGroupId] = useState('');
  const [customMonth, setCustomMonth] = useState(getCurrentMonthStr());
  const [customAmount, setCustomAmount] = useState('');
  const [customMethod, setCustomMethod] = useState<'cash' | 'bank_transfer' | 'other'>('cash');
  const [customNotes, setCustomNotes] = useState('');
  const [customIdemKey, setCustomIdemKey] = useState('');

  // Receipt & Reversal modal state
  const [receiptPayment, setReceiptPayment] = useState<PaymentRecord | null>(null);
  const [reverseTarget, setReverseTarget] = useState<PaymentRecord | null>(null);
  const [reverseReason, setReverseReason] = useState('');
  const [reversing, setReversing] = useState(false);

  const canCollect = user.role === 'admin' || user.role === 'accountant';

  const stopCamera = async () => {
    if (scannerRef.current) {
      try {
        if (scannerRef.current.isScanning) {
          await scannerRef.current.stop();
        }
        scannerRef.current.clear();
      } catch {
        // Ignore teardown errors
      }
      scannerRef.current = null;
    }
    setCameraRunning(false);
  };

  useEffect(() => {
    return () => {
      stopCamera();
    };
  }, []);

  const performLookup = async (params: {
    qr_token?: string;
    student_code?: string;
    student_id?: number;
    silentSuccess?: boolean;
  }) => {
    setLoadingLookup(true);
    setBanner(null);
    try {
      const qs = new URLSearchParams({ensure_current_month: '1'});
      if (params.student_id) qs.set('student_id', String(params.student_id));
      else if (params.qr_token) qs.set('qr_token', params.qr_token.trim());
      else if (params.student_code) qs.set('student_code', params.student_code.trim().toUpperCase());

      const res = await apiRequest<LookupPayload>(`/api/subscriptions/lookup?${qs.toString()}`);
      setLookupData(res);
      setSearchResults([]);
      if (!params.silentSuccess) {
        setBanner({
          type: 'success',
          text: `تم تحميل ملف الطالب: ${res.student.full_name} (${res.student.student_code})`,
        });
      }
    } catch (err) {
      setLookupData(null);
      setBanner({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'تعذر العثور على بيانات الطالب.',
      });
    } finally {
      setLoadingLookup(false);
    }
  };

  const startCamera = async (overrideCameraId?: string) => {
    setCameraError('');
    await stopCamera();

    try {
      const devices = await Html5Qrcode.getCameras();
      if (!devices || devices.length === 0) {
        setCameraError('لم يتم العثور على كاميرا في هذا الجهاز. يمكنك إدخال كود الطالب أو البحث بالاسم.');
        return;
      }
      setCameras(devices);

      const rearCam =
        devices.find((d) => /back|rear|environment|خلف/i.test(d.label)) ||
        devices[devices.length - 1];
      const chosenId = overrideCameraId || selectedCameraId || rearCam.id;
      setSelectedCameraId(chosenId);

      const html5Qr = new Html5Qrcode('collection-qr-viewport');
      scannerRef.current = html5Qr;

      await html5Qr.start(
        chosenId,
        {fps: 10, qrbox: {width: 220, height: 220}},
        (decodedText) => {
          const clean = decodedText.trim();
          const now = Date.now();
          if (!clean) return;
          if (clean === lastScannedRef.current.token && now - lastScannedRef.current.ts < 2500) {
            return;
          }
          lastScannedRef.current = {token: clean, ts: now};
          performLookup({qr_token: clean});
        },
        () => {
          // Ignore per-frame decode misses
        }
      );

      setCameraRunning(true);
    } catch {
      setCameraError(
        'تعذر تشغيل الكاميرا. تأكد من السماح للمتصفح باستخدام الكاميرا عبر HTTPS، أو استخدم البحث اليدوي.'
      );
      setCameraRunning(false);
    }
  };

  const handleCodeLookup = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = codeInput.trim();
    if (!cleaned) return;
    if (cleaned.toUpperCase().startsWith('ST-')) {
      performLookup({student_code: cleaned});
    } else {
      performLookup({qr_token: cleaned});
    }
  };

  const handleNameSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = searchQuery.trim();
    if (!q) return;
    setSearchingList(true);
    setBanner(null);
    try {
      const qs = new URLSearchParams({search: q, status: 'approved'});
      const res = await apiRequest<{students: StudentRecord[]}>(`/api/students?${qs.toString()}`);
      setSearchResults(res.students);
      if (res.students.length === 1) {
        performLookup({student_id: res.students[0].id});
      } else if (res.students.length === 0) {
        setBanner({type: 'error', text: 'لم يتم العثور على طلاب معتمدين مطابقين لبحثك.'});
      }
    } catch (err) {
      setSearchResults([]);
      setBanner({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'تعذر البحث عن الطلاب.',
      });
    } finally {
      setSearchingList(false);
    }
  };

  const openPaymentModal = (bill: MonthlyFeeRecord) => {
    if (bill.status === 'paid' || bill.status === 'exempt' || bill.remaining_amount <= 0) return;
    setSelectedBill(bill);
    setPayAmount(String(bill.remaining_amount));
    setPayMethod('cash');
    setPayDate(getTodayStr());
    setPayNotes('');
    setPayModalError('');
    setIdempotencyKey(generateIdempotencyKey());
    submitLockRef.current = false;
  };

  const handleConfirmPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedBill || !lookupData) return;
    if (submitLockRef.current || submittingPayment) return;

    const numericAmount = Math.round(Number(payAmount) * 100) / 100;
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      setPayModalError('يرجى إدخال مبلغ صحيح أكبر من صفر.');
      return;
    }
    if (numericAmount > selectedBill.remaining_amount) {
      setPayModalError(
        `لا يمكن تحصيل مبلغ أكبر من المتبقي (${formatEGP(selectedBill.remaining_amount, currencyLabel)}).`
      );
      return;
    }

    submitLockRef.current = true;
    setSubmittingPayment(true);
    setPayModalError('');

    try {
      const res = await apiRequest<{payment: PaymentRecord; message: string}>('/api/payments', {
        method: 'POST',
        body: {
          student_id: lookupData.student.id,
          group_id: selectedBill.group_id,
          monthly_fee_id: selectedBill.id,
          billing_month: selectedBill.billing_month,
          amount: numericAmount,
          payment_method: payMethod,
          payment_date: payDate,
          notes: payNotes,
          idempotency_key: idempotencyKey,
        },
      });

      setSelectedBill(null);
      setReceiptPayment(res.payment);
      setBanner({type: 'success', text: res.message});
      await performLookup({student_id: lookupData.student.id, silentSuccess: true});
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.data?.duplicate) {
        setSelectedBill(null);
        setBanner({type: 'error', text: err.message});
        if (err.data.payment) {
          setReceiptPayment(err.data.payment as PaymentRecord);
        }
        await performLookup({student_id: lookupData.student.id, silentSuccess: true});
      } else {
        setPayModalError(err instanceof ApiError ? err.message : 'تعذر تسجيل الدفعة المالية.');
      }
    } finally {
      setSubmittingPayment(false);
      submitLockRef.current = false;
    }
  };

  const openCustomMonthModal = () => {
    if (!lookupData || lookupData.groups.length === 0) return;
    const first = lookupData.groups[0];
    setCustomGroupId(String(first.group_id));
    setCustomMonth(getCurrentMonthStr());
    setCustomAmount(
      String(first.custom_monthly_fee ?? lookupData.student.custom_monthly_fee ?? first.monthly_fee)
    );
    setCustomMethod('cash');
    setCustomNotes('');
    setPayModalError('');
    setCustomIdemKey(generateIdempotencyKey());
    setCustomMonthModalOpen(true);
    submitLockRef.current = false;
  };

  const handleConfirmCustomMonthPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!lookupData || !customGroupId) return;
    if (submitLockRef.current || submittingPayment) return;

    const numericAmount = Math.round(Number(customAmount) * 100) / 100;
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      setPayModalError('يرجى إدخال مبلغ صحيح أكبر من صفر.');
      return;
    }

    submitLockRef.current = true;
    setSubmittingPayment(true);
    setPayModalError('');

    try {
      const res = await apiRequest<{payment: PaymentRecord; message: string}>('/api/payments', {
        method: 'POST',
        body: {
          student_id: lookupData.student.id,
          group_id: Number(customGroupId),
          billing_month: customMonth,
          amount: numericAmount,
          payment_method: customMethod,
          payment_date: getTodayStr(),
          notes: customNotes,
          idempotency_key: customIdemKey,
        },
      });
      setCustomMonthModalOpen(false);
      setReceiptPayment(res.payment);
      setBanner({type: 'success', text: res.message});
      await performLookup({student_id: lookupData.student.id, silentSuccess: true});
    } catch (err) {
      setPayModalError(err instanceof ApiError ? err.message : 'تعذر تسجيل الدفعة.');
    } finally {
      setSubmittingPayment(false);
      submitLockRef.current = false;
    }
  };

  const handleConfirmReverse = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reverseTarget || !lookupData) return;
    setReversing(true);
    try {
      const res = await apiRequest<{message: string}>(`/api/payments/${reverseTarget.id}/reverse`, {
        method: 'POST',
        body: {reason: reverseReason},
      });
      setReverseTarget(null);
      setReverseReason('');
      setBanner({type: 'success', text: res.message});
      await performLookup({student_id: lookupData.student.id, silentSuccess: true});
    } catch (err) {
      setBanner({type: 'error', text: err instanceof ApiError ? err.message : 'تعذر تنفيذ قيد العكس.'});
    } finally {
      setReversing(false);
    }
  };

  const filteredBills = useMemo(() => {
    if (!lookupData) return [];
    if (billFilter === 'due') {
      return lookupData.subscriptions.filter(
        (b) => b.status === 'unpaid' || b.status === 'partial'
      );
    }
    return lookupData.subscriptions;
  }, [lookupData, billFilter]);

  const dueCount = useMemo(() => {
    if (!lookupData) return 0;
    return lookupData.subscriptions.filter((b) => b.status === 'unpaid' || b.status === 'partial').length;
  }, [lookupData]);

  if (!canCollect) {
    return (
      <div className="rounded-2xl border border-rose-500/30 bg-rose-950/20 p-8 text-center">
        <AlertTriangle className="w-8 h-8 text-rose-400 mx-auto mb-2" />
        <p className="text-sm font-bold text-white">غير مصرح بالوصول إلى شاشة تحصيل الاشتراكات</p>
        <p className="text-xs text-slate-400 mt-1">هذه الشاشة متاحة لمدير النظام والمحاسب فقط.</p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Header Hero Strip */}
      <section className="no-print rounded-2xl border border-slate-800/90 bg-gradient-to-l from-[#121936] via-[#0E152E] to-[#0B1124] p-4 sm:p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3.5 min-w-0">
          <div className="w-11 h-11 rounded-xl bg-gradient-to-br from-violet-600 to-sky-500 flex items-center justify-center shrink-0 shadow-sm shadow-violet-950/60">
            <QrCode className="w-5 h-5 text-white" />
          </div>
          <div className="min-w-0">
            <h2 className="font-display text-lg sm:text-xl font-bold text-white">تحصيل الاشتراكات بالـ QR</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              امسح بطاقة الطالب أو ابحث بالكود/الاسم لاستعراض فواتيره وتحصيل الاشتراك وإصدار الإيصال فوراً.
            </p>
          </div>
        </div>

        {lookupData && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => performLookup({student_id: lookupData.student.id, silentSuccess: true})}
              className="min-h-[42px] inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-[#0B1124] px-3.5 py-2 text-xs font-semibold text-slate-200 hover:border-sky-500/50 hover:text-white transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingLookup ? 'animate-spin' : ''}`} />
              <span>تحديث الفواتير</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setLookupData(null);
                setCodeInput('');
                setSearchQuery('');
                setSearchResults([]);
                setBanner(null);
              }}
              className="min-h-[42px] inline-flex items-center gap-1.5 rounded-xl border border-violet-500/40 bg-violet-950/35 px-3.5 py-2 text-xs font-bold text-violet-200 hover:bg-violet-900/50 transition-colors"
            >
              <QrCode className="w-3.5 h-3.5" />
              <span>طالب جديد</span>
            </button>
          </div>
        )}
      </section>

      {/* Feedback Banner */}
      {banner && (
        <div
          role="status"
          className={`no-print rounded-xl border px-4 py-3 text-xs font-semibold flex items-center justify-between gap-3 ${
            banner.type === 'success'
              ? 'border-emerald-500/40 bg-emerald-950/35 text-emerald-200'
              : 'border-rose-500/40 bg-rose-950/35 text-rose-200'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            {banner.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
            )}
            <span>{banner.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="text-slate-400 hover:text-white shrink-0"
            aria-label="إغلاق التنبيه"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Main Responsive Workspace */}
      <div className="no-print grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Right Column: Scanner + Manual Code + Name Search */}
        <div className="lg:col-span-4 space-y-4">
          {/* Camera QR Scanner Card */}
          <div className="rounded-2xl border border-slate-800 bg-[#0F172E] p-4 sm:p-5 space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Camera className="w-4 h-4 text-sky-400" />
                <h3 className="font-display text-sm font-bold text-white">مسح بطاقة الـ QR</h3>
              </div>
              {cameras.length > 1 && (
                <select
                  value={selectedCameraId}
                  onChange={(e) => {
                    setSelectedCameraId(e.target.value);
                    if (cameraRunning) startCamera(e.target.value);
                  }}
                  className="max-w-[140px] rounded-lg border border-slate-700 bg-[#0B1124] px-2 py-1 text-[11px] text-white"
                >
                  {cameras.map((c, idx) => (
                    <option key={c.id} value={c.id}>
                      {c.label || `كاميرا ${idx + 1}`}
                    </option>
                  ))}
                </select>
              )}
            </div>

            <div className="relative overflow-hidden rounded-xl border border-slate-800 bg-[#060A17] min-h-[230px] flex items-center justify-center">
              <div id="collection-qr-viewport" className="w-full" />
              {!cameraRunning && (
                <div className="absolute inset-0 flex flex-col items-center justify-center p-5 text-center">
                  <div className="w-12 h-12 rounded-2xl bg-violet-600/15 border border-violet-500/30 flex items-center justify-center mb-3">
                    <QrCode className="w-6 h-6 text-violet-400" />
                  </div>
                  <p className="text-xs font-bold text-white">الكاميرا جاهزة للمسح</p>
                  <p className="text-[11px] text-slate-400 mt-1 leading-relaxed">
                    وجّه الكاميرا نحو رمز الـ QR الثابت المطبوع على بطاقة الطالب.
                  </p>
                </div>
              )}
            </div>

            {cameraRunning ? (
              <button
                type="button"
                onClick={stopCamera}
                className="w-full min-h-[46px] inline-flex items-center justify-center gap-2 rounded-xl border border-rose-500/40 bg-rose-950/40 px-4 py-2.5 text-sm font-bold text-rose-200 hover:bg-rose-950/70 transition-colors"
              >
                <CameraOff className="w-4 h-4" />
                <span>إيقاف الكاميرا</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => startCamera()}
                className="w-full min-h-[46px] inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-l from-violet-600 to-indigo-600 px-4 py-2.5 text-sm font-bold text-white hover:from-violet-500 hover:to-indigo-500 shadow-sm shadow-violet-950/60 transition-all"
              >
                <Camera className="w-4 h-4" />
                <span>تشغيل الكاميرا لمسح QR</span>
              </button>
            )}

            {cameraError && (
              <div className="rounded-xl border border-amber-500/35 bg-amber-950/30 px-3.5 py-2.5 text-[11px] text-amber-200 leading-relaxed">
                {cameraError}
              </div>
            )}
          </div>

          {/* Manual Student Code Input */}
          <form
            onSubmit={handleCodeLookup}
            className="rounded-2xl border border-slate-800 bg-[#0F172E] p-4 sm:p-5 space-y-3"
          >
            <label className="block font-display text-sm font-bold text-white">
              إدخال كود الطالب يدوياً
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                dir="ltr"
                placeholder="ST-000001"
                value={codeInput}
                onChange={(e) => setCodeInput(e.target.value)}
                className="flex-1 min-w-0 rounded-xl border border-slate-700 bg-[#0B1124] px-3.5 py-2.5 text-sm font-mono-num text-white placeholder:text-slate-500 focus:border-violet-500 focus:outline-none"
              />
              <button
                type="submit"
                disabled={loadingLookup || !codeInput.trim()}
                className="min-h-[44px] rounded-xl bg-sky-600 px-4 text-xs font-bold text-white hover:bg-sky-500 disabled:opacity-50 transition-colors shrink-0"
              >
                {loadingLookup ? '...' : 'عرض'}
              </button>
            </div>
          </form>

          {/* Search by Student Name or Code */}
          <div className="rounded-2xl border border-slate-800 bg-[#0F172E] p-4 sm:p-5 space-y-3">
            <label className="block font-display text-sm font-bold text-white">
              البحث باسم الطالب أو الكود
            </label>
            <form onSubmit={handleNameSearch} className="flex gap-2">
              <div className="relative flex-1 min-w-0">
                <Search className="w-4 h-4 text-slate-500 absolute right-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  placeholder="اكتب اسم الطالب أو جزء منه..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-[#0B1124] pr-9 pl-3 py-2.5 text-xs text-white placeholder:text-slate-500 focus:border-violet-500 focus:outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={searchingList || !searchQuery.trim()}
                className="min-h-[44px] rounded-xl border border-slate-700 bg-[#162040] px-4 text-xs font-bold text-white hover:border-violet-500/60 disabled:opacity-50 transition-colors shrink-0"
              >
                {searchingList ? '...' : 'بحث'}
              </button>
            </form>

            {searchResults.length > 0 && (
              <div className="divide-y divide-slate-800/80 rounded-xl border border-slate-800 bg-[#0B1124] max-h-60 overflow-y-auto">
                {searchResults.map((st) => (
                  <button
                    key={st.id}
                    type="button"
                    onClick={() => performLookup({student_id: st.id})}
                    className="w-full p-3 flex items-center justify-between gap-3 text-right hover:bg-slate-800/45 transition-colors"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-9 h-9 rounded-lg bg-violet-950/70 border border-violet-500/35 flex items-center justify-center text-xs font-bold text-violet-200 shrink-0 overflow-hidden">
                        {isSafePhotoUrl(st.photo_data) ? (
                          <img
                            src={st.photo_data}
                            alt={st.full_name}
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          st.full_name.slice(0, 1)
                        )}
                      </div>
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-white truncate">{st.full_name}</p>
                        <p className="font-mono-num text-[11px] text-sky-300">{st.student_code}</p>
                      </div>
                    </div>
                    <span className="text-[11px] font-semibold text-violet-300 shrink-0">اختيار</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Left Column: Student Profile, Groups, Invoices & Payments */}
        <div className="lg:col-span-8 space-y-5">
          {loadingLookup ? (
            <div className="rounded-2xl border border-slate-800 bg-[#0F172E] p-14 flex flex-col items-center justify-center gap-3 text-slate-400">
              <Loader2 className="w-8 h-8 text-violet-400 animate-spin" />
              <p className="text-sm font-semibold text-white">جاري جلب بيانات الطالب والفواتير المستحقة...</p>
            </div>
          ) : !lookupData ? (
            <div className="rounded-2xl border border-dashed border-slate-800 bg-[#0F172E]/60 p-12 text-center space-y-3">
              <div className="w-14 h-14 mx-auto rounded-2xl bg-violet-600/15 border border-violet-500/25 flex items-center justify-center">
                <Wallet className="w-7 h-7 text-violet-400" />
              </div>
              <h3 className="font-display text-base font-bold text-white">في انتظار مسح بطاقة الطالب</h3>
              <p className="text-xs text-slate-400 max-w-md mx-auto leading-relaxed">
                قم بتشغيل الكاميرا لمسح رمز الـ QR الخاص بالطالب، أو أدخل الكود الدائم (مثل ST-000001)، أو ابحث بالاسم لعرض المجموعات والفواتير الشهرية وتحصيل الدفعات.
              </p>
            </div>
          ) : (
            <>
              {/* Student Profile & Enrolled Groups Card */}
              <div className="rounded-2xl border border-slate-800 bg-[#0F172E] p-5 space-y-5">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="flex items-center gap-4 min-w-0">
                    {isSafePhotoUrl(lookupData.student.photo_data) ? (
                      <img
                        src={lookupData.student.photo_data}
                        alt={lookupData.student.full_name}
                        referrerPolicy="no-referrer"
                        className="w-16 h-16 sm:w-20 sm:h-20 rounded-2xl object-cover border-2 border-violet-500/45 shrink-0"
                      />
                    ) : (
                      <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-2xl bg-gradient-to-br from-violet-600/30 to-sky-500/25 border border-violet-500/40 flex items-center justify-center shrink-0">
                        <User className="w-8 h-8 text-violet-300" />
                      </div>
                    )}
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="font-display text-lg sm:text-xl font-bold text-white truncate">
                          {lookupData.student.full_name}
                        </h3>
                        <span
                          className={`text-[11px] font-bold ${
                            STUDENT_STATUS_META[lookupData.student.status]?.textClass || 'text-slate-300'
                          }`}
                        >
                          ({STUDENT_STATUS_META[lookupData.student.status]?.label || lookupData.student.status})
                        </span>
                      </div>
                      <p className="font-mono-num text-sm font-bold text-sky-300">
                        {lookupData.student.student_code}
                      </p>
                      <p className="text-xs text-slate-400">
                        {lookupData.student.stage} · {lookupData.student.grade}
                        {lookupData.student.parent_phone ? ` · ولي الأمر: ${lookupData.student.parent_phone}` : ''}
                      </p>
                    </div>
                  </div>

                  {/* Quick Student Financial Totals */}
                  <div className="grid grid-cols-3 gap-2.5 sm:min-w-[290px]">
                    <div className="rounded-xl border border-slate-800 bg-[#0B1124] px-3 py-2.5 text-center">
                      <p className="text-[10px] text-slate-400">المستحق</p>
                      <p className="font-mono-num text-xs sm:text-sm font-bold text-white mt-0.5">
                        {formatEGP(lookupData.totals.total_billed, currencyLabel)}
                      </p>
                    </div>
                    <div className="rounded-xl border border-emerald-500/25 bg-emerald-950/20 px-3 py-2.5 text-center">
                      <p className="text-[10px] text-emerald-300/80">المدفوع</p>
                      <p className="font-mono-num text-xs sm:text-sm font-bold text-emerald-400 mt-0.5">
                        {formatEGP(lookupData.totals.total_paid, currencyLabel)}
                      </p>
                    </div>
                    <div className="rounded-xl border border-rose-500/25 bg-rose-950/20 px-3 py-2.5 text-center">
                      <p className="text-[10px] text-rose-300/80">المتبقي</p>
                      <p className="font-mono-num text-xs sm:text-sm font-bold text-rose-400 mt-0.5">
                        {formatEGP(lookupData.totals.outstanding_balance, currencyLabel)}
                      </p>
                    </div>
                  </div>
                </div>

                {/* Enrolled Groups & Teachers */}
                <div className="border-t border-slate-800/80 pt-4">
                  <div className="flex items-center justify-between gap-2 mb-2.5">
                    <div className="flex items-center gap-2 text-xs font-bold text-slate-300">
                      <BookOpen className="w-4 h-4 text-violet-400" />
                      <span>المجموعات والمدرسون المرتبطون ({lookupData.groups.length})</span>
                    </div>
                    {lookupData.groups.length > 0 && (
                      <button
                        type="button"
                        onClick={openCustomMonthModal}
                        className="text-[11px] font-bold text-sky-400 hover:text-sky-300 transition-colors"
                      >
                        + تحصيل شهر آخر
                      </button>
                    )}
                  </div>
                  {lookupData.groups.length === 0 ? (
                    <p className="text-xs text-amber-300 bg-amber-950/25 border border-amber-500/30 rounded-xl px-3.5 py-2.5">
                      هذا الطالب غير مسجل في أي مجموعة نشطة حالياً.
                    </p>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {lookupData.groups.map((g) => (
                        <div
                          key={g.group_id}
                          className="rounded-xl border border-slate-800 bg-[#0B1124] px-3.5 py-2.5 flex items-center justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <p className="text-xs font-bold text-white truncate">{g.group_name}</p>
                            <p className="text-[11px] text-slate-400 truncate mt-0.5">
                              أ. {g.teacher_name}
                              {g.subject ? ` · ${g.subject}` : ''}
                            </p>
                          </div>
                          <span className="font-mono-num text-xs font-bold text-violet-300 shrink-0">
                            {formatEGP(
                              g.custom_monthly_fee ?? lookupData.student.custom_monthly_fee ?? g.monthly_fee,
                              currencyLabel
                            )}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Monthly Invoices Table */}
              <div className="rounded-2xl border border-slate-800 bg-[#0F172E] overflow-hidden">
                <div className="p-4 sm:p-5 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="font-display text-base font-bold text-white">
                      الفواتير الشهرية المستحقة والسجل المالي
                    </h3>
                    <p className="text-xs text-slate-400 mt-0.5">
                      اختر أي فاتورة غير مدفوعة أو مدفوعة جزئياً لتسجيل دفعة جديدة عليها.
                    </p>
                  </div>
                  <div className="flex items-center gap-1 rounded-xl bg-[#0B1124] p-1 border border-slate-800">
                    <button
                      type="button"
                      onClick={() => setBillFilter('all')}
                      className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                        billFilter === 'all' ? 'bg-violet-600 text-white' : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      الكل ({lookupData.subscriptions.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setBillFilter('due')}
                      className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                        billFilter === 'due' ? 'bg-rose-600 text-white' : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      المستحقة ({dueCount})
                    </button>
                  </div>
                </div>

                {filteredBills.length === 0 ? (
                  <div className="p-10 text-center space-y-2">
                    <CheckCircle2 className="w-8 h-8 text-emerald-400 mx-auto" />
                    <p className="text-sm font-bold text-white">
                      {billFilter === 'due'
                        ? 'لا توجد فواتير مستحقة على هذا الطالب حالياً!'
                        : 'لا توجد فواتير مسجلة لهذا الطالب بعد.'}
                    </p>
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-right text-xs">
                      <thead className="border-b border-slate-800 bg-[#0B1124] text-slate-400">
                        <tr>
                          <th className="py-3 px-3 whitespace-nowrap">الشهر</th>
                          <th className="py-3 px-3 whitespace-nowrap">المجموعة</th>
                          <th className="py-3 px-3 whitespace-nowrap">الاشتراك</th>
                          <th className="py-3 px-3 whitespace-nowrap">الخصم</th>
                          <th className="py-3 px-3 whitespace-nowrap">المستحق</th>
                          <th className="py-3 px-3 whitespace-nowrap">المدفوع</th>
                          <th className="py-3 px-3 whitespace-nowrap">المتبقي</th>
                          <th className="py-3 px-3 whitespace-nowrap">الحالة</th>
                          <th className="py-3 px-3 text-left whitespace-nowrap">تحصيل</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/70">
                        {filteredBills.map((bill) => {
                          const meta = SUBSCRIPTION_STATUS_META[bill.status] || SUBSCRIPTION_STATUS_META.unpaid;
                          const canPay =
                            bill.status !== 'paid' &&
                            bill.status !== 'exempt' &&
                            bill.is_exempt === 0 &&
                            bill.remaining_amount > 0;
                          return (
                            <tr
                              key={bill.id}
                              className={`transition-colors ${
                                canPay ? 'hover:bg-violet-950/20' : 'hover:bg-slate-800/20'
                              }`}
                            >
                              <td className="py-3.5 px-3 font-mono-num font-bold text-white whitespace-nowrap">
                                {bill.billing_month}
                              </td>
                              <td className="py-3.5 px-3">
                                <div className="font-semibold text-white whitespace-nowrap">{bill.group_name}</div>
                                <div className="text-[11px] text-slate-400 whitespace-nowrap">{bill.teacher_name}</div>
                              </td>
                              <td className="py-3.5 px-3 font-mono-num text-slate-300 whitespace-nowrap">
                                {formatEGP(bill.base_amount, currencyLabel)}
                              </td>
                              <td className="py-3.5 px-3 font-mono-num text-amber-300 whitespace-nowrap">
                                {bill.discount_amount > 0 ? formatEGP(bill.discount_amount, currencyLabel) : '—'}
                              </td>
                              <td className="py-3.5 px-3 font-mono-num font-bold text-white whitespace-nowrap">
                                {formatEGP(bill.final_amount, currencyLabel)}
                              </td>
                              <td className="py-3.5 px-3 font-mono-num font-semibold text-emerald-400 whitespace-nowrap">
                                {formatEGP(bill.paid_amount, currencyLabel)}
                              </td>
                              <td
                                className={`py-3.5 px-3 font-mono-num font-bold whitespace-nowrap ${
                                  bill.remaining_amount > 0 ? 'text-rose-400' : 'text-emerald-400'
                                }`}
                              >
                                {formatEGP(bill.remaining_amount, currencyLabel)}
                              </td>
                              <td className="py-3.5 px-3 whitespace-nowrap">
                                <span
                                  className={`inline-flex items-center rounded-lg border px-2 py-0.5 text-[11px] font-bold ${
                                    STATUS_STYLE_MAP[bill.status] || STATUS_STYLE_MAP.unpaid
                                  }`}
                                >
                                  {meta.label}
                                </span>
                              </td>
                              <td className="py-3.5 px-3 text-left whitespace-nowrap">
                                {canPay ? (
                                  <button
                                    type="button"
                                    onClick={() => openPaymentModal(bill)}
                                    className="min-h-[38px] inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-emerald-500 shadow-xs transition-colors"
                                  >
                                    <CreditCard className="w-3.5 h-3.5" />
                                    <span>تحصيل دفعة</span>
                                  </button>
                                ) : (
                                  <span className="text-[11px] font-semibold text-slate-500">
                                    {bill.status === 'exempt' ? 'معفى' : 'مسددة'}
                                  </span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Recent Payments History for This Student */}
              {lookupData.payments.length > 0 && (
                <div className="rounded-2xl border border-slate-800 bg-[#0F172E] overflow-hidden">
                  <div className="p-4 border-b border-slate-800 flex items-center justify-between">
                    <h3 className="font-display text-sm font-bold text-white">
                      أحدث عمليات التحصيل لهذا الطالب ({lookupData.payments.length})
                    </h3>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-right text-xs">
                      <thead className="border-b border-slate-800 bg-[#0B1124] text-slate-400">
                        <tr>
                          <th className="py-2.5 px-3">رقم الإيصال</th>
                          <th className="py-2.5 px-3">التاريخ</th>
                          <th className="py-2.5 px-3">الشهر / المجموعة</th>
                          <th className="py-2.5 px-3">المبلغ</th>
                          <th className="py-2.5 px-3">الطريقة</th>
                          <th className="py-2.5 px-3">الحالة</th>
                          <th className="py-2.5 px-3 text-left">إيصال / عكس</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/70">
                        {lookupData.payments.map((p) => (
                          <tr key={p.id} className="hover:bg-slate-800/20">
                            <td className="py-2.5 px-3 font-mono-num font-bold text-violet-300 whitespace-nowrap">
                              {p.transaction_number}
                            </td>
                            <td className="py-2.5 px-3 font-mono-num text-slate-300 whitespace-nowrap">
                              {p.payment_date}
                            </td>
                            <td className="py-2.5 px-3">
                              <span className="font-mono-num text-white">{p.billing_month}</span>
                              <span className="text-slate-500 mx-1">·</span>
                              <span className="text-slate-300">{p.group_name}</span>
                            </td>
                            <td
                              className={`py-2.5 px-3 font-mono-num font-bold whitespace-nowrap ${
                                p.is_reversed ? 'line-through text-rose-400' : 'text-emerald-400'
                              }`}
                            >
                              {formatEGP(p.amount, currencyLabel)}
                            </td>
                            <td className="py-2.5 px-3 text-slate-400 whitespace-nowrap">
                              {PAYMENT_METHOD_LABELS[p.payment_method] || p.payment_method}
                            </td>
                            <td className="py-2.5 px-3 whitespace-nowrap">
                              {p.is_reversed ? (
                                <span className="text-rose-400 font-semibold" title={p.reversal_reason || ''}>
                                  معكوسة ({p.reversal_number})
                                </span>
                              ) : (
                                <span className="text-emerald-400 font-semibold">مؤكدة</span>
                              )}
                            </td>
                            <td className="py-2.5 px-3">
                              <div className="flex items-center justify-end gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => setReceiptPayment(p)}
                                  title="عرض الإيصال"
                                  className="min-w-[34px] min-h-[34px] inline-flex items-center justify-center rounded-lg border border-slate-700 bg-[#0B1124] text-slate-200 hover:border-violet-500"
                                >
                                  <Printer className="w-3.5 h-3.5" />
                                </button>
                                {!p.is_reversed && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setReverseTarget(p);
                                      setReverseReason('');
                                    }}
                                    title="عكس الدفعة"
                                    className="min-w-[34px] min-h-[34px] inline-flex items-center justify-center rounded-lg border border-rose-500/30 bg-rose-950/30 text-rose-300 hover:bg-rose-950/60"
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
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Record Payment Modal */}
      {selectedBill && lookupData && (
        <div className="no-print fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-xs p-3 sm:p-4 overflow-y-auto">
          <div className="w-full max-w-lg rounded-2xl border border-slate-700 bg-[#0F172E] shadow-2xl overflow-hidden my-auto">
            <div className="px-5 py-4 border-b border-slate-800 bg-[#121B38] flex items-center justify-between gap-3">
              <div>
                <h3 className="font-display text-base font-bold text-white">تسجيل دفعة اشتراك شهري</h3>
                <p className="text-xs text-sky-300 mt-0.5">
                  {lookupData.student.full_name} ({lookupData.student.student_code})
                </p>
              </div>
              <button
                type="button"
                onClick={() => !submittingPayment && setSelectedBill(null)}
                className="min-w-[38px] min-h-[38px] inline-flex items-center justify-center rounded-xl text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleConfirmPayment} className="p-5 space-y-4">
              {/* Invoice Context Summary */}
              <div className="rounded-xl border border-slate-800 bg-[#0B1124] p-4 space-y-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-800/80">
                  <div>
                    <span className="text-slate-400 block text-[11px]">المجموعة / المدرس</span>
                    <span className="font-bold text-white">
                      {selectedBill.group_name} · أ. {selectedBill.teacher_name}
                    </span>
                  </div>
                  <div className="text-left">
                    <span className="text-slate-400 block text-[11px]">شهر الاشتراك</span>
                    <span className="font-mono-num font-bold text-violet-300">
                      {selectedBill.billing_month}
                    </span>
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-2 text-center">
                  <div className="rounded-lg bg-[#0F172E] p-2">
                    <span className="text-[10px] text-slate-400 block">المبلغ المستحق</span>
                    <span className="font-mono-num font-bold text-white">
                      {formatEGP(selectedBill.final_amount, currencyLabel)}
                    </span>
                  </div>
                  <div className="rounded-lg bg-[#0F172E] p-2">
                    <span className="text-[10px] text-slate-400 block">المدفوع سابقاً</span>
                    <span className="font-mono-num font-bold text-emerald-400">
                      {formatEGP(selectedBill.paid_amount, currencyLabel)}
                    </span>
                  </div>
                  <div className="rounded-lg bg-rose-950/30 border border-rose-500/25 p-2">
                    <span className="text-[10px] text-rose-300 block">المتبقي</span>
                    <span className="font-mono-num font-bold text-rose-300">
                      {formatEGP(selectedBill.remaining_amount, currencyLabel)}
                    </span>
                  </div>
                </div>
              </div>

              {payModalError && (
                <div className="rounded-xl border border-rose-500/40 bg-rose-950/35 px-3.5 py-2.5 text-xs font-semibold text-rose-200 flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
                  <span>{payModalError}</span>
                </div>
              )}

              {/* Amount Input + Quick Partial/Full Helpers */}
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-xs font-bold text-slate-200">
                    المبلغ المراد تحصيله ({currencyLabel}) *
                  </label>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setPayAmount(String(selectedBill.remaining_amount))}
                      className="rounded-lg border border-emerald-500/35 bg-emerald-950/30 px-2.5 py-1 text-[11px] font-bold text-emerald-300 hover:bg-emerald-900/40"
                    >
                      كامل المتبقي
                    </button>
                    {selectedBill.remaining_amount >= 2 && (
                      <button
                        type="button"
                        onClick={() =>
                          setPayAmount(String(Math.round((selectedBill.remaining_amount / 2) * 100) / 100))
                        }
                        className="rounded-lg border border-amber-500/35 bg-amber-950/30 px-2.5 py-1 text-[11px] font-bold text-amber-300 hover:bg-amber-900/40"
                      >
                        نصف المبلغ (جزئي)
                      </button>
                    )}
                  </div>
                </div>
                <input
                  type="number"
                  required
                  min="0.5"
                  max={selectedBill.remaining_amount}
                  step="0.5"
                  value={payAmount}
                  onChange={(e) => {
                    setPayAmount(e.target.value);
                    setPayModalError('');
                  }}
                  className="w-full min-h-[48px] rounded-xl border border-slate-700 bg-[#0B1124] px-4 py-2.5 text-lg font-mono-num font-bold text-emerald-300 focus:border-violet-500 focus:outline-none"
                />
              </div>

              {/* Payment Method Segmented Buttons */}
              <div className="space-y-2">
                <label className="block text-xs font-bold text-slate-200">طريقة الدفع *</label>
                <div className="grid grid-cols-3 gap-2">
                  {[
                    {id: 'cash', label: 'نقدي', icon: Banknote},
                    {id: 'bank_transfer', label: 'تحويل بنكي', icon: Building2},
                    {id: 'other', label: 'أخرى', icon: CreditCard},
                  ].map((m) => {
                    const Icon = m.icon;
                    const active = payMethod === m.id;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setPayMethod(m.id as typeof payMethod)}
                        className={`min-h-[46px] flex flex-col items-center justify-center gap-1 rounded-xl border px-2 py-2 text-xs font-bold transition-all ${
                          active
                            ? 'border-violet-500 bg-violet-600/25 text-white'
                            : 'border-slate-800 bg-[#0B1124] text-slate-400 hover:text-white hover:border-slate-700'
                        }`}
                      >
                        <Icon className={`w-4 h-4 ${active ? 'text-sky-300' : 'text-slate-500'}`} />
                        <span>{m.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">تاريخ العملية</label>
                  <input
                    type="date"
                    required
                    value={payDate}
                    onChange={(e) => setPayDate(e.target.value)}
                    className="w-full min-h-[42px] rounded-xl border border-slate-700 bg-[#0B1124] px-3 py-2 text-xs font-mono-num text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">ملاحظات (اختياري)</label>
                  <input
                    type="text"
                    placeholder="مثال: دفعة أولى"
                    value={payNotes}
                    onChange={(e) => setPayNotes(e.target.value)}
                    className="w-full min-h-[42px] rounded-xl border border-slate-700 bg-[#0B1124] px-3 py-2 text-xs text-white"
                  />
                </div>
              </div>

              <div className="pt-2 flex items-center gap-2.5">
                <button
                  type="submit"
                  disabled={submittingPayment}
                  className="flex-1 min-h-[48px] inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-l from-emerald-600 to-teal-600 px-5 py-2.5 text-sm font-bold text-white hover:from-emerald-500 hover:to-teal-500 disabled:opacity-50 transition-all"
                >
                  {submittingPayment ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>جاري تأكيد التحصيل...</span>
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="w-4 h-4" />
                      <span>تأكيد الدفع وإصدار الإيصال</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  disabled={submittingPayment}
                  onClick={() => setSelectedBill(null)}
                  className="min-h-[48px] rounded-xl border border-slate-700 px-4 py-2 text-xs font-semibold text-slate-300 hover:text-white"
                >
                  إلغاء
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Custom Month Quick Collection Modal */}
      {customMonthModalOpen && lookupData && (
        <div className="no-print fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-xs p-4">
          <div className="w-full max-w-md rounded-2xl border border-slate-700 bg-[#0F172E] shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-white">تحصيل اشتراك شهر محدد</h3>
              <button
                type="button"
                onClick={() => setCustomMonthModalOpen(false)}
                className="text-slate-400 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleConfirmCustomMonthPayment} className="p-5 space-y-4">
              {payModalError && (
                <div className="rounded-xl border border-rose-500/40 bg-rose-950/35 px-3 py-2 text-xs text-rose-200">
                  {payModalError}
                </div>
              )}
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">المجموعة *</label>
                <select
                  required
                  value={customGroupId}
                  onChange={(e) => {
                    setCustomGroupId(e.target.value);
                    const g = lookupData.groups.find((x) => String(x.group_id) === e.target.value);
                    if (g) {
                      setCustomAmount(
                        String(g.custom_monthly_fee ?? lookupData.student.custom_monthly_fee ?? g.monthly_fee)
                      );
                    }
                  }}
                  className="w-full rounded-xl border border-slate-700 bg-[#0B1124] px-3 py-2.5 text-xs text-white"
                >
                  {lookupData.groups.map((g) => (
                    <option key={g.group_id} value={g.group_id}>
                      {g.group_name} — أ. {g.teacher_name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">شهر الاشتراك *</label>
                  <input
                    type="month"
                    required
                    value={customMonth}
                    onChange={(e) => setCustomMonth(e.target.value)}
                    className="w-full rounded-xl border border-slate-700 bg-[#0B1124] px-3 py-2.5 text-xs font-mono-num text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    المبلغ ({currencyLabel}) *
                  </label>
                  <input
                    type="number"
                    required
                    min="0.5"
                    step="0.5"
                    value={customAmount}
                    onChange={(e) => setCustomAmount(e.target.value)}
                    className="w-full rounded-xl border border-slate-700 bg-[#0B1124] px-3 py-2.5 text-xs font-mono-num font-bold text-emerald-300"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">طريقة الدفع *</label>
                <select
                  value={customMethod}
                  onChange={(e) => setCustomMethod(e.target.value as typeof customMethod)}
                  className="w-full rounded-xl border border-slate-700 bg-[#0B1124] px-3 py-2.5 text-xs text-white"
                >
                  <option value="cash">نقدي</option>
                  <option value="bank_transfer">تحويل بنكي</option>
                  <option value="other">أخرى</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">ملاحظات</label>
                <input
                  type="text"
                  value={customNotes}
                  onChange={(e) => setCustomNotes(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-[#0B1124] px-3 py-2.5 text-xs text-white"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setCustomMonthModalOpen(false)}
                  className="rounded-xl border border-slate-700 px-4 py-2 text-xs text-slate-300"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={submittingPayment}
                  className="rounded-xl bg-violet-600 px-5 py-2 text-xs font-bold text-white hover:bg-violet-500 disabled:opacity-50"
                >
                  {submittingPayment ? 'جاري التسجيل...' : 'تأكيد التحصيل'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Professional Receipt Modal */}
      {receiptPayment && (
        <PaymentReceiptModal
          payment={receiptPayment}
          centerName={centerName}
          currencyLabel={currencyLabel}
          receiptFooter={receiptFooter}
          onClose={() => setReceiptPayment(null)}
        />
      )}

      {/* Reversal Modal (Never Delete Financial Records) */}
      {reverseTarget && (
        <div className="no-print fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4">
          <div className="w-full max-w-md rounded-2xl border border-rose-500/40 bg-[#0F172E] p-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h3 className="font-display text-base font-bold text-white">
                تنفيذ قيد عكس مالي ({reverseTarget.transaction_number})
              </h3>
              <button
                type="button"
                onClick={() => setReverseTarget(null)}
                className="text-slate-400 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              لا يتم حذف العمليات المالية نهائياً. سيتم إنشاء قيد عكس معتمد بقيمة{' '}
              <span className="font-mono-num font-bold text-rose-300">
                {formatEGP(reverseTarget.amount, currencyLabel)}
              </span>{' '}
              وإعادة تحديث رصيد فاتورة الطالب تلقائياً.
            </p>
            <form onSubmit={handleConfirmReverse} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">سبب قيد العكس *</label>
                <textarea
                  required
                  minLength={4}
                  rows={3}
                  placeholder="مثال: إدخال مبلغ خاطئ"
                  value={reverseReason}
                  onChange={(e) => setReverseReason(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-[#0B1124] p-3 text-sm text-white"
                />
              </div>
              <div className="flex justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setReverseTarget(null)}
                  className="rounded-xl border border-slate-700 px-4 py-2 text-xs text-slate-300"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={reversing}
                  className="rounded-xl bg-rose-600 px-5 py-2 text-xs font-bold text-white hover:bg-rose-500 disabled:opacity-50"
                >
                  {reversing ? 'جاري التنفيذ...' : 'تأكيد قيد العكس'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
