import QRCode from 'qrcode';

/**
 * Generates a local PNG data URL QR code using the open-source `qrcode` package.
 * Encodes ONLY the opaque student qr_token (never personal info or payment details).
 */
export async function generateQrDataUrl(qrToken: string, width = 260): Promise<string> {
  return QRCode.toDataURL(qrToken, {
    width,
    margin: 2,
    errorCorrectionLevel: 'M',
    color: {
      dark: '#070B19',
      light: '#FFFFFF',
    },
  });
}

export async function downloadStudentQrPng(
  qrToken: string,
  studentCode: string,
  studentName: string,
  centerName = 'Student Scan & Pay'
): Promise<void> {
  const qrDataUrl = await generateQrDataUrl(qrToken, 360);
  const img = new Image();
  img.src = qrDataUrl;
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error('QR load failed'));
  });

  const canvas = document.createElement('canvas');
  canvas.width = 520;
  canvas.height = 660;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  // Card background
  ctx.fillStyle = '#0B1124';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Subtle top accent bar
  ctx.fillStyle = '#7C3AED';
  ctx.fillRect(0, 0, canvas.width, 14);

  // Center name
  ctx.fillStyle = '#A78BFA';
  ctx.font = '600 22px Cairo, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(centerName, canvas.width / 2, 62);

  // White QR holder
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(80, 95, 360, 360);
  ctx.drawImage(img, 80, 95, 360, 360);

  // Student Name
  ctx.fillStyle = '#F8FAFC';
  ctx.font = '700 26px Cairo, sans-serif';
  ctx.fillText(studentName.slice(0, 34), canvas.width / 2, 515);

  // Student Permanent ID
  ctx.fillStyle = '#C4B5FD';
  ctx.font = '600 28px JetBrains Mono, monospace';
  ctx.fillText(studentCode, canvas.width / 2, 565);

  // Footer note
  ctx.fillStyle = '#94A3B8';
  ctx.font = '400 16px Tajawal, sans-serif';
  ctx.fillText('بطاقة حضور الطالب — امسح الرمز لتسجيل الحضور', canvas.width / 2, 615);

  const link = document.createElement('a');
  link.download = `${studentCode}-QR.png`;
  link.href = canvas.toDataURL('image/png');
  link.click();
}
