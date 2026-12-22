/**
 * Demo roster. A pilot replaces this with real accounts: the id a collector
 * signs in with decides which jobs and lots they can see.
 */
export interface Collector {
  id: string;
  name: string;
  badge: string;
  vehicle: string;
  vehicleBn: string;
}

export const COLLECTORS: Collector[] = [
  { id: 'COL-TARIQ-01', name: 'Tariq Hossain', badge: '#TH-882', vehicle: 'Electric cargo trike #DH-14', vehicleBn: 'বৈদ্যুতিক কার্গো ট্রাইক #DH-14' },
  { id: 'COL-KAMRUL-02', name: 'Kamrul Islam', badge: '#KI-417', vehicle: 'Electric cargo trike #DH-22', vehicleBn: 'বৈদ্যুতিক কার্গো ট্রাইক #DH-22' }
];

export const collectorById = (id: string): Collector => COLLECTORS.find((c) => c.id === id) ?? COLLECTORS[0];
