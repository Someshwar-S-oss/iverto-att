-- Daily time-based attendance alert list.

ALTER TABLE public.attendance_alert_hits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attendance_alert_hits FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS rls_tenant_isolation ON public.attendance_alert_hits;
CREATE POLICY rls_tenant_isolation ON public.attendance_alert_hits
  USING (public.rls_tenant_allowed(tenant_id)) WITH CHECK (public.rls_tenant_allowed(tenant_id));
