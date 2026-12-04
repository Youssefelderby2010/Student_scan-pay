export type UserRole = 'admin' | 'teacher' | 'accountant' | 'attendance_operator' | 'student';

export interface TenantSubscriptionSummary {
  id: number | null;
  tenant_id: string;
  plan_name: string;
  status: 'trial' | 'active' | 'expired' | 'suspended';
  effective_status: 'trial' | 'active' | 'expired' | 'suspended';
  monthly_price: number;
  currency: string;
  trial_ends_at: string | null;
  current_period_start: string | null;
  current_period_end: string | null;
  days_remaining: number;
  is_expiring_soon: boolean;
  is_blocked: boolean;
  tenant_status: 'active' | 'suspended';
  renewal_instructions: string;
}

export interface AuthUser {
  id: number;
  username: string;
  full_name: string;
  phone: string;
  role: UserRole;
  teacher_id: number | null;
  student_id: number | null;
  status: string;
  tenant_id: string;
  tenant_name: string;
  tenant_slug: string;
  tenant_status: 'active' | 'suspended';
  is_super_admin: boolean;
  subscription?: TenantSubscriptionSummary;
}

export interface TenantInfo {
  id: string;
  name: string;
  slug: string;
  phone: string;
  email: string;
  address: string;
  status: 'active' | 'suspended';
  created_at: string;
  updated_at?: string;
}

export interface TenantListItem extends TenantInfo {
  user_count: number;
  student_count: number;
  teacher_count: number;
  group_count: number;
  admin_name: string | null;
  admin_username: string | null;
  subscription: TenantSubscriptionSummary;
}

export interface SubscriptionPaymentRecord {
  id: number;
  tenant_id: string;
  tenant_name?: string;
  tenant_slug?: string;
  subscription_id: number | null;
  amount: number;
  currency: string;
  payment_method: string;
  payment_date: string;
  period_months: number;
  reference_note: string;
  status: 'pending_review' | 'approved' | 'rejected';
  rejection_reason: string;
  submitted_by_name?: string | null;
  reviewed_by_name?: string | null;
  reviewed_at?: string | null;
  created_at: string;
}

export interface PlatformOverviewResponse {
  kpis: {
    totalTenants: number;
    activeTenants: number;
    trialTenants: number;
    expiredTenants: number;
    suspendedTenants: number;
    totalUsers: number;
    totalStudents: number;
    totalRevenue: number;
    pendingPaymentsCount: number;
  };
  pricing: {
    default_monthly_price: number;
    trial_days: number;
    expiry_warning_days: number;
    currency: string;
    renewal_instructions: string;
  };
  expiringSoonTenants: Array<{
    id: string;
    name: string;
    slug: string;
    phone: string;
    effective_status: 'trial' | 'active' | 'expired' | 'suspended';
    days_remaining: number;
    current_period_end: string | null;
  }>;
  pendingPayments: SubscriptionPaymentRecord[];
}

export const TENANT_SUB_STATUS_META: Record<
  'trial' | 'active' | 'expired' | 'suspended',
  {label: string; textClass: string; borderClass: string; bgClass: string}
> = {
  trial: {
    label: 'فترة تجريبية',
    textClass: 'text-sky-300',
    borderClass: 'border-sky-500/35',
    bgClass: 'bg-sky-950/35',
  },
  active: {
    label: 'نشط',
    textClass: 'text-emerald-300',
    borderClass: 'border-emerald-500/35',
    bgClass: 'bg-emerald-950/35',
  },
  expired: {
    label: 'منتهي الاشتراك',
    textClass: 'text-rose-300',
    borderClass: 'border-rose-500/40',
    bgClass: 'bg-rose-950/35',
  },
  suspended: {
    label: 'موقوف',
    textClass: 'text-amber-300',
    borderClass: 'border-amber-500/40',
    bgClass: 'bg-amber-950/35',
  },
};

export const RENEWAL_PAYMENT_METHOD_LABELS: Record<string, string> = {
  vodafone_cash: 'فودافون كاش / محفظة إلكترونية',
  instapay: 'إنستاباي (InstaPay)',
  bank_transfer: 'تحويل بنكي',
  cash: 'دفع نقدي مباشر',
  other: 'طريقة أخرى',
};

export interface StudentGroupLink {
  group_id: number;
  group_name: string;
  teacher_id: number;
  teacher_name: string;
  monthly_fee: number;
  custom_monthly_fee: number | null;
  days_of_week?: string;
  start_time?: string;
  end_time?: string;
  subject?: string;
}

export interface StudentRecord {
  id: number;
  student_code: string;
  qr_token: string;
  full_name: string;
  phone: string;
  parent_phone: string;
  stage: string;
  grade: string;
  school_name: string;
  address: string;
  photo_data: string;
  status: 'pending' | 'approved' | 'rejected' | 'archived';
  custom_monthly_fee: number | null;
  notes: string;
  created_at: string;
  approved_at: string | null;
  outstanding_balance?: number;
  total_paid?: number;
  groups?: StudentGroupLink[];
}

export interface TeacherRecord {
  id: number;
  teacher_code: string;
  full_name: string;
  phone: string;
  subject: string;
  status: 'active' | 'archived';
  notes: string;
  group_count?: number;
  student_count?: number;
  monthly_attendance?: number;
  monthly_revenue?: number;
}

