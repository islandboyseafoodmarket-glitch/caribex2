begin;

drop trigger if exists paquetes_registro_consume_caribex_manual_label on public.paquetes_registro;
create trigger paquetes_registro_consume_caribex_manual_label
after insert or update of tracking on public.paquetes_registro
for each row execute function public.consume_caribex_manual_label_for_package();

commit;
