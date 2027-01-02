-- Security check, 2027-01-02. No client could reach these; this closes them for sales and staff logins too.
-- 1. v_gmail_accounts runs as its owner, so a write through it would skip row-level security. It is a read-only status view.
revoke insert, update, delete, truncate, references, trigger on public.v_gmail_accounts from anon, authenticated;
-- 2. find_lead answers "is this email, domain or company one of our leads?" to any signed-in login, clients included.
--    Only the owner edge function calls it, with the service role.
revoke execute on function public.find_lead(text, text, text) from public, anon, authenticated;
grant execute on function public.find_lead(text, text, text) to service_role;
