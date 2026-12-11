import { closingRecord } from '../_shared/closingRecord.ts';
import { createClient } from 'npm:@supabase/supabase-js@2.119.0';
import { z } from 'npm:zod@4.1.13';
import { runNightClosingForBranch } from '../../../src/domain/reconciliation.ts';
import { BRANCHES } from '../../../src/domain/rules.ts';
import {
  combineBranches,
  mapDbNightClosing,
  type BranchRow,
  type DbNightClosingRow,
} from '../../../src/domain/sharedState.ts';
import type { BranchId } from '../../../src/domain/types.ts';

const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Cache-Control': 'no-store',
};

const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const url = Deno.env.get('SUPABASE_URL')!;
const cronSecret = Deno.env.get('HOREB_NIGHT_CLOSING_SECRET');
const admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

const bodySchema = z.strictObject({
  branch: z.enum(['lomas', 'trevino']).optional(),
});

function reply(body: unknown, status = 200) {
  return Response.json(body, { status, headers });
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response(null, { headers });
  if (request.method !== 'POST') return reply({ error: 'Método inválido.' }, 405);

  const auth = request.headers.get('Authorization');
  if (!auth?.startsWith('Bearer ')) return reply({ error: 'Autorización requerida.' }, 401);
  const token = auth.slice(7);

  let actorLabel = 'Cron 23:00';
  let actorId: string | null = null;
  let allowedBranches: BranchId[] = BRANCHES.map((b) => b.id);

  if (cronSecret && token === cronSecret) {
    actorLabel = 'Automatización 23:00';
  } else {
    const { data: authData } = await admin.auth.getUser(token);
    if (!authData.user) return reply({ error: 'Sesión inválida.' }, 401);
    actorId = authData.user.id;
    actorLabel = authData.user.email ?? actorId;
    const { data: memberships, error: memErr } = await admin
      .from('horeb_memberships')
      .select('branch_id,role')
      .eq('user_id', actorId)
      .eq('role', 'supervisor');
    if (memErr || !memberships?.length) {
      return reply({ error: 'Solo Supervisión o el programador 23:00 pueden ejecutar este cierre.' }, 403);
    }
    allowedBranches = allowedBranches.filter((branchId) => memberships.some((m) => m.branch_id === branchId));
  }

  let parsedBody: z.infer<typeof bodySchema> | undefined;
  const raw = await request.text();
  if (raw.trim()) {
    try {
      const json = JSON.parse(raw);
      const checked = bodySchema.safeParse(json);
      if (!checked.success) return reply({ error: 'Parámetros inválidos.' }, 400);
      parsedBody = checked.data;
    } catch {
      return reply({ error: 'JSON inválido.' }, 400);
    }
  }

  const targetBranches = parsedBody?.branch
    ? allowedBranches.filter((b) => b === parsedBody!.branch)
    : allowedBranches;

  if (targetBranches.length === 0) return reply({ error: 'Sucursal no autorizada.' }, 403);

  const results: Array<{ branchId: BranchId; status: 'created' | 'already_executed' | 'skipped' | 'error'; report?: unknown; error?: string }> = [];

  for (const branchId of targetBranches) {
    const [rowRes, ncRes] = await Promise.all([
      admin.from('horeb_branch_state').select('branch_id,version,updated_at,state').eq('branch_id', branchId).single(),
      admin.from('horeb_night_closings').select('*').eq('branch_id', branchId),
    ]);
    if (rowRes.error || !rowRes.data || ncRes.error) {
      results.push({ branchId, status: 'error', error: 'No se pudo cargar la sucursal.' });
      continue;
    }

    const row = rowRes.data as BranchRow;
    const closings = (ncRes.data as DbNightClosingRow[]).map(mapDbNightClosing);
    const combined = combineBranches([row], { nightClosings: closings });

    const outcome = runNightClosingForBranch(combined, branchId, {
      enforce2300Rule: true,
      actorLabel,
    });

    if (!outcome.ok) {
      results.push({ branchId, status: 'skipped', error: outcome.error });
      continue;
    }

    if (outcome.alreadyExecuted) {
      results.push({ branchId, status: 'already_executed', report: outcome.data });
      continue;
    }

    const { nightClosings: _nc, customers: _c, loyaltyEvents: _l, raffleTickets: _rt, raffleDraws: _rd, ...branchOnlyState } = outcome.state;

    const r = outcome.data;
    const { data, error } = await admin.rpc('horeb_commit_operation_with_records', {
      p_branch_id: branchId,
      p_expected_version: row.version,
      p_state: branchOnlyState,
      p_operation_id: crypto.randomUUID(),
      p_actor_id: actorId,
      p_action: 'runNightClosing',
      p_records: {
        nightClosings: [closingRecord(r)],
        audit: { actorLabel, category: 'cierre_nocturno', summary: 'Cierre nocturno 23:00' },
      },
      p_result: {},
    }).maybeSingle();
    if (error || !data) {
      results.push({ branchId, status: 'error', error: 'No se guardó el cierre. Actualiza y vuelve a intentar.' });
      continue;
    }

    results.push({ branchId, status: 'created', report: r });
  }

  const ok = results.every((result) => result.status !== 'error');
  return reply({ ok, results }, ok ? 200 : 503);
});
