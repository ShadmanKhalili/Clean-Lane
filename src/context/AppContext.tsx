import React, { createContext, useContext, useState, useEffect } from 'react';
import { usePersistentState, clearPersistedState } from '../hooks/usePersistentState';
import { shortId } from '../utils/id';
import { localDay } from '../utils/seedTime';
import { readRoute } from '../routing';
import { buildSeed, resealLane } from '../data/seed';
import { customerForRole, type CustomerProfile } from '../domain/customers';
import { COLLECTORS, collectorById, type Collector } from '../domain/collectors';
import { freeKg } from '../domain/claims';
import * as lane from '../domain/lifecycle';
import type { ClaimInput, LaneState, NewBooking, Outcome, PickupReport, ProcessingInput, SortOutput } from '../domain/lifecycle';
import { intakeLots } from '../domain/lots';
import { computePointBalances, SCALE_TOLERANCE_PERCENT } from '../domain/rules';
import {
  AuditEvent,
  Bilingual,
  Booking,
  BrandCampaign,
  CustomerRedemption,
  CustodyEvent,
  DropOffPoint,
  EvidencePackage,
  MaterialCategory,
  MaterialLot,
  OrgMember,
  PickupFailure,
  PickupJob,
  PointsLedgerEntry,
  ProcessingDisposition,
  RewardItem,
  SavedLocation,
  ServiceComplaint,
  ServiceZone,
  SortingTransformation,
  UserRole,
  AppNotification,
  NotificationSettings
} from '../types';
import {
  DEFAULT_NOTIFICATION_SETTINGS,
  generate24HourReminder,
  isWithinReminderWindow,
  evaluateAutomatedReminders,
  supportReply
} from '../services/notificationService';

/** Computed once per page load; saved data (see usePersistentState) takes precedence. */
const SEED = buildSeed();

const PROCESSOR_LOCATIONS: Record<string, string> = {
  bengal: 'Bengal Polymers & Flake Mill, Savar',
  meghna: 'Meghna Industrial Park, Narayanganj',
  national: 'National Textile Fibre Works, Gazipur',
  apex: 'Apex Eco-Flakes, Tongi'
};
const facilityLocationFor = (processorName: string) =>
  Object.entries(PROCESSOR_LOCATIONS).find(([k]) => processorName.toLowerCase().includes(k))?.[1] ??
  `${processorName} (location per disposition certificate)`;

const FAILURE_LABEL: Record<PickupFailure, Bilingual> = {
  customer_unavailable: { en: 'nobody was home', bn: 'বাসায় কেউ ছিলেন না' },
  inaccessible: { en: 'could not get in', bn: 'ঢোকা যায়নি' },
  contaminated_stream: { en: 'the material could not be recycled', bn: 'উপাদান রিসাইকেলযোগ্য ছিল না' },
  cancelled_at_door: { en: 'cancelled at the door', bn: 'দরজায় বাতিল' },
  cancelled_by_customer: { en: 'cancelled by the customer', bn: 'গ্রাহক বাতিল করেছেন' }
};

interface AppContextType {
  role: UserRole;
  setRole: (role: UserRole) => void;
  lang: 'en' | 'bn';
  setLang: (lang: 'en' | 'bn') => void;
  isOfflineMode: boolean;
  setIsOfflineMode: (offline: boolean) => void;
  offlineQueueCount: number;
  syncOfflineQueue: () => void;

  // Selected Location for Home
  selectedLocationId: string;
  setSelectedLocationId: (locId: string) => void;

  // Data
  bookings: Booking[];
  jobs: PickupJob[];
  lots: MaterialLot[];
  custodyEvents: CustodyEvent[];
  sortingTransformations: SortingTransformation[];
  processingDispositions: ProcessingDisposition[];
  pointsLedger: PointsLedgerEntry[];
  rewards: RewardItem[];
  redemptions: CustomerRedemption[];
  complaints: ServiceComplaint[];
  campaigns: BrandCampaign[];
  evidencePackages: EvidencePackage[];
  serviceZones: ServiceZone[];
  auditLogs: AuditEvent[];
  dropOffPoints: DropOffPoint[];
  savedLocations: SavedLocation[];
  orgMembers: OrgMember[];

