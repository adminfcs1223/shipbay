-- Boxes logged under Pack show on the dashboard order (Derek, 2026-12-23): the order's packed count follows the WMS log, undo included,
-- and the order becomes Packed when every box is in. Shipped, cancelled and held orders keep their status.
create or replace function public._wms_pack_progress() returns trigger language plpgsql security definer set search_path to 'public' as $$
declare v_order uuid; v_packed int; v_need int; begin
  if new.action <> 'pack' or new.drop_id is null then return new; end if;
  select o.id into v_order from wms_drops d join orders o on o.shiphero_order_id = d.order_id where d.id = new.drop_id; if v_order is null then return new; end if;
  select coalesce(sum(qty), 0) into v_packed from wms_log where drop_id = new.drop_id and action = 'pack' and status = 'done' and undone_at is null;
  select coalesce(sum(qty), 0) into v_need from order_lines where order_id = v_order and is_physical;
  update order_lines set qty_verified = least(qty, v_packed) where order_id = v_order and is_physical; -- a drop order has one line
  update orders set status = case when v_packed >= v_need and v_need > 0 then 'packed' else 'new' end, packed_at = case when v_packed >= v_need and v_need > 0 then now() end
    where id = v_order and status in ('new', 'picked', 'packed') and status <> case when v_packed >= v_need and v_need > 0 then 'packed' else 'new' end;
  return new;
end $$;
create trigger wms_pack_progress after insert or update on public.wms_log for each row execute function public._wms_pack_progress();
