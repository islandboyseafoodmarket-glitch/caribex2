create or replace function public.prevent_multiple_container_links()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(new.paquete_id::text, 0));

  if exists (
    select 1
    from public.contenedor_paquetes cp
    where cp.paquete_id = new.paquete_id
      and cp.id <> new.id
  ) then
    raise exception 'Shipment % is already linked to a container; duplicate container links are not allowed', new.paquete_id
      using errcode = '23505';
  end if;

  return new;
end;
$$;

drop trigger if exists prevent_multiple_container_links on public.contenedor_paquetes;

create trigger prevent_multiple_container_links
before insert or update of paquete_id, contenedor_id
on public.contenedor_paquetes
for each row
execute function public.prevent_multiple_container_links();
