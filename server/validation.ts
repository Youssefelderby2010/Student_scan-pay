export function normalizePhone(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  // Convert Arabic-Indic digits to Latin digits and strip spaces/dashes
  const converted = raw
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[\s\-()+]/g, '')
    .trim();
  if (converted.startsWith('20') && converted.length === 12) {
    return '0' + converted.slice(2);
  }
  return converted;
}

export function isValidPhone(phone: string): boolean {
  return /^01[0125][0-9]{8}$/.test(phone) || /^[0-9]{10,15}$/.test(phone);
}

export function cleanText(raw: unknown, maxLen = 250): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().slice(0, maxLen);
}

export function isValidBillingMonth(val: unknown): val is string {
  return typeof val === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(val);
}

export function isValidIsoDate(val: unknown): val is string {
  return typeof val === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(val);
}

export function validatePhotoDataUrl(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) return '';
  const trimmed = raw.trim();
  if (trimmed.length > 450_000) {
    throw new Error('حجم الصورة كبير جداً (الحد الأقصى 300 كيلوبايت)');
  }
  if (!/^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(trimmed)) {
    throw new Error('صيغة الصورة غير مدعومة (يدعم JPG, PNG, WebP فقط)');
  }
  return trimmed;
}

export function getCurrentBillingMonth(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

export function getTodayIsoDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function parsePositiveNumber(val: unknown, fallback = 0): number {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.round(n * 100) / 100;
}