  // Notifications & Reminders
  notifications: AppNotification[];
  notificationSettings: NotificationSettings;
  markNotificationAsRead: (id: string) => void;
  markAllNotificationsAsRead: () => void;
  deleteNotification: (id: string) => void;
  updateNotificationSettings: (settings: Partial<NotificationSettings>) => void;
  triggerManual24hReminderCheck: () => number;
  trigger24hReminderForBooking: (bookingId: string) => void;

  // Toast / System Notification
  activeToast: string | null;
  showToast: (msg: string) => void;
  /** Wipes persisted demo data and reloads from the seed. */
  resetDemoData: () => void;

  // Actions
  createBooking: (newBooking: NewBooking) => Booking;
  cancelBooking: (bookingId: string, reason: string) => void;
  acceptJob: (jobId: string) => void;
  /** Records the visit. Returns the lots created, or null when it was refused. */
  completeJob: (jobId: string, report: PickupReport) => { lotIds: string[]; totalKg: number } | null;
  recordJobException: (jobId: string, reason: PickupFailure) => void;
  recordDropOffDeposit: (dropOffPointId: string, category: MaterialCategory, weightKg: number) => void;
  requestRecurringService: (siteName: string, frequency: 'weekly' | 'biweekly', materials: MaterialCategory[], notes?: string) => void;
  addSavedLocation: (loc: Omit<SavedLocation, 'id'>) => void;
  /** Collector → hub. The hub weighs the lot afterwards. */
  handOverLot: (lotId: string) => boolean;
  /** Hub scale reading. Returns the comparison with the doorstep weight, or null when refused. */
  verifyHubScaleWeight: (
    lotId: string,
    hubWeightKg: number
  ) => { fieldKg: number; deltaKg: number; deltaPercent: number; isDiscrepant: boolean } | null;
  resolveDiscrepancy: (lotId: string, resolutionReason: string) => void;
  commitSorting: (inputLotId: string, outputs: SortOutput[], residueKg: number, residueDisposition: string) => boolean;
  recordProcessingOutcome: (lotId: string, outcome: Omit<ProcessingInput, 'facilityLocation'>) => boolean;
  redeemReward: (rewardId: string) => { success: boolean; message: string; couponCode?: string };
  /** Returns the case id shown to the customer (the same id the operator sees). */
  fileComplaint: (type: ServiceComplaint['type'], description: string, bookingId?: string) => string;
  /** Refuses claims larger than what is recycled and unclaimed for that material. */
  createEvidencePackage: (claim: ClaimInput) => { success: boolean; message: string; id?: string };

  /** The operator hands an open job to a collector, who still has to accept it. */
  assignJob: (jobId: string, collectorId: string, reason: string) => void;
  /** Re-opens a failed pickup for another visit. */
  retryJob: (jobId: string, collectorId: string) => void;
  resolveComplaint: (complaintId: string, resolution: string) => void;
  dispatchLotToProcessor: (lotId: string, processorName: string) => void;

  /** The collector using the collector app (demo: switchable in its "Me" tab). */
  currentCollector: Collector;
  setCurrentCollectorId: (id: string) => void;

  /** The customer account behind the current customer persona. */
  currentCustomer: CustomerProfile;

  // Computed Summaries
  /** Recycled kilograms of one material that no evidence package has used. */
  claimableKg: (material: MaterialCategory) => number;
  /** The same across all materials. Never claim against this: claims are per material. */
  unallocatedProcessedKg: number;
  customerAvailablePoints: number;
  customerPendingPoints: number;
  totalCollectedKg: number;
  totalAcceptedKg: number;
  totalProcessedKg: number;
  totalVerifiedEprKg: number;
}

