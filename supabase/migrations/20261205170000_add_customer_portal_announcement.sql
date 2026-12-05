create table if not exists public.portal_announcements (
  id text primary key default 'customer-portal',
  title_en text not null default 'Important shipment policy update',
  body_en text not null default 'Packages must be collected within 60 days after we notify you that they are available for pickup. After the applicable waiting period, storage charges of $1 per cubic foot per day may apply. Please contact CARIBEX LOGISTICS GROUP if you need help.',
  title_es text not null default 'Actualización importante de la política de envíos',
  body_es text not null default 'Los paquetes deben recogerse dentro de los 60 días después de que le notifiquemos que están disponibles para recoger. Después del período de espera aplicable, pueden aplicarse cargos de almacenamiento de $1 por pie cúbico por día. Comuníquese con CARIBEX LOGISTICS GROUP si necesita ayuda.',
  is_active boolean not null default true,
  version integer not null default 1,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);

insert into public.portal_announcements (id)
values ('customer-portal')
on conflict (id) do nothing;

alter table public.portal_announcements enable row level security;

drop policy if exists "Admins can read portal announcements" on public.portal_announcements;
drop policy if exists "Admins can insert portal announcements" on public.portal_announcements;
drop policy if exists "Admins can update portal announcements" on public.portal_announcements;
drop policy if exists "Admins can delete portal announcements" on public.portal_announcements;

create policy "Admins can read portal announcements"
  on public.portal_announcements for select
  using (exists (select 1 from public.administradores where id = auth.uid()));

create policy "Admins can insert portal announcements"
  on public.portal_announcements for insert
  with check (exists (select 1 from public.administradores where id = auth.uid()));

create policy "Admins can update portal announcements"
  on public.portal_announcements for update
  using (exists (select 1 from public.administradores where id = auth.uid()))
  with check (exists (select 1 from public.administradores where id = auth.uid()));

create policy "Admins can delete portal announcements"
  on public.portal_announcements for delete
  using (exists (select 1 from public.administradores where id = auth.uid()));
