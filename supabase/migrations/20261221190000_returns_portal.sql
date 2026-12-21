-- Returns on every client portal (Derek, 2026-12-21). ShipBay logs each return received; the client decides what happens
-- to it (restock, dispose, hold, send back to them). A received return with no decision is on the client's Needs attention.
alter table returns add column if not exists order_number text;
alter table returns add column if not exists customer_name text;
alter table returns add column if not exists decided_at timestamptz;
alter table returns add column if not exists decided_by uuid references profiles(id);
alter table returns add column if not exists decision_note text;
create index if not exists returns_org_idx on returns (org_id, received_at desc);

-- the client's decision on one of their returns (clients can read and add returns, not edit them)
create or replace function client_return_decision(p_id uuid, p_disposition text, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_disposition not in ('restock', 'dispose', 'hold', 'send_back') then raise exception 'Unknown choice'; end if;
  update returns set disposition = p_disposition, decision_note = nullif(p_note, ''), decided_at = now(), decided_by = auth.uid()
    where id = p_id and (org_id = current_org_id() or is_shipbay()) and status in ('received', 'inspected');
  if not found then raise exception 'That return can''t be changed.'; end if;
end $$;
revoke execute on function client_return_decision(uuid, text, text) from public, anon;
grant execute on function client_return_decision(uuid, text, text) to authenticated;

-- Postage due (Derek, 2026-12-21): amount owed on a parcel returned for unpaid postage, and the client's 'resend' choice.
alter table returns add column if not exists postage_due numeric;
create or replace function client_return_decision(p_id uuid, p_disposition text, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_disposition not in ('restock', 'dispose', 'hold', 'send_back', 'resend') then raise exception 'Unknown choice'; end if;
  update returns set disposition = p_disposition, decision_note = nullif(p_note, ''), decided_at = now(), decided_by = auth.uid()
    where id = p_id and (org_id = current_org_id() or is_shipbay()) and status in ('received', 'inspected');
  if not found then raise exception 'That return can''t be changed.'; end if;
end $$;
