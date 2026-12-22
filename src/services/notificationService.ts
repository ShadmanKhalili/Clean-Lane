import {
  AppNotification,
  Booking,
  MaterialCategory,
  MaterialPrepGuide,
  NotificationSettings,
  PrepStep,
  ServiceComplaint
} from '../types';
import { MATERIAL_TAXONOMY } from '../data/mockData';
import { daysBetween, localDay } from '../utils/seedTime';

/**
 * Clean Lane Automated Notification Service
 * Handles 24-hour automated collection reminders, custom preparation guidance generation,
 * multi-channel simulation (SMS, Push, In-App), and notification scheduling.
 */

export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  reminder24h: true,
  reminder2h: true,
  smsEnabled: true,
  pushEnabled: true,
  whatsappEnabled: false,
  audioReadout: true,
  languagePreference: 'en'
};

/**
 * Builds custom preparation instructions for the specific materials in a collection
 */
export function buildPrepGuidanceForMaterials(
  materials: { category: MaterialCategory; approximateBandKg?: string }[],
  scheduledWindow: string,
  accessInstructions?: string
): {
  steps: PrepStep[];
  materialSpecific: MaterialPrepGuide[];
  gatePlacementNote: string;
  gatePlacementNoteBn: string;
  contaminationWarning: string;
  contaminationWarningBn: string;
} {
  const materialSpecific: MaterialPrepGuide[] = materials.map((m) => {
    const tax = MATERIAL_TAXONOMY[m.category];
    return {
      category: m.category,
      name: tax?.name || m.category,
      nameBn: tax?.nameBn || m.category,
      instructions:
        tax?.prepInstructions ||
        'Keep material clean, dry, and separated from general waste.',
      instructionsBn:
        tax?.prepInstructionsBn ||
        'বর্জ্যটি পরিষ্কার, শুকনো এবং সাধারণ আবর্জনা থেকে আলাদা রাখুন।',
      doNotInclude: tax?.excludedContaminants || ['Wet household garbage', 'Medical waste']
    };
  });

  const steps: PrepStep[] = [
    {
      stepNumber: 1,
      title: 'Empty & Rinse Residue',
      titleBn: 'খালি করে ধুয়ে ফেলুন',
      detail:
        'Pour out any leftover liquids or oils from bottles and containers. A quick water rinse prevents odor and rejects.',
      detailBn:
        'বোতল ও পাত্রের ভেতরের তরল বা তেল ফেলে হালকা ধুয়ে নিন যাতে গন্ধ না ছড়ায়।',
      icon: 'droplets'
    },
    {
      stepNumber: 2,
      title: 'Flatten & Compress',
      titleBn: 'চাপ দিয়ে সংকুচিত করুন',
      detail:
        'Crush plastic bottles, break down cardboard boxes flat, and step on beverage cans to maximize bag capacity.',
      detailBn:
        'কার্টুন বক্স চ্যাপ্টা করুন এবং বোতল চেপে সংকুচিত করুন যাতে পরিবহন সহজ হয়।',
      icon: 'maximize-2'
    },
    {
      stepNumber: 3,
      title: 'Separate by Material Stream',
      titleBn: 'উপাদান অনুযায়ী আলাদা রাখুন',
      detail:
        'Keep dry recyclables in separate bags (e.g. plastics in one, cardboard in another) for instant digital scale verification.',
      detailBn:
        'ডিজিটাল স্কেলে দ্রুত ওজনের জন্য প্লাস্টিক, কাগজ ও ধাতব ক্যান আলাদা ব্যাগে রাখুন।',
      icon: 'layers'
    },
    {
      stepNumber: 4,
      title: 'Doorstep / Gate Placement',
      titleBn: 'দরজা বা গেইটে প্রস্তুত রাখুন',
      detail: `Place bags at your designated pickup spot 15 minutes before ${scheduledWindow.split('-')[0] || 'your window'}. ${
        accessInstructions ? `Collector note: ${accessInstructions}` : ''
      }`,
      detailBn: `সংগ্রহের সময়ের ১৫ মিনিট আগে নির্ধারিত স্থানে ব্যাগগুলো প্রস্তুত রাখুন।`,
      icon: 'door-open'
    }
  ];

  return {
    steps,
    materialSpecific,
    gatePlacementNote: `Collector arrives during ${scheduledWindow}. Ensure security/guard is notified if pickup is at ground gate.`,
    gatePlacementNoteBn: `কালেক্টর ${scheduledWindow} সময়ের মধ্যে পৌঁছাবেন। গ্রাউন্ড গেইটে থাকলে গার্ডকে অবহিত রাখুন।`,
    contaminationWarning:
      'Warning: Wet kitchen food scraps, grease-soaked boxes, or broken glass will be rejected and deducted from verified payout.',
    contaminationWarningBn:
      'সতর্কতা: ভেজা রান্নাঘরের বর্জ্য, তৈলাক্ত বক্স বা ভাঙা কাঁচ থাকলে তা বাতিল হবে এবং পয়েন্ট যোগ হবে না।'
  };
}

/**
 * Generates an automated 24-Hour Collection Reminder notification
 */
