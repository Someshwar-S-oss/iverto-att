-- Additive only: one new table. No existing row or column changes.
-- CreateTable
CREATE TABLE "attendance_alert_hits" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "work_date" DATE NOT NULL,
    "rule_time" TEXT NOT NULL,
    "rule_label" TEXT NOT NULL,
    "employee_id" TEXT NOT NULL,
    "site_id" TEXT NOT NULL,
    "present" BOOLEAN NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attendance_alert_hits_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "attendance_alert_hits_tenant_id_work_date_idx" ON "attendance_alert_hits"("tenant_id", "work_date");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_alert_hits_tenant_id_work_date_rule_time_employee_id_key" ON "attendance_alert_hits"("tenant_id", "work_date", "rule_time", "employee_id");

-- AddForeignKey
ALTER TABLE "attendance_alert_hits" ADD CONSTRAINT "attendance_alert_hits_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE CASCADE;
