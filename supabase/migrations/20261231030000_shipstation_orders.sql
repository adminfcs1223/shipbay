-- Live ShipStation orders (Derek, 2026-12-30): shipstation-sync keeps one row per ShipStation order, matched on its id.
alter table orders add column if not exists shipstation_order_id bigint;
create unique index if not exists orders_shipstation_uidx on orders (org_id, shipstation_order_id);
create index if not exists shipments_provider_ref_idx on shipments (org_id, provider, provider_ref);

-- Every 2 minutes. With no ShipStation connected the run finds nothing to do. The key is read when the job runs.
select cron.schedule('shipbay-shipstation-sync', '*/2 * * * *', $$
  select net.http_post(
    url := 'https://poxlczzkpztmoiixyrth.supabase.co/functions/v1/shipstation-sync',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-key', (select value from platform_secrets where key = 'CRON_KEY')),
    body := '{"action":"sync"}'::jsonb, timeout_milliseconds := 110000)
$$);

-- Vinyl Moon's orders come from its own ShipStation account: its Settings page shows the connection.
update orgs set order_channels = coalesce(order_channels, '{}'::jsonb) || '{"shipstation": true}'::jsonb where name = 'Vinyl Moon';