export interface GroupRecord {
  id: number;
  name: string;
  teacher_id: number;
  teacher_name: string;
  teacher_code?: string;
  stage: string;
  grade: string;
  days_of_week: string;
  start_time: string;
  end_time: string;
  monthly_fee: number;
  max_capacity: number;
  status: 'active' | 'inactive' | 'archived';
  enrolled_count: number;
}

export interface RegistrationRequestRecord {
  id: number;
  student_id: number;
  student_code: string;
  full_name: string;
  phone: string;
  parent_phone: string;
  stage: string;
  grade: string;
  school_name: string;
  address: string;
  photo_data: string;
  preferred_teacher_id: number | null;
  preferred_group_id: number | null;
  preferred_teacher_name: string | null;
  preferred_group_name: string | null;
  status: 'pending' | 'approved' | 'rejected';
  review_notes: string;
  reviewed_by_name: string | null;
  reviewed_at: string | null;
  created_at: string;
}

export interface MonthlyFeeRecord {
  id: number;
  student_id: number;
  group_id: number;
  billing_month: string;
  base_amount: number;
  discount_amount: number;
  final_amount: number;
  paid_amount: number;
  remaining_amount: number;
  is_exempt: number;
  status: 'unpaid' | 'partial' | 'paid' | 'exempt';
  notes: string;
  student_code?: string;
  student_name?: string;
  student_phone?: string;
  group_name?: string;
  teacher_name?: string;
}

export interface PaymentRecord {
  id: number;
  transaction_number: string;
  monthly_fee_id: number | null;
  student_id: number;
  group_id: number;
  teacher_id: number;
  billing_month: string;
  amount: number;
  payment_method: 'cash' | 'bank_transfer' | 'other';
  payment_date: string;
  notes: string;
  is_reversed: number;
  created_at: string;
  student_code: string;
  student_name: string;
  group_name: string;
  teacher_name: string;
  recorded_by_name?: string;
  reversal_number?: string | null;
  reversal_reason?: string | null;
  fee_final_amount?: number;
  fee_paid_amount?: number;
  fee_remaining_amount?: number;
}

export interface AttendanceRecord {
  id: number;
  session_date: string;
  scanned_at: string;
  method: 'qr' | 'manual';
  notes?: string;
  student_id?: number;
  student_code?: string;
  student_name?: string;
  group_id?: number;
  group_name: string;
  teacher_name: string;
  recorded_by_name?: string;
}

export interface NotificationRecord {
  id: number;
  recipient_role: string;
  title: string;
  message: string;
  type: string;
  related_entity: string;
  related_id: number | null;
  is_read: number;
  created_at: string;
}

export const ROLE_LABELS: Record<UserRole, string> = {
  admin: 'مدير النظام',
  teacher: 'معلم',
  accountant: 'محاسب',
  attendance_operator: 'مسؤول الحضور',
  student: 'طالب',
};

export const STAGE_OPTIONS = ['الابتدائية', 'الإعدادية', 'الثانوية', 'جامعي / دورات'] as const;

export const GRADE_OPTIONS_BY_STAGE: Record<string, string[]> = {
  الابتدائية: ['الرابع الابتدائي', 'الخامس الابتدائي', 'السادس الابتدائي'],
  الإعدادية: ['الأول الإعدادي', 'الثاني الإعدادي', 'الثالث الإعدادي'],
  الثانوية: ['الأول الثانوي', 'الثاني الثانوي', 'الثالث الثانوي'],
  'جامعي / دورات': ['السنة الأولى', 'السنة الثانية', 'السنة الثالثة', 'السنة الرابعة', 'دورة متخصصة'],
};

export const PAYMENT_METHOD_LABELS: Record<string, string> = {
  cash: 'نقدي (كاش)',
  bank_transfer: 'تحويل بنكي / إنستاباي',
  other: 'طريقة أخرى',
};

export const SUBSCRIPTION_STATUS_META: Record<
  string,
  {label: string; textClass: string}
> = {
  paid: {label: 'مدفوع بالكامل', textClass: 'text-emerald-400'},
  partial: {label: 'مدفوع جزئياً', textClass: 'text-amber-400'},
  unpaid: {label: 'غير مدفوع', textClass: 'text-rose-400'},
  exempt: {label: 'معفى', textClass: 'text-sky-400'},
  unbilled: {label: 'غير مفوتر بعد', textClass: 'text-slate-400'},
};

export const STUDENT_STATUS_META: Record<string, {label: string; textClass: string}> = {
  approved: {label: 'معتمد ومفعل', textClass: 'text-emerald-400'},
  pending: {label: 'قيد المراجعة', textClass: 'text-amber-400'},
  rejected: {label: 'مرفوض', textClass: 'text-rose-400'},
  archived: {label: 'مؤرشف', textClass: 'text-slate-400'},
};

export function formatEGP(value: number | null | undefined, currencyLabel = 'ج.م'): string {
  const num = Number(value || 0);
  return `${num.toLocaleString('en-US', {minimumFractionDigits: 0, maximumFractionDigits: 2})} ${currencyLabel}`;
}

export function getCurrentMonthStr(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

export function getTodayStr(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

export function formatTimeArabic(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('ar-EG', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}