const AppContext = createContext<AppContextType | undefined>(undefined);

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  // Role comes from the URL first (deep links), then the last-used role.
  const [role, setRole] = usePersistentState<UserRole>('role', () => readRoute().role ?? 'customer_household');
  useEffect(() => {
    const fromUrl = readRoute().role;
    if (fromUrl && fromUrl !== role) setRole(fromUrl);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [lang, setLang] = usePersistentState<'en' | 'bn'>('lang', 'en');
  const currentCustomer = customerForRole(role);
  const [isOfflineMode, setIsOfflineMode] = usePersistentState<boolean>('offline', false);
  const [currentCollectorId, setCurrentCollectorId] = usePersistentState<string>('collector', COLLECTORS[0].id);
  const currentCollector = collectorById(currentCollectorId);
  const [activeToast, setActiveToast] = useState<string | null>(null);

  // Everything that happens to a bag is one slice, so each step changes it as a whole.
  const [laneState, setLaneState] = usePersistentState<LaneState>('lane', SEED.lane, resealLane);
  const laneRef = React.useRef(laneState);
  const {
    bookings,
    jobs,
    lots,
    custodyEvents,
    sortingTransformations,
    processingDispositions,
    pointsLedger,
    evidencePackages
  } = laneState;
  const [rewards, setRewards] = usePersistentState<RewardItem[]>('rewards', SEED.rewards);
  const [redemptions, setRedemptions] = usePersistentState<CustomerRedemption[]>('redemptions', SEED.redemptions);
  const [complaints, setComplaints] = usePersistentState<ServiceComplaint[]>('complaints', SEED.complaints);
  const [campaigns] = useState<BrandCampaign[]>(SEED.campaigns);
  const [serviceZones] = useState<ServiceZone[]>(SEED.serviceZones);
  const [auditLogs, setAuditLogs] = usePersistentState<AuditEvent[]>('auditLogs', SEED.auditLogs);
  const [dropOffPoints] = useState<DropOffPoint[]>(SEED.dropOffPoints);
  const [savedLocations, setSavedLocations] = usePersistentState<SavedLocation[]>('savedLocations', SEED.savedLocations);
  const [orgMembers] = useState<OrgMember[]>(SEED.orgMembers);
  const [selectedLocationId, setSelectedLocationId] = usePersistentState<string>('selectedLocationId', 'LOC-01');

  // Notifications & 24h Automated Reminders
  const [notifications, setNotifications] = usePersistentState<AppNotification[]>('notifications', []);
  const [notificationSettings, setNotificationSettings] =
    usePersistentState<NotificationSettings>('notificationSettings', DEFAULT_NOTIFICATION_SETTINGS);

  const markNotificationAsRead = (id: string) => {
    setNotifications((prev) =>
      prev.map((n) => (n.id === id ? { ...n, read: true, status: 'READ' } : n))
    );
  };

  const markAllNotificationsAsRead = () => {
    setNotifications((prev) =>
      prev.map((n) => ({ ...n, read: true, status: 'READ' }))
    );
  };

  const deleteNotification = (id: string) => {
    setNotifications((prev) => prev.filter((n) => n.id !== id));
  };

  const updateNotificationSettings = (settings: Partial<NotificationSettings>) => {
    setNotificationSettings((prev) => ({ ...prev, ...settings }));
    showToast(
      lang === 'en'
        ? 'Notification preferences updated!'
        : 'বিজ্ঞপ্তি সেটিংস হালনাগাদ করা হয়েছে!'
    );
  };

  const trigger24hReminderForBooking = (bookingId: string) => {
    const booking = bookings.find((b) => b.id === bookingId);
    if (!booking) return;

    const reminder = generate24HourReminder(booking);
    setNotifications((prev) => [reminder, ...prev]);
    addAuditLog(
      'REMINDER_DISPATCHED_24H',
      'Booking',
      bookingId,
      `Reminder with preparation steps added to the customer's in-app inbox.`
    );
  };

  const triggerManual24hReminderCheck = (): number => {
    const { newReminders, logs } = evaluateAutomatedReminders(
      bookings,
      notifications
    );

    if (newReminders.length > 0) {
      setNotifications((prev) => [...newReminders, ...prev]);
      logs.forEach((log) => {
        addAuditLog(
          'AUTO_REMINDER_CHECK',
          'NotificationService',
          'SYSTEM',
          log
        );
      });
    }

    return newReminders.length;
  };

  // Automated background reminder evaluator
  useEffect(() => {
    // Check upon bookings changes or initialization
    const { newReminders } = evaluateAutomatedReminders(
      bookings,
      notifications
    );
    if (newReminders.length > 0) {
      setNotifications((prev) => [...newReminders, ...prev]);
    }
  }, [bookings.length]);

  const toastTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const showToast = (msg: string) => {
    setActiveToast(msg);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setActiveToast(null), 4500);
  };

  /** Shows a message in the language the app is in. */
  const say = (en: string, bn: string) => showToast(lang === 'en' ? en : bn);

  /**
   * Runs one lifecycle step. The ref keeps steps fired in the same tick working
   * on each other's result. A refusal changes nothing and tells the user why.
   */
  const run = <T extends object>(step: (state: LaneState, env: lane.Env) => Outcome<T>) => {
    const now = new Date();
    const result = step(laneRef.current, { now: now.toISOString(), today: localDay(now), id: shortId });
    if (!result.ok) {
      showToast(result.error[lang]);
      return null;
    }
    laneRef.current = result.state;
    setLaneState(result.state);
    return result;
  };

  const resetDemoData = () => {
    clearPersistedState();
    window.location.reload();
  };

  const addAuditLog = (
    action: string,
    targetObject: string,
    targetId: string,
    reason: string,
    priorValue?: string,
    newValue?: string
  ) => {
    const newLog: AuditEvent = {
      id: `AUD-${shortId()}`,
      timestamp: new Date().toISOString(),
      actor: role.toUpperCase(),
      actorRole: role,
      action,
      targetObject,
      targetId,
      priorValue,
      newValue,
      reason
    };
    setAuditLogs((prev) => [newLog, ...prev]);
  };

  const createBooking = (data: NewBooking): Booking => {
    // Tariq runs the Gulshan route, so new bookings are suggested to them until the operator says otherwise.
    const result = run((s, env) => lane.book(s, env, data, COLLECTORS[0]));
    if (!result) throw new Error('A booking cannot be refused');
    const { booking } = result;
    addAuditLog('BOOKING_CREATED', 'Booking', booking.id, 'Customer booked scheduled clean lane collection.');
    // Later bookings get their reminder from the evaluator once they come within a day.
    const reminderDue = isWithinReminderWindow(booking.scheduledDate);
    if (reminderDue) {
      const reminder = generate24HourReminder(booking);
      setNotifications((prev) => [reminder, ...prev]);
      addAuditLog('REMINDER_SCHEDULED_24H', 'NotificationService', reminder.id, 'Reminder with preparation guidance added to the in-app inbox.');
    }
    if (reminderDue) say(`Booked! ${booking.id}. Preparation steps are in your inbox.`, `বুকিং হয়েছে! ${booking.id}। প্রস্তুতির ধাপ আপনার ইনবক্সে আছে।`);
    else say(`Booked! ${booking.id}. We'll remind you the day before.`, `বুকিং হয়েছে! ${booking.id}। আগের দিন মনে করিয়ে দেব।`);
    return booking;
  };

  const cancelBooking = (bookingId: string, reason: string) => {
    if (!run((s, env) => lane.cancel(s, env, bookingId, reason))) return;
    addAuditLog('BOOKING_CANCELLED', 'Booking', bookingId, reason);
    say(`Booking ${bookingId} is cancelled.`, `বুকিং ${bookingId} বাতিল হয়েছে।`);
  };

  const acceptJob = (jobId: string) => {
    if (!run((s, env) => lane.accept(s, env, jobId))) return;
    addAuditLog('JOB_ACCEPTED', 'PickupJob', jobId, 'Accepted by the collector.');
    say('Job accepted. The customer can see your name.', 'কাজ গ্রহণ করা হয়েছে। গ্রাহক আপনার নাম দেখতে পাচ্ছেন।');
  };

  const announceFailure = (jobId: string, reason: PickupFailure) => {
    addAuditLog('COLLECTION_EXCEPTION', 'PickupJob', jobId, `Not collected: ${FAILURE_LABEL[reason].en}.`);
    say(`Recorded: ${FAILURE_LABEL[reason].en}.`, `লেখা হয়েছে: ${FAILURE_LABEL[reason].bn}।`);
  };

  const completeJob = (jobId: string, report: PickupReport) => {
    const result = run((s, env) => lane.collect(s, env, jobId, report, isOfflineMode));
    if (!result) return null;
    const { lotIds, totalKg } = result;
    const failedAs = result.state.jobs.find((j) => j.id === jobId)?.exceptionReason;
    if (failedAs) {
      announceFailure(jobId, failedAs);
    } else {
      lotIds.forEach((id) => addAuditLog('COLLECTION_COMPLETED', 'MaterialLot', id, `Collected at the door (${report.outcome}). Evidence level E1.`));
      if (isOfflineMode) say(`Saved on this phone: ${totalKg} kg. It will sync later.`, `এই ফোনে সংরক্ষিত: ${totalKg} কেজি। পরে সিঙ্ক হবে।`);
      else say(`Pickup saved: ${totalKg} kg.`, `পিকআপ সংরক্ষিত: ${totalKg} কেজি।`);
    }
    return { lotIds, totalKg };
  };

  const recordJobException = (jobId: string, reason: PickupFailure) => {
    if (run((s, env) => lane.fail(s, env, jobId, reason))) announceFailure(jobId, reason);
  };

  const recordDropOffDeposit = (dropOffPointId: string, material: MaterialCategory, kg: number) => {
    const point = dropOffPoints.find((p) => p.id === dropOffPointId);
    if (!point) return;
    const { id: customerId, name: customerName, customerType, phone } = currentCustomer;
    const result = run((s, env) => lane.dropOff(s, env, { customer: { customerId, customerName, customerType, phone }, point, material, kg }));
    if (!result) return;
    addAuditLog('DROPOFF_INTAKE_VERIFIED', 'MaterialLot', result.lotId, `Drop-off weighed at ${point.name}: ${kg} kg.`);
    say(`Drop-off saved. +${result.points} points.`, `ড্রপ-অফ সংরক্ষিত। +${result.points} পয়েন্ট।`);
  };

  const requestRecurringService = (
    siteName: string,
    frequency: 'weekly' | 'biweekly',
    materials: MaterialCategory[],
    notes?: string
  ) => {
    const reqId = `REQ-REC-${shortId()}`;
    addAuditLog(
      'RECURRING_ARRANGEMENT_REQUESTED',
      'Organisation',
      reqId,
      `Requested recurring arrangement for ${siteName} (${frequency}). Terms awaiting operator review.`
    );
    say(`Request sent for ${siteName}. The operator will review the schedule.`, `${siteName}-এর অনুরোধ পাঠানো হয়েছে। অপারেটর সময়সূচি দেখবেন।`);
  };

  const addSavedLocation = (loc: Omit<SavedLocation, 'id'>) => {
    const newLoc: SavedLocation = {
      ...loc,
      id: `LOC-${shortId()}`
    };
    setSavedLocations((prev) => [...prev, newLoc]);
    addAuditLog('SAVED_LOCATION_ADDED', 'SavedLocation', newLoc.id, `Location added: ${newLoc.label}`);
    say(`"${newLoc.label}" added to your places.`, `"${newLoc.label}" আপনার ঠিকানায় যোগ হয়েছে।`);
  };

  const offlineQueueCount = jobs.filter((j) => j.fieldReport?.syncStatus === 'pending_sync_offline').length;
  const syncOfflineQueue = () => {
    const count = offlineQueueCount;
    run((s) => ({
      ok: true,
      state: {
        ...s,
        jobs: s.jobs.map((j) =>
          j.fieldReport?.syncStatus === 'pending_sync_offline' ? { ...j, fieldReport: { ...j.fieldReport, syncStatus: 'synced' } } : j
        )
      }
    }));
    setIsOfflineMode(false);
    say(`Back online. ${count} pickup(s) synced.`, `আবার অনলাইন। ${count}টি পিকআপ সিঙ্ক হয়েছে।`);
  };

  const handOverLot = (lotId: string) => {
    if (!run((s, env) => lane.handOver(s, env, lotId))) return false;
    addAuditLog('LOT_HANDED_OVER', 'MaterialLot', lotId, 'Collector handed the lot to the hub. Waiting for the hub scale.');
    say('Handed over. The hub will weigh it now.', 'হস্তান্তর হয়েছে। এখন হাব ওজন করবে।');
    return true;
  };

  const verifyHubScaleWeight = (lotId: string, hubWeightKg: number) => {
    const result = run((s, env) => lane.weighAtHub(s, env, lotId, hubWeightKg));
    if (!result) return null;
    const { fieldKg, deltaKg, deltaPercent, isDiscrepant } = result;
    addAuditLog(
      'HUB_SCALE_MEASUREMENT',
      'MaterialLot',
      lotId,
      `Hub scale: ${hubWeightKg} kg. Doorstep: ${fieldKg} kg (${deltaPercent}%). Evidence level E2.`
    );
    if (isDiscrepant)
      say(
        `The scales differ by ${Math.abs(deltaPercent)}%, more than the ${SCALE_TOLERANCE_PERCENT}% allowed. Sent for review.`,
        `দুই স্কেলে ${Math.abs(deltaPercent)}% পার্থক্য, অনুমোদিত ${SCALE_TOLERANCE_PERCENT}%-এর বেশি। পর্যালোচনায় পাঠানো হয়েছে।`
      );
    else say(`${hubWeightKg} kg confirmed.`, `${hubWeightKg} কেজি নিশ্চিত হয়েছে।`);
    return { fieldKg, deltaKg, deltaPercent, isDiscrepant };
  };

  const resolveDiscrepancy = (lotId: string, resolutionReason: string) => {
    if (!run((s, env) => lane.resolveWeight(s, env, lotId))) return;
    addAuditLog('DISCREPANCY_RESOLVED', 'MaterialLot', lotId, resolutionReason);
    say('Review closed. Your note is in the activity log.', 'পর্যালোচনা শেষ। আপনার নোট কার্যক্রম লগে আছে।');
  };

  const commitSorting = (inputLotId: string, outputs: SortOutput[], residueKg: number, residueDisposition: string) => {
    const result = run((s, env) => lane.sort(s, env, inputLotId, outputs, residueKg, residueDisposition));
    if (!result) return false;
    const n = result.childLotIds.length;
    addAuditLog('SORTING_TRANSFORMATION', 'SortingTransformation', result.transformationId, `Split lot ${inputLotId} into ${n} grade(s). Residue: ${residueKg} kg.`);
    say(`Sorted into ${n} lot(s). Every kilogram is accounted for.`, `${n}টি লটে বাছাই হয়েছে। প্রতিটি কেজির হিসাব আছে।`);
    return true;
  };

  const recordProcessingOutcome = (lotId: string, outcome: Omit<ProcessingInput, 'facilityLocation'>) => {
    const result = run((s, env) => lane.process(s, env, lotId, { ...outcome, facilityLocation: facilityLocationFor(outcome.processorName) }));
    if (!result) return false;
    addAuditLog(
      'PROCESSING_OUTCOME_CONFIRMED',
      'ProcessingDisposition',
      result.dispositionId,
      `Lot ${lotId}: ${outcome.outputYieldKg} kg recycled, ${outcome.processLossKg} kg lost. Evidence level E4.`
    );
    say(`${outcome.outputYieldKg} kg recorded as recycled.`, `${outcome.outputYieldKg} কেজি রিসাইকেল হিসেবে লেখা হয়েছে।`);
    return true;
  };

  // Redeem Reward
  const redeemReward = (rewardId: string): { success: boolean; message: string; couponCode?: string } => {
    const reward = rewards.find((r) => r.id === rewardId);
    if (!reward) return { success: false, message: lang === 'en' ? 'Reward not found.' : 'রিওয়ার্ড পাওয়া যায়নি।' };

    const availPoints = customerAvailablePoints;
    if (availPoints < reward.pointsCost) {
      return {
        success: false,
        message:
          lang === 'en'
            ? `You have ${availPoints} points; this needs ${reward.pointsCost}. Points still being confirmed cannot be used yet.`
            : `আপনার ${availPoints} পয়েন্ট আছে; লাগবে ${reward.pointsCost}। নিশ্চিত না হওয়া পয়েন্ট এখনো ব্যবহার করা যাবে না।`
      };
    }

    if (reward.stockAvailable <= 0) {
      return { success: false, message: lang === 'en' ? 'This reward is out of stock.' : 'এই রিওয়ার্ডটি এখন মজুদ নেই।' };
    }

    const code = `CL-${reward.category.slice(0, 3).toUpperCase()}-${Math.floor(100000 + Math.random() * 900000)}`;
    const nowIso = new Date().toISOString();

    // Deduct stock
    setRewards((prev) =>
      prev.map((r) => (r.id === rewardId ? { ...r, stockAvailable: r.stockAvailable - 1 } : r))
    );

    // Ledger debit
    const ledgerEntry: PointsLedgerEntry = {
      id: `PTS-${shortId()}`,
      customerId: currentCustomer.id,
      timestamp: nowIso,
      ruleVersion: 'RULES_V1.2_GULSHAN_CLEANLANE',
      sourceEvent: 'REWARD_REDEMPTION_FULFILLED',
      description: `Redeemed: ${reward.title}`,
      type: 'DEBIT',
      amount: -reward.pointsCost,
      status: 'REDEEMED'
    };
    run((s) => ({ ok: true, state: { ...s, pointsLedger: [ledgerEntry, ...s.pointsLedger] } }));

    // Redemption record
    const redRecord: CustomerRedemption = {
      id: `RED-${shortId()}`,
      customerId: currentCustomer.id,
      rewardId,
      rewardTitle: reward.title,
      pointsDeducted: reward.pointsCost,
      couponCode: code,
      status: 'COMPLETED',
      timestamp: nowIso
    };
    setRedemptions((prev) => [redRecord, ...prev]);

    addAuditLog('POINTS_REDEEMED', 'RewardItem', rewardId, `Redeemed ${reward.pointsCost} points for ${reward.title}`);
    say(`Done! Your code: ${code}`, `হয়ে গেছে! আপনার কোড: ${code}`);
    return { success: true, message: lang === 'en' ? 'Done!' : 'হয়ে গেছে!', couponCode: code };
  };

  const fileComplaint = (type: ServiceComplaint['type'], description: string, bookingId?: string) => {
    const nowIso = new Date().toISOString();
    const newComp: ServiceComplaint = {
      id: `CMP-${shortId()}`,
      customerId: currentCustomer.id,
      customerName: currentCustomer.name,
      type,
      bookingId,
      description,
      status: 'OPEN',
      createdAt: nowIso
    };
    setComplaints((prev) => [newComp, ...prev]);
    addAuditLog('COMPLAINT_FILED', 'ServiceComplaint', newComp.id, `Complaint: ${type}`);
    say(`Message sent. Your case number is ${newComp.id}.`, `বার্তা পাঠানো হয়েছে। আপনার কেস নম্বর ${newComp.id}।`);
    return newComp.id;
  };

  const resolveComplaint = (complaintId: string, resolution: string) => {
    const complaint = complaints.find((c) => c.id === complaintId);
    if (!complaint) return;
    const nowIso = new Date().toISOString();
    setComplaints((prev) =>
      prev.map((c) => (c.id === complaintId ? { ...c, status: 'RESOLVED', resolutionNotes: resolution, resolvedAt: nowIso } : c))
    );
    setNotifications((prev) => [supportReply(complaint, resolution, nowIso, shortId()), ...prev]);
    addAuditLog('COMPLAINT_RESOLVED', 'ServiceComplaint', complaintId, resolution);
    say(`Case closed. ${complaint.customerName} has your reply in their inbox.`, `কেস বন্ধ। আপনার উত্তর ${complaint.customerName}-এর ইনবক্সে আছে।`);
  };

  const assignJob = (jobId: string, collectorId: string, reason: string) => {
    const collector = collectorById(collectorId);
    const before = jobs.find((j) => j.id === jobId)?.collectorName;
    if (!run((s, env) => lane.assign(s, env, jobId, collector))) return;
    addAuditLog('JOB_ASSIGNED', 'PickupJob', jobId, reason, before, collector.name);
    say(`Sent to ${collector.name}.`, `${collector.name}-কে পাঠানো হয়েছে।`);
  };

  const retryJob = (jobId: string, collectorId: string) => {
    const collector = collectorById(collectorId);
    if (!run((s, env) => lane.retry(s, env, jobId, collector))) return;
    addAuditLog('JOB_REOPENED', 'PickupJob', jobId, `Failed pickup sent again with ${collector.name}.`);
    say(`Pickup is open again and sent to ${collector.name}.`, `পিকআপ আবার খোলা হয়েছে, ${collector.name}-কে পাঠানো হয়েছে।`);
  };

  /** Hub → recycler. */
  const dispatchLotToProcessor = (lotId: string, processorName: string) => {
    const result = run((s, env) => lane.dispatch(s, env, lotId, processorName));
    if (!result) return;
    addAuditLog('LOT_DISPATCHED', 'MaterialLot', lotId, `Dispatched ${result.kg} kg to ${processorName}. Evidence level E3.`);
    say(`${result.kg} kg sent to ${processorName}.`, `${result.kg} কেজি ${processorName}-এ পাঠানো হয়েছে।`);
  };

  const createEvidencePackage = (input: ClaimInput) => {
    let refusal = '';
    const result = run((s, env) => {
      const r = lane.claim(s, env, input);
      if (!r.ok) refusal = r.error[lang];
      return r;
    });
    if (!result) return { success: false, message: refusal };
    const { id } = result.package;
    addAuditLog('EVIDENCE_PACKAGE_APPROVED', 'EvidencePackage', id, `${input.evidencedWeightKg} kg of ${input.material} claimed for ${input.sponsorName}.`);
    const message = lang === 'en' ? `Evidence package ${id} is sealed.` : `প্রমাণ প্যাকেজ ${id} সিল করা হয়েছে।`;
    showToast(message);
    return { success: true, message, id };
  };

  // Computed values
  // Debits (redemptions, reservations) must reduce the spendable balance —
  // see domain/rules.ts for the ledger semantics.
  const { available: customerAvailablePoints, pending: customerPendingPoints } = computePointBalances(
    pointsLedger,
    currentCustomer.id
  );

  // Accurate Pilot KPIs (Reporting rule: Collected, Accepted, Processed, Verified counted separately)
  // Sorting outputs (child lots) are excluded so sorted mass is not counted twice.
  const totalCollectedKg = intakeLots(lots).reduce((acc, l) => acc + l.initialFieldWeightKg, 0);
  const totalAcceptedKg = intakeLots(lots).reduce((acc, l) => acc + (l.verifiedHubWeightKg || 0), 0);
  const totalProcessedKg = processingDispositions.reduce((acc, p) => acc + p.outputYieldKg, 0);
  const totalVerifiedEprKg = evidencePackages.reduce((acc, ep) => acc + ep.evidencedWeightKg, 0);
  const claimableKg = (material: MaterialCategory) => freeKg(material, processingDispositions, evidencePackages);
  const unallocatedProcessedKg = Number(
    [...new Set(processingDispositions.map((d) => d.material))].reduce((a, m) => a + claimableKg(m), 0).toFixed(1)
  );
  // Campaign progress is derived from sealed packages rather than hand-typed numbers.
  const campaignsWithAllocation = campaigns.map((c) => ({
    ...c,
    allocatedVerifiedKg: evidencePackages.filter((p) => p.campaignId === c.id).reduce((a, p) => a + p.evidencedWeightKg, 0)
  }));

  return (
    <AppContext.Provider
      value={{
        role,
        setRole,
        lang,
        setLang,
        isOfflineMode,
        setIsOfflineMode,
        offlineQueueCount,
        syncOfflineQueue,
        bookings,
        jobs,
        lots,
        custodyEvents,
        sortingTransformations,
        processingDispositions,
        pointsLedger,
        rewards,
        redemptions,
        complaints,
        campaigns: campaignsWithAllocation,
        evidencePackages,
        serviceZones,
        auditLogs,
        activeToast,
        showToast,
        resetDemoData,
        createBooking,
        cancelBooking,
        acceptJob,
        completeJob,
        recordJobException,
        verifyHubScaleWeight,
        resolveDiscrepancy,
        commitSorting,
        recordProcessingOutcome,
        redeemReward,
        fileComplaint,
        createEvidencePackage,
        customerAvailablePoints,
        customerPendingPoints,
        totalCollectedKg,
        totalAcceptedKg,
        totalProcessedKg,
        totalVerifiedEprKg,
        dropOffPoints,
        savedLocations,
        orgMembers,
        selectedLocationId,
        setSelectedLocationId,
        notifications,
        notificationSettings,
        markNotificationAsRead,
        markAllNotificationsAsRead,
        deleteNotification,
        updateNotificationSettings,
        triggerManual24hReminderCheck,
        trigger24hReminderForBooking,
        recordDropOffDeposit,
        requestRecurringService,
        addSavedLocation,
        assignJob,
        retryJob,
        handOverLot,
        currentCollector,
        setCurrentCollectorId,
        claimableKg,
        resolveComplaint,
        dispatchLotToProcessor,
        currentCustomer,
        unallocatedProcessedKg
      }}
    >
      {children}
    </AppContext.Provider>
  );
};

export const useApp = () => {
  const context = useContext(AppContext);
  if (!context) {
    throw new Error('useApp must be used within an AppProvider');
  }
  return context;
};
