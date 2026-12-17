begin;

create table if not exists public.pickup_reversal_audit (
  id uuid primary key default gen_random_uuid(),
  shipment_id uuid not null references public.paquetes_registro(id) on delete restrict,
  tracking text not null,
  actor_id uuid not null references auth.users(id) on delete restrict,
  actor_role text not null check (actor_role in ('admin', 'staff')),
  reason text not null check (length(trim(reason)) between 3 and 1000),
  previous_estado text,
  previous_fecha_entregado text,
  previous_hora_entregado text,
  previous_entregado_por text,
  resulting_estado text not null,
  created_at timestamptz not null default now()
);

create index if not exists pickup_reversal_audit_created_idx
  on public.pickup_reversal_audit (created_at desc);
create index if not exists pickup_reversal_audit_shipment_idx
  on public.pickup_reversal_audit (shipment_id, created_at desc);
create index if not exists pickup_reversal_audit_actor_idx
  on public.pickup_reversal_audit (actor_id, created_at desc);

alter table public.pickup_reversal_audit enable row level security;
drop policy if exists "Admins and staff can view pickup reversal audit" on public.pickup_reversal_audit;
create policy "Admins and staff can view pickup reversal audit"
  on public.pickup_reversal_audit
  for select
  to authenticated
  using (
    exists (select 1 from public.administradores where id = auth.uid())
    or exists (select 1 from public.personal where id = auth.uid())
  );

revoke insert, update, delete on public.pickup_reversal_audit from authenticated, anon;
grant select on public.pickup_reversal_audit to authenticated;

drop function if exists public.perform_pickup_reversal(uuid, text);
create or replace function public.perform_pickup_reversal(p_shipment_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  actor uuid := auth.uid();
  actor_role text;
  shipment_row record;
  customer_signature_exists boolean;
  ferry_dispatch_exists boolean;
  audit_id uuid;
begin
  if actor is null then
    raise exception 'Authentication is required' using errcode = '42501';
  end if;

  if exists (select 1 from public.administradores where id = actor) then
    actor_role := 'admin';
  elsif exists (
    select 1 from public.personal
    where id = actor
      and coalesce((permissions ->> 'admin_reverse_pickup')::boolean, false) = true
  ) then
    actor_role := 'staff';
  else
    raise exception 'Pickup reversal permission is required' using errcode = '42501';
  end if;

  if p_shipment_id is null or length(trim(coalesce(p_reason, ''))) not between 3 and 1000 then
    raise exception 'A shipment and a reversal reason between 3 and 1000 characters are required' using errcode = '22023';
  end if;

  select id, tracking, estado, fecha_descargado, hora_descargado,
         fecha_entregado, hora_entregado, entregado_por, numero_cliente_id
    into shipment_row
    from public.paquetes_registro
   where id = p_shipment_id
   for update;

  if not found then raise exception 'Shipment not found' using errcode = 'P0002'; end if;
  if shipment_row.fecha_entregado is null and shipment_row.hora_entregado is null
     and lower(coalesce(shipment_row.estado, '')) not in ('entregado', 'recogido', 'picked up', 'picked_up') then
    raise exception 'This shipment is not currently marked as picked up' using errcode = '22023';
  end if;
  if shipment_row.fecha_descargado is null or shipment_row.hora_descargado is null then
    raise exception 'The prior unloaded state is not recorded' using errcode = '22023';
  end if;

  select exists (
    select 1 from public.pickup_signatures
     where shipment_ids @> array[shipment_row.id]::uuid[]
  ) into customer_signature_exists;
  if customer_signature_exists then
    raise exception 'Pickup reversal is blocked because a pickup signature exists' using errcode = '22023';
  end if;

  select exists (
    select 1 from public.ferry_manifest_entries
     where paquete_id = shipment_row.id and despachado_en is not null
  ) into ferry_dispatch_exists;
  if ferry_dispatch_exists then
    raise exception 'Pickup reversal is blocked while an active ferry dispatch exists' using errcode = '22023';
  end if;

  update public.paquetes_registro
     set estado = 'Descargado', fecha_entregado = null, hora_entregado = null, entregado_por = null
   where id = shipment_row.id;

  insert into public.pickup_reversal_audit (
    shipment_id, tracking, actor_id, actor_role, reason,
    previous_estado, previous_fecha_entregado, previous_hora_entregado,
    previous_entregado_por, resulting_estado
  ) values (
    shipment_row.id, shipment_row.tracking, actor, actor_role, trim(p_reason),
    shipment_row.estado, shipment_row.fecha_entregado::text, shipment_row.hora_entregado::text,
    shipment_row.entregado_por, 'Descargado'
  ) returning id into audit_id;

  return jsonb_build_object(
    'ok', true,
    'action', 'reverse_pickup',
    'audit_id', audit_id,
    'shipment_id', shipment_row.id,
    'tracking', shipment_row.tracking,
    'resulting_estado', 'Descargado'
  );
end;
$$;

grant execute on function public.perform_pickup_reversal(uuid, text) to authenticated;

create or replace view public.pickup_reversal_audit_view as
select
  audit.id,
  audit.shipment_id,
  audit.tracking,
  audit.actor_id,
  audit.actor_role,
  coalesce(personal.nombre, personal.nombre_personal, administrators.rol, users.email) as actor_name,
  users.email as actor_email,
  audit.reason,
  audit.previous_estado,
  audit.previous_fecha_entregado,
  audit.previous_hora_entregado,
  audit.previous_entregado_por,
  audit.resulting_estado,
  audit.created_at
from public.pickup_reversal_audit audit
left join auth.users users on users.id = audit.actor_id
left join public.personal personal on personal.id = audit.actor_id
left join public.administradores administrators on administrators.id = audit.actor_id;

grant select on public.pickup_reversal_audit_view to authenticated;

commit;
