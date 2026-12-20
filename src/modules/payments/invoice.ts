/**
 * Downloadable PDF payment invoice.
 *
 * Every value comes from the verified payment document (server-side) — no
 * amount or status is ever accepted from the browser. Standard Helvetica
 * fonts are used, so dynamic text is normalised to WinAnsi-safe ASCII.
 */

import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

import type { DoctorDocument } from '../doctors/doctors.schema.js';
import type { PaymentView } from './payments.schema.js';

const INK = rgb(0.07, 0.13, 0.17);
const MUTED = rgb(0.36, 0.42, 0.47);
const PRIMARY = rgb(0.06, 0.42, 0.44);
const LINE = rgb(0.84, 0.88, 0.9);

function ascii(value: string): string {
  return value
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/[^\x20-\x7E]/g, '?');
}

function formatMoney(amount: number, currency: string): string {
  const formatted = new Intl.NumberFormat('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount);
  return `${currency.toUpperCase()} ${formatted}`;
}

/** Bangladesh practice time, formatted deterministically and ASCII-only. */
function formatDhaka(date: Date | null | undefined): string {
  if (!date) return 'Not available';
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Dhaka',
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(date));
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  return `${get('day')} ${get('month')} ${get('year')}, ${get('hour')}:${get('minute')} (BST)`;
}

export interface InvoiceInput {
  payment: PaymentView;
  doctor: DoctorDocument | null;
}

export async function generatePaymentInvoicePdf({ payment, doctor }: InvoiceInput): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([595.28, 841.89]);
  const { width, height } = page.getSize();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);

  const margin = 52;
  let y = height - margin;

  const text = (value: string, x: number, size = 10, f = font, color = INK) => {
    page.drawText(ascii(value), { x, y, size, font: f, color });
  };

  // Header / branding
  text('CareSync', margin, 24, bold, PRIMARY);
  y -= 18;
  text('Telehealth & Specialist Care Booking', margin, 10, font, MUTED);
  y -= 30;

  page.drawText('PAYMENT INVOICE', {
    x: width - margin - bold.widthOfTextAtSize('PAYMENT INVOICE', 14),
    y: height - margin - 4,
    size: 14,
    font: bold,
    color: INK,
  });
  const invoiceNo = `INV-${payment.bookingRef}`;
  page.drawText(ascii(invoiceNo), {
    x: width - margin - font.widthOfTextAtSize(ascii(invoiceNo), 9),
    y: height - margin - 20,
    size: 9,
    font,
    color: MUTED,
  });

  page.drawLine({
    start: { x: margin, y: y + 6 },
    end: { x: width - margin, y: y + 6 },
    thickness: 1.5,
    color: PRIMARY,
  });
  y -= 22;

  const row = (label: string, value: string, emphasize = false) => {
    text(label, margin, 9, font, MUTED);
    const valueFont = emphasize ? bold : font;
    const size = emphasize ? 11 : 10;
    const safe = ascii(value);
    page.drawText(safe, {
      x: width - margin - valueFont.widthOfTextAtSize(safe, size),
      y: y - 21,
      size,
      font: valueFont,
      color: INK,
    });
    page.drawLine({
      start: { x: margin, y: y - 29 },
      end: { x: width - margin, y: y - 29 },
      thickness: 0.5,
      color: LINE,
    });
    y -= 39;
  };

  const section = (title: string) => {
    text(title, margin, 9, bold, PRIMARY);
    y -= 20;
  };

  section('PATIENT');
  row('Patient name', payment.patientName);
  if (payment.patientEmail) row('Patient email', payment.patientEmail);
  y -= 6;

  section('CONSULTATION');
  row('Doctor', payment.doctorName);
  if (doctor?.specialty) row('Specialty', doctor.specialty);
  row('Doctor registration number', doctor?.registrationNumber || 'Not available');
  row('Appointment date & time', formatDhaka(payment.appointmentScheduledAt));
  row('Consultation mode', payment.appointmentMode === 'ONLINE' ? 'Online video consultation' : 'In-person visit');
  row('Booking reference', payment.bookingRef);
  y -= 6;

  section('PAYMENT');
  row('Consultation fee', formatMoney(payment.amount, payment.currency));
  row('Currency', payment.currency.toUpperCase());
  row('Payment status', payment.status);
  row('Payment date', payment.paidAt ? formatDhaka(payment.paidAt) : 'Not paid');
  row(
    'Stripe transaction ID',
    payment.stripePaymentIntentId || payment.stripeSessionId || 'Not available',
  );
  if (payment.refundedAt) row('Refunded at', formatDhaka(payment.refundedAt));

  y -= 12;
  page.drawRectangle({
    x: margin,
    y: y - 46,
    width: width - margin * 2,
    height: 48,
    color: rgb(0.94, 0.97, 0.97),
  });
  text('TOTAL CONSULTATION FEE', margin + 14, 9, bold, MUTED);
  page.drawText(ascii(`${formatMoney(payment.amount, payment.currency)} - ${payment.status}`), {
    x: margin + 14,
    y: y - 34,
    size: 14,
    font: bold,
    color: INK,
  });

  // Footer
  const footerY = 64;
  page.drawLine({
    start: { x: margin, y: footerY + 20 },
    end: { x: width - margin, y: footerY + 20 },
    thickness: 0.5,
    color: LINE,
  });
  page.drawText(
    ascii('This invoice is generated from the verified CareSync payment record. Payments are confirmed only after Stripe signature-verified webhook processing.'),
    { x: margin, y: footerY + 6, size: 8, font, color: MUTED, maxWidth: width - margin * 2, lineHeight: 11 },
  );
  page.drawText(ascii(`CareSync Health Technologies - Invoice generated ${formatDhaka(new Date())}`), {
    x: margin,
    y: footerY - 16,
    size: 8,
    font,
    color: MUTED,
  });

  pdf.setTitle(`CareSync Invoice ${payment.bookingRef}`);
  pdf.setAuthor('CareSync Health Technologies');
  pdf.setSubject('Consultation payment invoice');

  return pdf.save();
}
