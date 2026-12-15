begin;

create or replace function public.consume_caribex_manual_label_for_package()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  normalized_tracking text;
  label_id uuid;
  label_status text;
  label_package_id uuid;
  label_account_number text;
  label_destination_port text;
  customer_account_number text;
  customer_destination_port text;
  consumed_label_id uuid;
begin
  if new.tracking is null or length(btrim(new.tracking)) = 0 then
    return new;
  end if;

  normalized_tracking := upper(btrim(new.tracking));
  if tg_op = 'UPDATE'
     and normalized_tracking = upper(btrim(coalesce(old.tracking, '')))
     and new.numero_cliente_id is not distinct from old.numero_cliente_id then
    return new;
  end if;

  -- Serialize label use and ownership validation with issuance and other registrations.
  perform pg_advisory_xact_lock(hashtextextended(normalized_tracking, 0));

  select id, status, used_by_package_id, account_number, destination_port
    into label_id, label_status, label_package_id, label_account_number, label_destination_port
    from public.caribex_manual_labels
   where upper(btrim(tracking)) = normalized_tracking
   for update;

  if not found then
    -- Ordinary carrier tracking numbers are not part of the manual-label registry.
    return new;
  end if;

  -- Labels generated for an account/port must stay with that customer. Generic
  -- labels have neither field and intentionally remain unrestricted.
  if nullif(btrim(label_account_number), '') is not null
     or nullif(btrim(label_destination_port), '') is not null then
    if new.numero_cliente_id is null then
      raise exception 'This Caribex label is assigned to account % at port %; select that customer before receiving it.',
        coalesce(nullif(btrim(label_account_number), ''), '(not specified)'),
        coalesce(nullif(btrim(label_destination_port), ''), '(not specified)')
        using errcode = '23514';
    end if;

    select numero_cliente::text, puerto
      into customer_account_number, customer_destination_port
      from public.numero_cliente
     where id = new.numero_cliente_id;

    if not found
       or (nullif(btrim(label_account_number), '') is not null and
           (customer_account_number is null or
            coalesce(nullif(ltrim(btrim(label_account_number), '0'), ''), '0') is distinct from
            coalesce(nullif(ltrim(btrim(customer_account_number), '0'), ''), '0')))
       or (nullif(btrim(label_destination_port), '') is not null and
           regexp_replace(lower(btrim(label_destination_port)), '[^a-z0-9]', '', 'g') is distinct from
           regexp_replace(lower(btrim(coalesce(customer_destination_port, ''))), '[^a-z0-9]', '', 'g')) then
      raise exception 'This Caribex label is assigned to account % at port %; select that customer before receiving it.',
        coalesce(nullif(btrim(label_account_number), ''), '(not specified)'),
        coalesce(nullif(btrim(label_destination_port), ''), '(not specified)')
        using errcode = '23514';
    end if;
  end if;

  update public.caribex_manual_labels
     set status = 'used',
         used_by_package_id = new.id,
         used_at = now()
   where id = label_id
     and status = 'available'
   returning id into consumed_label_id;

  if consumed_label_id is not null then
    return new;
  end if;

  if label_status = 'used' and label_package_id = new.id then
    -- Re-saving or correctly reassigning the same shipment is not a second use.
    return new;
  end if;

  raise exception 'Caribex manual label already used / Esta etiqueta manual de Caribex ya fue utilizada.'
    using errcode = '23505';
end;
$$;

revoke all on function public.consume_caribex_manual_label_for_package() from public, anon, authenticated;

drop trigger if exists paquetes_registro_consume_caribex_manual_label on public.paquetes_registro;
create trigger paquetes_registro_consume_caribex_manual_label
after insert or update of tracking, numero_cliente_id on public.paquetes_registro
for each row execute function public.consume_caribex_manual_label_for_package();

commit;
