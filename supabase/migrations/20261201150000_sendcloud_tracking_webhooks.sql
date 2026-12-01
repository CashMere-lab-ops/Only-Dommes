-- Sendcloud parcel tracking webhook audit trail.
-- This migration is intentionally committed to the Preview branch only.
-- It must NOT be applied until the user explicitly approves a shared-database change.

alter table public.shop_orders
  add column if not exists sendcloud_status_id text,
  add column if not exists sendcloud_status_message text,
  add column if not exists sendcloud_status_timestamp bigint,
  add column if not exists sendcloud_status_updated_at timestamptz;

create table if not exists public.sendcloud_webhook_events (
  id uuid primary key default gen_random_uuid(),
  event_key text not null unique,
  order_id uuid null references public.shop_orders(id) on delete set null,
  parcel_id text not null,
  action text not null,
  status_id text null,
  status_message text null,
  event_timestamp bigint not null,
  carrier_status_change_timestamp bigint null,
  received_at timestamptz not null default now()
);

create index if not exists sendcloud_webhook_events_order_id_received_at_idx
  on public.sendcloud_webhook_events (order_id, received_at desc);

create index if not exists sendcloud_webhook_events_parcel_id_received_at_idx
  on public.sendcloud_webhook_events (parcel_id, received_at desc);

alter table public.sendcloud_webhook_events enable row level security;

revoke all on table public.sendcloud_webhook_events from public, anon, authenticated;
grant select, insert, update, delete on table public.sendcloud_webhook_events to service_role;

comment on table public.sendcloud_webhook_events is
  'Minimal, idempotent Sendcloud parcel status event audit trail. Raw webhook payloads are deliberately not stored.';
comment on column public.shop_orders.sendcloud_status_timestamp is
  'Latest Sendcloud webhook event timestamp applied to this order, in the original Sendcloud Unix timestamp unit.';

-- Evidence and seller attestation required before refunding a dispatched,
-- uncollected parcel. These columns are writable only by the server role.
alter table public.shop_orders
  add column if not exists seller_return_received_at timestamptz,
  add column if not exists seller_return_received_by uuid references public.profiles(id) on delete set null,
  add column if not exists seller_return_carrier_event_at timestamptz,
  add column if not exists seller_return_carrier_message text;

revoke update (seller_return_received_at, seller_return_received_by,
  seller_return_carrier_event_at, seller_return_carrier_message)
  on public.shop_orders from public, anon, authenticated;

grant update (seller_return_received_at, seller_return_received_by,
  seller_return_carrier_event_at, seller_return_carrier_message)
  on public.shop_orders to service_role;

comment on column public.shop_orders.seller_return_received_at is
  'Server-recorded time when the seller confirmed physical receipt after fresh InPost UK tracking showed the carrier event It''s back.';
comment on column public.shop_orders.seller_return_carrier_event_at is
  'Timestamp of the InPost UK carrier tracking event that states the parcel was delivered back to sender.';

-- Existing table-level UPDATE grants can override column-level REVOKE
-- statements. Enforce server-only ownership of these evidence columns with
-- a trigger as well, while leaving unrelated order updates unchanged.
create or replace function public.guard_shop_return_receipt_evidence()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog
as $$
begin
  if (
    new.seller_return_received_at is distinct from old.seller_return_received_at
    or new.seller_return_received_by is distinct from old.seller_return_received_by
    or new.seller_return_carrier_event_at is distinct from old.seller_return_carrier_event_at
    or new.seller_return_carrier_message is distinct from old.seller_return_carrier_message
  ) and coalesce(current_setting('request.jwt.claim.role', true), '') <> 'service_role' then
    raise exception 'Return receipt evidence can only be changed by the server';
  end if;
  return new;
end;
$$;

revoke all on function public.guard_shop_return_receipt_evidence() from public, anon, authenticated;

drop trigger if exists trg_guard_shop_return_receipt_evidence on public.shop_orders;
create trigger trg_guard_shop_return_receipt_evidence
before update on public.shop_orders
for each row execute function public.guard_shop_return_receipt_evidence();
