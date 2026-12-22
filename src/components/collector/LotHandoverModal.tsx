import React from 'react';
import { canHandOverToHub } from '../../domain/lots';
import { HUB } from '../../domain/lifecycle';
import { MaterialLot } from '../../types';
import { useApp } from '../../context/AppContext';
import { MaterialGlyph, MATERIALS } from '../../design/materials';
import { Modal } from '../common/Modal';
import { fmtNum } from './collectorKit';
import { Building, PackageCheck, QrCode } from 'lucide-react';

interface LotHandoverModalProps {
  isOpen: boolean;
  onClose: () => void;
  lot: MaterialLot | null;
}

/**
 * The collector's half of the handover. The weight is deliberately not entered
 * here: the hub weighs the bag itself, so the two readings are independent.
 */
export const LotHandoverModal: React.FC<LotHandoverModalProps> = ({ isOpen, onClose, lot }) => {
  const { lang, handOverLot } = useApp();
  const t = (en: string, bn: string) => (lang === 'en' ? en : bn);
  if (!lot) return null;
  const eligible = canHandOverToHub(lot);

  return (
    <Modal
      open={isOpen}
      onClose={onClose}
      size="md"
      title={t('Hand over to the hub', 'হাবে হস্তান্তর')}
      description={t('Give the bag to the hub team. They weigh it on their own scale.', 'ব্যাগটি হাবের দলকে দিন। তারা নিজেদের স্কেলে ওজন করবেন।')}
    >
      <div className="space-y-4 text-sm">
        <div className="flex items-center gap-3 rounded-2xl border border-[#EDE4D8] bg-[#FFF9F0] p-4">
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-white">
            <MaterialGlyph material={lot.material} size={26} />
          </span>
          <div className="min-w-0">
            <p className="text-base font-extrabold text-slate-900">
              {t(MATERIALS[lot.material].en, MATERIALS[lot.material].bn)} · {fmtNum(lot.initialFieldWeightKg, lang)} {t('kg at the door', 'কেজি (দরজায়)')}
            </p>
            <p className="flex items-center gap-1 break-all font-mono text-xs text-slate-600">
              <QrCode className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> {lot.id}
            </p>
          </div>
        </div>

        <p className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3.5 font-semibold text-slate-900">
          <Building className="h-4 w-4 shrink-0 text-[#25345C]" aria-hidden="true" /> {HUB.name}
        </p>

        {!eligible && (
          <div role="alert" className="rounded-xl border border-amber-300 bg-amber-50 p-3 font-semibold text-amber-950">
            {t('This lot is already with the hub, so it cannot be handed over again.', 'এই লটটি ইতিমধ্যে হাবে আছে, তাই আবার হস্তান্তর করা যাবে না।')}
          </div>
        )}

        <div className="flex items-center gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="min-h-12 flex-1 cursor-pointer rounded-xl border border-slate-300 font-bold text-slate-700 hover:bg-slate-50"
          >
            {t('Cancel', 'বাতিল')}
          </button>
          <button
            type="button"
            disabled={!eligible}
            onClick={() => {
              handOverLot(lot.id);
              onClose();
            }}
            data-testid="handover-confirm"
            className="flex min-h-12 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-[#25345C] font-bold text-white hover:bg-[#1B2644] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <PackageCheck className="h-4 w-4 text-[#C9F1DC]" aria-hidden="true" />
            {t('The hub has it', 'হাব পেয়েছে')}
          </button>
        </div>
      </div>
    </Modal>
  );
};