export function generate24HourReminder(
  booking: Booking,
  options?: {
    customDate?: string;
    channel?: 'IN_APP' | 'SMS' | 'PUSH' | 'WHATSAPP';
    now?: Date;
  }
): AppNotification {
  const prep = buildPrepGuidanceForMaterials(
    booking.materials,
    booking.scheduledTimeWindow,
    booking.accessInstructions
  );

  const materialsSummary = booking.materials
    .map((m) => MATERIAL_TAXONOMY[m.category]?.name || m.category)
    .join(', ');

  const materialsSummaryBn = booking.materials
    .map((m) => MATERIAL_TAXONOMY[m.category]?.nameBn || m.category)
    .join(', ');

  const isToday = daysBetween(localDay(options?.now), booking.scheduledDate) <= 0;
  const day = isToday ? 'today' : 'tomorrow';
  const dayBn = isToday ? 'আজ' : 'আগামীকাল';
  const title = `Reminder: Collection ${day} (${booking.scheduledDate})`;
  const titleBn = `স্মারক: ${dayBn} বর্জ্য সংগ্রহ (${booking.scheduledDate})`;

  const message = `Your Clean Lane pickup is scheduled for ${day} between ${booking.scheduledTimeWindow} at ${booking.address}. Please follow preparation steps to ensure full points & verification.`;
  const messageBn = `আপনার ক্লিন লেন সংগ্রহ ${dayBn} ${booking.scheduledTimeWindow} সময়ে (${booking.address}) নির্ধারিত রয়েছে। পূর্ণ পয়েন্ট নিশ্চিত করতে প্রস্তুতি নির্দেশিকা অনুসরণ করুন।`;

  const smsPreview = `[Clean Lane] Reminder: Recyclables pickup ${day} (${booking.scheduledDate}) between ${booking.scheduledTimeWindow} for ${booking.customerName}. Prepare items: ${materialsSummary}. Keep clean & dry. Booking ${booking.id}.`;

  const pushPreview = `⏰ Collection ${day} at ${booking.scheduledTimeWindow.split('-')[0]}! Tap to view bag preparation instructions for ${booking.materials.length} item types.`;

  return {
    id: `NOTIF-24H-${booking.id}-${Date.now().toString(36)}`,
    customerId: booking.customerId,
    customerName: booking.customerName,
    customerPhone: booking.phone,
    bookingId: booking.id,
    type: 'COLLECTION_REMINDER_24H',
    title,
    titleBn,
    message,
    messageBn,
    scheduledCollectionDate: booking.scheduledDate,
    scheduledTimeWindow: booking.scheduledTimeWindow,
    address: booking.address,
    channel: options?.channel || 'SMS',
    status: 'DELIVERED',
    scheduledSendTime: new Date(Date.now() - 3600000).toISOString(),
    sentAt: new Date().toISOString(),
    read: false,
    preparationInstructions: prep,
    smsPreview,
    pushPreview,
    createdAt: new Date().toISOString()
  };
}

/** Tells the customer, inside the app, what the operator answered. */
export function supportReply(complaint: ServiceComplaint, reply: string, nowIso: string, id: string): AppNotification {
  return {
    id: `NOTIF-REPLY-${id}`,
    customerId: complaint.customerId,
    customerName: complaint.customerName,
    bookingId: complaint.bookingId ?? '',
    type: 'SUPPORT_REPLY',
    title: `Clean Lane answered your message (${complaint.id})`,
    titleBn: `ক্লিন লেন আপনার বার্তার উত্তর দিয়েছে (${complaint.id})`,
    message: reply,
    messageBn: reply,
    scheduledCollectionDate: '',
    scheduledTimeWindow: '',
    address: '',
    channel: 'IN_APP',
    status: 'DELIVERED',
    scheduledSendTime: nowIso,
    sentAt: nowIso,
    read: false,
    smsPreview: '',
    pushPreview: '',
    createdAt: nowIso
  };
}

/**
 * Automated reminder dispatcher engine
 * Evaluates all upcoming bookings and triggers 24h reminder when due
 */
/**
 * A "24h reminder" is only due when the collection is today or tomorrow.
 * Previously every open booking received one immediately, whatever its date.
 */
export function isWithinReminderWindow(scheduledDate: string, now: Date = new Date()): boolean {
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const parsed = Date.parse(`${scheduledDate}T00:00:00Z`);
  if (Number.isNaN(parsed)) return /^(today|tomorrow)$/i.test(scheduledDate.trim());
  const days = Math.round((parsed - today) / 86_400_000);
  return days === 0 || days === 1;
}

export function evaluateAutomatedReminders(
  bookings: Booking[],
  existingNotifications: AppNotification[],
  now: Date = new Date()
): {
  newReminders: AppNotification[];
  logs: string[];
} {
  const newReminders: AppNotification[] = [];
  const logs: string[] = [];

  const eligibleBookings = bookings.filter(
    (b) =>
      (b.status === 'REQUESTED' ||
        b.status === 'CONFIRMED' ||
        b.status === 'COLLECTOR_ASSIGNED') &&
      isWithinReminderWindow(b.scheduledDate, now)
  );

  for (const booking of eligibleBookings) {
    // Check if 24h reminder already dispatched
    const alreadySent = existingNotifications.some(
      (n) =>
        n.bookingId === booking.id && n.type === 'COLLECTION_REMINDER_24H'
    );

    if (!alreadySent) {
      const reminder = generate24HourReminder(booking, { now });
      newReminders.push(reminder);
      logs.push(
        `[AutoScheduler] Dispatched 24H Reminder for Booking #${booking.id} (${booking.customerName}, ${booking.phone}) scheduled for ${booking.scheduledDate} ${booking.scheduledTimeWindow}.`
      );
    }
  }

  return {
    newReminders,
    logs
  };
}
