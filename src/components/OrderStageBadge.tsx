import { ENCARGO_STAGES } from '../domain/rules';
import type { EncargoStage } from '../domain/types';

const STAGE_LABELS = Object.fromEntries(ENCARGO_STAGES.map((s) => [s.id, s.label])) as Record<
  EncargoStage,
  string
>;

const stageTone: Record<EncargoStage, string> = {
  recibido: 'badge-warning',
  lavado: 'badge-progress',
  secado: 'badge-progress',
  listo: 'badge-success',
  entregado: 'badge-success',
};

export function OrderStageBadge({ stage }: { stage: EncargoStage | null }) {
  if (!stage) return <span className="badge badge-info">Autoservicio</span>;
  return <span className={`badge ${stageTone[stage]}`}>{STAGE_LABELS[stage]}</span>;
}
