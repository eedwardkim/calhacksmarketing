-- 0060_l6_worker_unknown_ref_grant.sql: allow app_worker to count unknown refs during DLQ replay (CCR-L6-1).
GRANT INSERT, UPDATE ON public.edge_unknown_ref_daily TO app_worker;
