import { useEffect, useId, useState, type FormEvent } from 'react';
import { FunctionsHttpError, type SupabaseClient } from '@supabase/supabase-js';
import { BRANCHES } from '../domain/rules';
import type { BranchRole } from '../domain/sharedState';
import type { BranchId } from '../domain/types';

type Permissions = Partial<Record<BranchId, BranchRole>>;

interface StaffUser {
  user_id: string;
  email: string;
  permissions: Permissions;
}

function readPermissions(fields: FormData): Permissions {
  const permissions: Permissions = {};
  for (const branch of BRANCHES) {
    const role = fields.get(branch.id);
    if (role === 'operator' || role === 'supervisor') permissions[branch.id] = role;
  }
  return permissions;
}

function PermissionFields({ permissions = {} }: { permissions?: Permissions }) {
  const fieldId = useId();
  return (
    <fieldset style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
      <legend className="muted">Permisos por sucursal</legend>
      {BRANCHES.map((branch) => (
        <div key={branch.id} className="field">
          <label htmlFor={fieldId + branch.id}>{branch.name}</label>
          <select id={fieldId + branch.id} name={branch.id} className="input" defaultValue={permissions[branch.id] ?? ''}>
            <option value="">Sin acceso</option>
            <option value="operator">Empleado · Mostrador</option>
            <option value="supervisor">Administrador · Dirección</option>
          </select>
        </div>
      ))}
    </fieldset>
  );
}

export function StaffPanel({ client }: { client: SupabaseClient }) {
  const [users, setUsers] = useState<StaffUser[]>();
  const [selected, setSelected] = useState<StaffUser>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    let current = true;
    void client.rpc('horeb_staff_directory').then(({ data, error: failure }) => {
      if (!current) return;
      if (failure) setError('No se pudo consultar el equipo. Revisa tu conexión y vuelve a intentar.');
      setUsers(failure ? undefined : data);
    });
    return () => { current = false; };
  }, [client, refresh]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const permissions = readPermissions(fields);
    const removeAccess = Object.keys(permissions).length === 0;
    if (!selected && removeAccess) {
      setError('Asigna acceso a por lo menos una sucursal.');
      setNotice('');
      return;
    }
    if (selected && removeAccess && !window.confirm(`¿Quitar el acceso a HOREB 360 a ${selected.email}?`)) return;

    setBusy(true);
    setError('');
    setNotice('');
    try {
      if (selected) {
        const { error: failure } = await client.rpc('horeb_update_staff', {
          p_target: selected.user_id,
          p_permissions: permissions,
        });
        if (failure) throw new Error('No se pudieron guardar los permisos. Vuelve a intentar.');
      } else {
        const { error: failure } = await client.functions.invoke('horeb-staff', {
          body: { email: fields.get('email'), password: fields.get('password'), permissions },
        });
        if (failure instanceof FunctionsHttpError) {
          const response = await failure.context.json().catch(() => null);
          throw new Error(response?.error || 'No se pudo crear la cuenta. Vuelve a intentar.');
        }
        if (failure) throw new Error('No se pudo crear la cuenta. Revisa tu conexión.');
      }
      setNotice(selected ? 'Permisos guardados.' : 'Cuenta creada.');
      setSelected(undefined);
      form.reset();
      setUsers(undefined);
      setRefresh((value) => value + 1);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'No se pudo guardar el cambio.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card" aria-label="Administración de usuarios">
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {users ? (
        <>
          <div className="field">
            <label htmlFor="staff-account">Cuenta</label>
            <select
              id="staff-account"
              className="input"
              value={selected?.user_id ?? ''}
              disabled={busy}
              onChange={(event) => {
                setSelected(users.find((user) => user.user_id === event.target.value));
                setError('');
                setNotice('');
              }}
            >
              <option value="">Crear una cuenta</option>
              {users.map((user) => (
                <option key={user.user_id} value={user.user_id}>
                  {user.email}{Object.keys(user.permissions).length === 0 ? ' (sin acceso)' : ''}
                </option>
              ))}
            </select>
          </div>
          <form key={selected?.user_id ?? 'new'} onSubmit={(event) => void submit(event)}>
            <fieldset disabled={busy} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
              {!selected && (
                <>
                  <label className="field">
                    Correo de trabajo
                    <input className="input" name="email" type="email" autoComplete="off" maxLength={254} required />
                  </label>
                  <label className="field">
                    Contraseña inicial (mínimo 12 caracteres)
                    <input className="input" name="password" type="password" autoComplete="new-password" minLength={12} maxLength={72} required />
                  </label>
                </>
              )}
              <PermissionFields permissions={selected?.permissions} />
              <button className="btn btn-primary" type="submit">
                {busy ? 'Guardando…' : selected ? 'Guardar permisos' : 'Crear cuenta'}
              </button>
            </fieldset>
          </form>
        </>
      ) : error ? (
        <button className="btn btn-secondary" type="button" onClick={() => {
          setError('');
          setRefresh((value) => value + 1);
        }}>Volver a intentar</button>
      ) : <p role="status">Cargando usuarios…</p>}
    </section>
  );
}
