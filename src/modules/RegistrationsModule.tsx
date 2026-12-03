import {CheckCircle2, XCircle} from 'lucide-react';
import React, {useEffect, useState} from 'react';
import {ApiError, apiRequest} from '../lib/api';
import type {GroupRecord, RegistrationRequestRecord} from '../types';
import {STUDENT_STATUS_META, formatEGP, formatTimeArabic} from '../types';

interface Props {
  currencyLabel: string;
  onUpdated?: () => void;
}

export const RegistrationsModule: React.FC<Props> = ({currencyLabel, onUpdated}) => {
  const [filter, setFilter] = useState<'pending' | 'approved' | 'rejected' | 'all'>('pending');
  const [requests, setRequests] = useState<RegistrationRequestRecord[]>([]);
  const [groups, setGroups] = useState<GroupRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<{type: 'success' | 'error'; text: string} | null>(null);

  // Review modal state
  const [activeRequest, setActiveRequest] = useState<RegistrationRequestRecord | null>(null);
  const [actionMode, setActionMode] = useState<'approve' | 'reject' | null>(null);
  const [selectedGroups, setSelectedGroups] = useState<number[]>([]);
  const [generateFee, setGenerateFee] = useState(true);
  const [reviewNotes, setReviewNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const loadData = () => {
    setLoading(true);
    Promise.all([
      apiRequest<{requests: RegistrationRequestRecord[]}>(`/api/registrations?status=${filter}`),
      apiRequest<{groups: GroupRecord[]}>('/api/groups'),
    ])
      .then(([regRes, grpRes]) => {
        setRequests(regRes.requests);
        setGroups(grpRes.groups);
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadData();
  }, [filter]);

  const openModal = (req: RegistrationRequestRecord, mode: 'approve' | 'reject') => {
    setActiveRequest(req);
    setActionMode(mode);
    setSelectedGroups(req.preferred_group_id ? [req.preferred_group_id] : []);
    setGenerateFee(true);
    setReviewNotes('');
    setMessage(null);
  };

  const toggleGroup = (gid: number) => {
    setSelectedGroups((prev) => (prev.includes(gid) ? prev.filter((id) => id !== gid) : [...prev, gid]));
  };

  const handleConfirmAction = async () => {
    if (!activeRequest || !actionMode) return;
    setSubmitting(true);
    setMessage(null);
    try {
      if (actionMode === 'approve') {
        const res = await apiRequest<{message: string}>(`/api/registrations/${activeRequest.id}/approve`, {
          method: 'POST',
          body: {
            group_ids: selectedGroups,
            generate_current_fee: generateFee,
            review_notes: reviewNotes,
          },
        });
        setMessage({type: 'success', text: res.message});
      } else {
        const res = await apiRequest<{message: string}>(`/api/registrations/${activeRequest.id}/reject`, {
          method: 'POST',
          body: {review_notes: reviewNotes},
        });
        setMessage({type: 'success', text: res.message});
      }
      setActiveRequest(null);
      setActionMode(null);
      loadData();
      onUpdated?.();
    } catch (err) {
      setMessage({type: 'error', text: err instanceof ApiError ? err.message : 'تعذر تنفيذ الإجراء.'});
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Filter tabs */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="inline-flex items-center gap-1 rounded-lg bg-[#111831] p-1 border border-slate-800">
          {[
            {id: 'pending', label: 'قيد المراجعة'},
            {id: 'approved', label: 'المقبولة'},
            {id: 'rejected', label: 'المرفوضة'},
            {id: 'all', label: 'الكل'},
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilter(tab.id as typeof filter)}
              className={`rounded-md px-3.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                filter === tab.id
                  ? 'bg-violet-600 text-white'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
        <p className="text-xs text-slate-400">
          الاعتماد الإداري هو آلية التحقق الأساسية المجانية بدلاً من رسائل SMS المدفوعة.
        </p>
      </div>

      {message && (
        <div
          className={`rounded-lg border px-4 py-3 text-xs ${
            message.type === 'success'
              ? 'border-emerald-500/40 bg-emerald-950/40 text-emerald-200'
              : 'border-rose-500/40 bg-rose-950/40 text-rose-200'
          }`}
        >
          {message.text}
        </div>
      )}

      {loading ? (
        <div className="rounded-xl border border-slate-800 bg-[#111831] p-10 text-center text-sm text-slate-400">
          جاري تحميل طلبات التسجيل...
        </div>
      ) : requests.length === 0 ? (
        <div className="rounded-xl border border-slate-800 bg-[#111831] p-12 text-center">
          <p className="text-sm font-semibold text-white">لا توجد طلبات تسجيل ضمن هذا التصنيف</p>
          <p className="text-xs text-slate-400 mt-1">ستظهر هنا طلبات التسجيل الذاتي فور تقديمها من الطلاب.</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4">
          {requests.map((req) => {
            const stMeta = STUDENT_STATUS_META[req.status] || STUDENT_STATUS_META.pending;
            return (
              <div
                key={req.id}
                className="rounded-xl border border-slate-800 bg-[#111831] p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-5"
              >
                <div className="flex items-start gap-4 min-w-0">
                  {req.photo_data ? (
                    <img
                      src={req.photo_data}
                      alt={req.full_name}
                      referrerPolicy="no-referrer"
                      className="w-14 h-14 rounded-lg object-cover border border-slate-700 shrink-0"
                    />
                  ) : (
                    <div className="w-14 h-14 rounded-lg bg-violet-950/70 border border-violet-500/30 flex items-center justify-center text-lg font-bold text-violet-300 shrink-0">
                      {req.full_name.slice(0, 1)}
                    </div>
                  )}
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-base font-bold text-white">{req.full_name}</h3>
                      <span className="font-mono-num text-xs font-semibold text-violet-300">
                        {req.student_code}
                      </span>
                      <span className="text-slate-600">·</span>
                      <span className={`text-xs font-semibold ${stMeta.textClass}`}>{stMeta.label}</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400">
                      <span>
                        الطالب: <span className="font-mono-num text-slate-200">{req.phone}</span>
                      </span>
                      <span>
                        ولي الأمر: <span className="font-mono-num text-slate-200">{req.parent_phone}</span>
                      </span>
                      <span>
                        {req.stage} — {req.grade}
                      </span>
                      {req.school_name && <span>المدرسة: {req.school_name}</span>}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400">
                      <span>المعلم المفضل: {req.preferred_teacher_name || 'غير محدد'}</span>
                      <span>·</span>
                      <span>المجموعة المفضلة: {req.preferred_group_name || 'غير محددة'}</span>
                      <span>·</span>
                      <span>تاريخ الطلب: {formatTimeArabic(req.created_at)}</span>
                    </div>
                    {req.review_notes && (
                      <p className="text-xs text-amber-300/90 pt-1">ملاحظة المراجعة: {req.review_notes}</p>
                    )}
                  </div>
                </div>

                {req.status === 'pending' && (
                  <div className="flex items-center gap-2.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => openModal(req, 'approve')}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2.5 text-xs font-bold text-white hover:bg-emerald-500 transition-colors"
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      <span>موافقة وتفعيل</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => openModal(req, 'reject')}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-950/30 px-4 py-2.5 text-xs font-bold text-rose-300 hover:bg-rose-950/60 transition-colors"
                    >
                      <XCircle className="w-4 h-4" />
                      <span>رفض</span>
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Approve / Reject Modal */}
      {activeRequest && actionMode && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs">
          <div className="w-full max-w-lg rounded-xl border border-slate-700 bg-[#0F172A] p-6 space-y-5 shadow-2xl">
            <h3 className="font-display text-lg font-bold text-white">
              {actionMode === 'approve'
                ? `اعتماد الطالب: ${activeRequest.full_name}`
                : `رفض طلب التسجيل: ${activeRequest.full_name}`}
            </h3>

            {actionMode === 'approve' && (
              <>
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-2">
                    اختر المجموعة / المجموعات لتسكين الطالب بها:
                  </label>
                  <div className="max-h-48 overflow-y-auto space-y-2 rounded-lg border border-slate-800 bg-[#0B1124] p-3">
                    {groups.length === 0 ? (
                      <p className="text-xs text-slate-500">لا توجد مجموعات نشطة حالياً.</p>
                    ) : (
                      groups.map((g) => (
                        <label
                          key={g.id}
                          className="flex items-center justify-between gap-3 rounded-md p-2 hover:bg-slate-800/50 cursor-pointer text-xs"
                        >
                          <div className="flex items-center gap-2.5">
                            <input
                              type="checkbox"
                              checked={selectedGroups.includes(g.id)}
                              onChange={() => toggleGroup(g.id)}
                              className="h-4 w-4 accent-violet-600"
                            />
                            <div>
                              <p className="font-semibold text-white">{g.name}</p>
                              <p className="text-slate-400">
                                {g.teacher_name} · {g.days_of_week}
                              </p>
                            </div>
                          </div>
                          <span className="font-mono-num text-violet-300">
                            {formatEGP(g.monthly_fee, currencyLabel)}
                          </span>
                        </label>
                      ))
                    )}
                  </div>
                </div>

                <label className="flex items-center gap-2.5 text-xs text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={generateFee}
                    onChange={(e) => setGenerateFee(e.target.checked)}
                    className="h-4 w-4 accent-violet-600"
                  />
                  <span>إنشاء التزام الاشتراك الشهري للشهر الحالي تلقائياً عند الاعتماد</span>
                </label>
              </>
            )}

            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                ملاحظات المراجعة {actionMode === 'reject' ? '(اختياري — سبب الرفض)' : '(اختياري)'}
              </label>
              <textarea
                rows={3}
                value={reviewNotes}
                onChange={(e) => setReviewNotes(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-[#0B1124] p-3 text-sm text-white focus:border-violet-500 focus:outline-none"
              />
            </div>

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => {
                  setActiveRequest(null);
                  setActionMode(null);
                }}
                className="rounded-lg border border-slate-700 px-4 py-2 text-xs font-semibold text-slate-300 hover:text-white"
              >
                إلغاء
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={handleConfirmAction}
                className={`rounded-lg px-5 py-2 text-xs font-bold text-white disabled:opacity-50 ${
                  actionMode === 'approve'
                    ? 'bg-emerald-600 hover:bg-emerald-500'
                    : 'bg-rose-600 hover:bg-rose-500'
                }`}
              >
                {submitting
                  ? 'جاري التنفيذ...'
                  : actionMode === 'approve'
                    ? 'تأكيد الموافقة وتفعيل الحساب'
                    : 'تأكيد الرفض'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
