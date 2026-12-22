import React from 'react';

/**
 * The demo uses the names of real organisations to make it easy to picture.
 * None of them has agreed to anything, so every place that shows one says so.
 */
export const ILLUSTRATIVE = {
  partner: { en: 'Illustrative, not a partner', bn: 'উদাহরণ মাত্র, অংশীদার নয়' },
  audit: { en: 'Illustrative, no real audit', bn: 'উদাহরণ মাত্র, প্রকৃত নিরীক্ষা নয়' }
} as const;

export const ILLUSTRATIVE_NOTICE =
  'DEMO DATA. The sponsors, reward partners, recyclers and auditors named here are illustrative. None of them is a partner of Clean Lane, and no real audit, certification or claim has been made.';

export const IllustrativeTag: React.FC<{ lang: 'en' | 'bn'; kind?: keyof typeof ILLUSTRATIVE; className?: string }> = ({
  lang,
  kind = 'partner',
  className = ''
}) => (
  <span
    data-testid="illustrative-tag"
    className={`inline-flex w-fit items-center whitespace-nowrap rounded-full bg-[#F5E7C8] px-2 py-0.5 text-[11px] font-bold leading-tight text-[#6B4300] ${className}`}
  >
    {ILLUSTRATIVE[kind][lang]}
  </span>
);
