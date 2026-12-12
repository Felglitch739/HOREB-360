import { createClient } from 'npm:@supabase/supabase-js@2.119.0';

const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Cache-Control': 'no-store',
};

const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false, autoRefreshToken: false },
});

function reply(body: unknown, status = 200) {
  return Response.json(body, { status, headers });
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response(null, { headers });
  if (request.method !== 'POST') return reply({ error: 'Método inválido.' }, 405);
  const token = request.headers.get('Authorization');
  if (!token?.startsWith('Bearer ')) return reply({ error: 'Inicia sesión para continuar.' }, 401);

  const { data: { user } } = await admin.auth.getUser(token.slice(7));
  if (!user) return reply({ error: 'Tu sesión ya no es válida.' }, 401);
  const { data: owner, error: ownerError } = await admin.from('horeb_owner')
    .select('user_id').eq('user_id', user.id).maybeSingle();
  if (ownerError) return reply({ error: 'No se pudo comprobar el acceso.' }, 503);
  if (!owner) return reply({ error: 'Solo la cuenta propietaria puede crear usuarios.' }, 403);

  const raw = await request.text();
  if (raw.length > 4096) return reply({ error: 'La solicitud es demasiado grande.' }, 413);
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    return reply({ error: 'Solicitud inválida.' }, 400);
  }

  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = body?.password;
  const permissions = body?.permissions;
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return reply({ error: 'Escribe un correo válido.' }, 422);
  }
  if (typeof password !== 'string' || password.trim().length < 12 ||
    new TextEncoder().encode(password).length > 72) {
    return reply({ error: 'La contraseña debe tener al menos 12 caracteres y como máximo 72 bytes.' }, 422);
  }
  if (!permissions || typeof permissions !== 'object' || Array.isArray(permissions) ||
    !Object.keys(permissions).length || Object.entries(permissions).some(([branch, role]) =>
      !['lomas', 'trevino'].includes(branch) || !['operator', 'supervisor'].includes(String(role)) ||
      typeof role !== 'string'
    )) {
    return reply({ error: 'Selecciona un permiso válido por sucursal.' }, 422);
  }

  const { data, error } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    app_metadata: { horeb_created_by: user.id, horeb_initial_permissions: permissions },
  });
  if (error?.code === 'email_exists' || error?.code === 'user_already_exists') {
    return reply({ error: 'Ya existe una cuenta con ese correo. Revisa la lista de usuarios.' }, 409);
  }
  if (error?.code === 'weak_password') return reply({ error: 'Elige una contraseña más fuerte.' }, 422);
  if (error || !data.user) return reply({ error: 'No se pudo crear la cuenta. Vuelve a intentar.' }, 502);
  const { data: memberships, error: membershipError } = await admin.from('horeb_memberships')
    .select('branch_id,role').eq('user_id', data.user.id);
  if (membershipError) {
    return reply({ error: 'La cuenta se creó, pero no se pudieron comprobar sus permisos. Revisa el directorio.' }, 502);
  }
  if (memberships.length !== Object.keys(permissions).length ||
    memberships.some(({ branch_id, role }) => permissions[branch_id] !== role)) {
    const removal = await admin.auth.admin.deleteUser(data.user.id);
    return reply({ error: removal.error
      ? 'No se pudieron completar los permisos. Contacta a soporte.'
      : 'No se pudieron asignar los permisos. Vuelve a intentar.' }, 502);
  }
  return reply({ ok: true }, 201);
});
