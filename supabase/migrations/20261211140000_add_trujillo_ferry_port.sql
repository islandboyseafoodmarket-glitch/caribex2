begin;

alter table public.ferry_manifests
  drop constraint if exists ferry_manifests_ubicacion_check;

alter table public.ferry_manifests
  add constraint ferry_manifests_ubicacion_check
  check (ubicacion in ('legacy', 'la_ceiba_utila', 'guanaja', 'trujillo', 'san_pedro_sula', 'tegucigalpa'));

alter table public.ferry_manifest_entries
  drop constraint if exists ferry_manifest_entries_puerto_check;

alter table public.ferry_manifest_entries
  add constraint ferry_manifest_entries_puerto_check
  check (puerto in ('la_ceiba', 'utila', 'guanaja', 'trujillo', 'san_pedro_sula', 'tegucigalpa'));

alter table public.caribex_manual_labels
  drop constraint if exists caribex_manual_labels_account_port_check;

alter table public.caribex_manual_labels
  add constraint caribex_manual_labels_account_port_check
  check (
    (account_number is null and destination_port is null)
    or (
      account_number is not null
      and destination_port is not null
      and account_number ~ '^[0-9]{1,30}$'
      and destination_port in ('la_ceiba', 'utila', 'guanaja', 'trujillo', 'san_pedro_sula', 'tegucigalpa')
    )
  );

commit;
