begin;

create table if not exists public.crm_customer_display_state (
  id text primary key check (id = 'active'),
  customer_id uuid references public.numero_cliente(id) on delete set null,
  updated_at timestamptz not null default now(),
  updated_by uuid
);

comment on table public.crm_customer_display_state is
  'Stores the single customer currently shown on the staff-controlled TV display. Read and write through the authenticated CRM API only.';

alter table public.crm_customer_display_state enable row level security;
revoke all on table public.crm_customer_display_state from anon, authenticated;

grant all on table public.crm_customer_display_state to service_role;

commit;
